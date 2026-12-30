import { Bot, webhookCallback, type Context } from 'grammy';
import type { AppConfig } from '../../config/env.js';
import { splitMessage, type MessageHandler } from '../channel.types.js';

export interface TelegramChannelDeps {
  config: AppConfig['telegram'];
  onMessage: MessageHandler;
  onClearSession: (sessionId: string) => void;
  getStatusSummary: () => string;
}

export class TelegramChannel {
  public readonly bot: Bot;
  private isPolling = false;

  constructor(private readonly deps: TelegramChannelDeps) {
    if (!deps.config.botToken) {
      throw new Error('TELEGRAM_BOT_TOKEN is required to initialize TelegramChannel.');
    }

    this.bot = new Bot(deps.config.botToken);
    this.registerHandlers();
  }

  private isAuthorized(ctx: Context): boolean {
    const allowed = this.deps.config.allowedUserIds;
    if (allowed.size === 0) return true;
    const userId = ctx.from?.id ? String(ctx.from.id) : '';
    return allowed.has(userId);
  }

  private getSessionId(ctx: Context): string {
    const chatId = ctx.chat?.id ?? ctx.from?.id ?? 'unknown';
    return `telegram:${chatId}`;
  }

  private registerHandlers(): void {
    this.bot.use(async (ctx, next) => {
      if (!this.isAuthorized(ctx)) {
        const userId = ctx.from?.id ?? 'unknown';
        await ctx.reply(
          `Доступ ограничен. Ваш Telegram User ID: ${userId}. Добавьте его в TELEGRAM_ALLOWED_USER_IDS в .env.`
        );
        return;
      }
      await next();
    });

    this.bot.command('start', async (ctx) => {
      await ctx.reply(
        [
          'Привет! Я Джарвис — твой персональный AI-ассистент.',
          'Я умею работать с твоей почтой (Gmail), диском (Google Drive), календарем (Google Calendar) и памятью.',
          '',
          'Команды:',
          '/status — статус подключённых коннекторов',
          '/clear — очистить историю текущего диалога',
          '/help — подсказка по возможностям',
          '',
          'Можешь писать текстом или отправлять голосовые сообщения.',
        ].join('\n')
      );
    });

    this.bot.command('help', async (ctx) => {
      await ctx.reply(
        [
          'Примеры запросов:',
          '• "Какие у меня встречи сегодня и завтра?"',
          '• "Поставь встречу с Алексеем завтра в 15:00 на 1 час"',
          '• "Проверь последние непрочитанные письма"',
          '• "Найди на Google Диске файл с бюджетом"',
          '• "Запомни, что мой рабочий email — name@company.com"',
        ].join('\n')
      );
    });

    this.bot.command('status', async (ctx) => {
      await ctx.reply(this.deps.getStatusSummary());
    });

    this.bot.command('clear', async (ctx) => {
      const sessionId = this.getSessionId(ctx);
      this.deps.onClearSession(sessionId);
      await ctx.reply('История диалога очищена.');
    });

    this.bot.on('message:text', async (ctx) => {
      const text = ctx.message.text.trim();
      if (!text || text.startsWith('/')) return;

      await this.processMessage(ctx, { text });
    });

    this.bot.on(['message:voice', 'message:audio'], async (ctx) => {
      try {
        await ctx.replyWithChatAction('typing');
        const file = await ctx.getFile();
        if (!file.file_path) {
          await ctx.reply('Не удалось получить аудиофайл из Telegram.');
          return;
        }

        const downloadUrl = `https://api.telegram.org/file/bot${this.deps.config.botToken}/${file.file_path}`;
        const response = await fetch(downloadUrl);
        if (!response.ok) {
          throw new Error(`Telegram file download failed: ${response.status}`);
        }
        const buffer = new Uint8Array(await response.arrayBuffer());
        const mimeType =
          ctx.message.voice?.mime_type ??
          ctx.message.audio?.mime_type ??
          'audio/ogg';
        const caption = ctx.message.caption?.trim();

        await this.processMessage(ctx, {
          text: caption,
          audio: {
            data: buffer,
            mediaType: mimeType,
            fileName: file.file_path.split('/').pop() ?? 'voice.ogg',
          },
        });
      } catch (error) {
        console.error('[Telegram] Voice handling error:', error);
        await ctx.reply(
          'Не удалось обработать голосовое сообщение. Убедитесь, что выбран мультимодальный LLM (Gemini) или указан OPENAI_API_KEY для Whisper.'
        );
      }
    });

    this.bot.catch((err) => {
      console.error('[Telegram] Bot error:', err.error);
    });
  }

  private async processMessage(
    ctx: Context,
    payload: {
      text?: string;
      audio?: { data: Uint8Array; mediaType: string; fileName?: string };
    }
  ): Promise<void> {
    const typingInterval = setInterval(() => {
      ctx.replyWithChatAction('typing').catch(() => {});
    }, 4000);

    try {
      await ctx.replyWithChatAction('typing');
      const reply = await this.deps.onMessage({
        channel: 'telegram',
        sessionId: this.getSessionId(ctx),
        userId: String(ctx.from?.id ?? 'unknown'),
        userName: [ctx.from?.first_name, ctx.from?.last_name]
          .filter(Boolean)
          .join(' ')
          .trim() || ctx.from?.username,
        text: payload.text,
        audio: payload.audio,
      });

      const chunks = splitMessage(reply.text, 4000);
      for (const chunk of chunks) {
        await ctx.reply(chunk);
      }
    } catch (error) {
      console.error('[Telegram] Error replying to user:', error);
      const message =
        error instanceof Error ? error.message : 'Неизвестная ошибка';
      await ctx.reply(`Ошибка при выполнении запроса: ${message}`);
    } finally {
      clearInterval(typingInterval);
    }
  }

  async startPolling(): Promise<void> {
    if (this.isPolling) return;
    this.isPolling = true;
    await this.bot.api.deleteWebhook({ drop_pending_updates: false });
    void this.bot.start({
      onStart: (botInfo) => {
        console.log(`[Telegram] Bot @${botInfo.username} started in polling mode.`);
      },
    });
  }

  async configureWebhook(webhookUrl: string): Promise<void> {
    await this.bot.api.setWebhook(webhookUrl, {
      secret_token: this.deps.config.webhookSecret || undefined,
    });
    console.log(`[Telegram] Webhook registered: ${webhookUrl}`);
  }

  createHonoWebhookHandler() {
    return webhookCallback(this.bot, 'hono', {
      secretToken: this.deps.config.webhookSecret || undefined,
    });
  }

  async stop(): Promise<void> {
    if (this.isPolling) {
      await this.bot.stop();
      this.isPolling = false;
    }
  }
}
