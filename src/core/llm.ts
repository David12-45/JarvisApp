import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import { createGateway, transcribe, type LanguageModel } from 'ai';
import type { AppConfig } from '../config/env.js';

export interface ResolvedModel {
  model: LanguageModel;
  label: string;
  supportsNativeAudio: boolean;
}

export function resolveLanguageModel(
  llmConfig: AppConfig['llm']
): ResolvedModel {
  switch (llmConfig.provider) {
    case 'google': {
      if (!llmConfig.googleApiKey) {
        throw new Error(
          'LLM_PROVIDER=google requires GOOGLE_GENERATIVE_AI_API_KEY in .env.'
        );
      }
      const google = createGoogleGenerativeAI({
        apiKey: llmConfig.googleApiKey,
      });
      return {
        model: google(llmConfig.model),
        label: `google/${llmConfig.model}`,
        supportsNativeAudio: true,
      };
    }

    case 'openai': {
      if (!llmConfig.openaiApiKey) {
        throw new Error('LLM_PROVIDER=openai requires OPENAI_API_KEY in .env.');
      }
      const openai = createOpenAI({
        apiKey: llmConfig.openaiApiKey,
      });
      return {
        model: openai(llmConfig.model),
        label: `openai/${llmConfig.model}`,
        supportsNativeAudio: false,
      };
    }

    case 'anthropic': {
      if (!llmConfig.anthropicApiKey) {
        throw new Error(
          'LLM_PROVIDER=anthropic requires ANTHROPIC_API_KEY in .env.'
        );
      }
      const anthropic = createAnthropic({
        apiKey: llmConfig.anthropicApiKey,
      });
      return {
        model: anthropic(llmConfig.model),
        label: `anthropic/${llmConfig.model}`,
        supportsNativeAudio: false,
      };
    }

    case 'gateway': {
      if (!llmConfig.gatewayApiKey) {
        throw new Error(
          'LLM_PROVIDER=gateway requires AI_GATEWAY_API_KEY in .env.'
        );
      }
      const gw = createGateway({
        apiKey: llmConfig.gatewayApiKey,
      });
      const isGoogleModel = llmConfig.model.startsWith('google/');
      return {
        model: gw(llmConfig.model),
        label: `gateway/${llmConfig.model}`,
        supportsNativeAudio: isGoogleModel,
      };
    }
  }
}

export async function transcribeAudioIfPossible(
  llmConfig: AppConfig['llm'],
  audio: { data: Uint8Array; mediaType: string }
): Promise<string | null> {
  if (!llmConfig.openaiApiKey) {
    return null;
  }

  const openai = createOpenAI({ apiKey: llmConfig.openaiApiKey });
  const result = await transcribe({
    model: openai.transcription('whisper-1'),
    audio: audio.data,
  });
  return result.text.trim() || null;
}
