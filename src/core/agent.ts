import {
  ToolLoopAgent,
  isStepCount,
  type LanguageModel,
  type ModelMessage,
} from 'ai';
import type {
  AgentReply,
  IncomingChannelMessage,
} from '../channels/channel.types.js';
import type { AppConfig } from '../config/env.js';
import type { MemoryStore } from '../storage/memory.store.js';
import {
  resolveLanguageModel,
  transcribeAudioIfPossible,
  type ResolvedModel,
} from './llm.js';
import type { ConnectorRegistry } from './registry.js';

export interface JarvisAgentOptions {
  config: AppConfig;
  registry: ConnectorRegistry;
  memoryStore: MemoryStore;
  /** Optional model override (useful for automated tests or custom routing). */
  modelOverride?: {
    model: LanguageModel;
    label: string;
    supportsNativeAudio?: boolean;
  };
}

export class JarvisAgent {
  constructor(private readonly options: JarvisAgentOptions) {}

  private getModel(): ResolvedModel {
    if (this.options.modelOverride) {
      return {
        model: this.options.modelOverride.model,
        label: this.options.modelOverride.label,
        supportsNativeAudio:
          this.options.modelOverride.supportsNativeAudio ?? false,
      };
    }
    return resolveLanguageModel(this.options.config.llm);
  }

  private buildInstructions(message: IncomingChannelMessage): string {
    const { defaultTimezone, defaultLanguage } = this.options.config.server;
    const now = new Date();
    const localTimeStr = new Intl.DateTimeFormat('ru-RU', {
      timeZone: defaultTimezone,
      dateStyle: 'full',
      timeStyle: 'long',
    }).format(now);

    const connectorLines = this.options.registry
      .listStatuses()
      .map(
        (c) =>
          `- ${c.name} (${c.id}): ${c.ready ? 'CONNECTED' : 'NOT_READY'} — ${c.status}`
      )
      .join('\n');

    const memories = this.options.memoryStore.listFacts().slice(0, 30);
    const memoryBlock =
      memories.length > 0
        ? memories.map((m) => `- [${m.category}] ${m.key}: ${m.value}`).join('\n')
        : '(пока пусто)';

    return [
      'Ты — Джарвис, персональный AI-ассистент пользователя.',
      `Язык общения по умолчанию: ${defaultLanguage} (отвечай на языке запроса пользователя).`,
      `Текущая дата и время (${defaultTimezone}): ${localTimeStr} (ISO: ${now.toISOString()}).`,
      `Канал обращения: ${message.channel}${message.userName ? `, пользователь: ${message.userName}` : ''}.`,
      '',
      'Правила работы:',
      '1. Для чтения почты, файлов на Google Диске, событий календаря и долговременной памяти всегда используй доступные инструменты (tools), не выдумывай данные.',
      '2. Перед отправкой писем или удалением событий будь аккуратен: если пользователь не дал явного подтверждения на отправку письма, сначала предложи черновик (`gmail_create_draft`) или уточни детали. Если пользователь явно попросил отправить письмо или создать встречу со всеми параметрами — выполняй сразу.',
      '3. Если инструмент вернул ошибку авторизации (например, Google Workspace не подключён), передай пользователю ссылку авторизации из ответа инструмента.',
      '4. Отвечай кратко, структурированно и по делу — сообщения читаются в Telegram/WhatsApp.',
      '',
      'Статус подключённых коннекторов:',
      connectorLines,
      '',
      'Долговременная память о пользователе:',
      memoryBlock,
    ].join('\n');
  }

  async handleMessage(message: IncomingChannelMessage): Promise<AgentReply> {
    const resolved = this.getModel();
    const tools = this.options.registry.getAllTools();
    const history = this.options.memoryStore.getRecentMessages(
      message.sessionId,
      16
    );

    const messages: ModelMessage[] = history.map((item) => ({
      role: item.role,
      content: item.content,
    }));

    let userLogText = message.text?.trim() ?? '';

    if (message.audio) {
      const transcript = await transcribeAudioIfPossible(
        this.options.config.llm,
        message.audio
      );

      if (transcript) {
        const combined = userLogText
          ? `${userLogText}\n[Голосовое сообщение]: ${transcript}`
          : transcript;
        userLogText = combined;
        messages.push({ role: 'user', content: combined });
      } else if (resolved.supportsNativeAudio) {
        const promptText =
          userLogText ||
          'Прослушай голосовое сообщение пользователя и выполни его просьбу или ответь на вопрос.';
        userLogText = userLogText
          ? `${userLogText} [голосовое сообщение]`
          : '[голосовое сообщение]';
        messages.push({
          role: 'user',
          content: [
            { type: 'text', text: promptText },
            {
              type: 'file',
              data: message.audio.data,
              mediaType: message.audio.mediaType,
            },
          ],
        });
      } else {
        throw new Error(
          'Голосовые сообщения требуют либо LLM_PROVIDER=google (Gemini поддерживает аудио нативно), либо указанный OPENAI_API_KEY для Whisper.'
        );
      }
    } else if (userLogText) {
      messages.push({ role: 'user', content: userLogText });
    } else {
      throw new Error('Пустое сообщение: не передан ни текст, ни аудио.');
    }

    const recordedToolCalls: Array<{ toolName: string; status: 'ok' | 'error' }> =
      [];

    const agent = new ToolLoopAgent({
      model: resolved.model,
      instructions: this.buildInstructions(message),
      tools,
      stopWhen: isStepCount(10),
      onStepFinish: (step) => {
        for (const call of step.toolCalls) {
          recordedToolCalls.push({ toolName: call.toolName, status: 'ok' });
          this.options.memoryStore.logToolCall(
            message.sessionId,
            message.channel,
            call.toolName,
            call.input,
            'ok'
          );
        }
      },
    });

    const result = await agent.generate({ messages });
    const replyText =
      result.text.trim() || 'Готово (инструменты выполнены, текст ответа пуст).';

    this.options.memoryStore.appendMessage(
      message.sessionId,
      message.channel,
      'user',
      userLogText
    );
    this.options.memoryStore.appendMessage(
      message.sessionId,
      message.channel,
      'assistant',
      replyText
    );

    return {
      text: replyText,
      toolCalls: recordedToolCalls,
      model: resolved.label,
    };
  }
}
