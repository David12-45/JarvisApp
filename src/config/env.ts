import 'dotenv/config';
import { z } from 'zod';

const customWebhookToolSchema = z.object({
  name: z
    .string()
    .regex(/^[a-zA-Z0-9_-]+$/, 'Tool name must be alphanumeric with _ or -'),
  description: z.string().min(1),
  method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']).default('POST'),
  url: z.string().url(),
  headers: z.record(z.string(), z.string()).optional(),
});

export type CustomWebhookToolConfig = z.infer<typeof customWebhookToolSchema>;

const envSchema = z.object({
  // Server
  PORT: z.coerce.number().int().positive().default(3000),
  HOST: z.string().default('0.0.0.0'),
  BASE_URL: z.string().url().default('http://localhost:3000'),
  JARVIS_API_KEY: z.string().default(''),
  TOKEN_ENCRYPTION_KEY: z.string().default(''),
  DATABASE_PATH: z.string().default('./data/jarvis.db'),
  DEFAULT_TIMEZONE: z.string().default('Asia/Almaty'),
  DEFAULT_LANGUAGE: z.string().default('ru'),
  CORS_ORIGIN: z.string().default('*'),

  // LLM
  LLM_PROVIDER: z
    .enum(['google', 'openai', 'anthropic', 'gateway'])
    .default('google'),
  LLM_MODEL: z.string().default('gemini-2.5-flash'),
  GOOGLE_GENERATIVE_AI_API_KEY: z.string().default(''),
  OPENAI_API_KEY: z.string().default(''),
  ANTHROPIC_API_KEY: z.string().default(''),
  AI_GATEWAY_API_KEY: z.string().default(''),

  // Google Workspace OAuth2
  GOOGLE_CLIENT_ID: z.string().default(''),
  GOOGLE_CLIENT_SECRET: z.string().default(''),
  GOOGLE_REDIRECT_URI: z.string().default(''),

  // Telegram
  TELEGRAM_BOT_TOKEN: z.string().default(''),
  TELEGRAM_MODE: z.enum(['polling', 'webhook']).default('polling'),
  TELEGRAM_WEBHOOK_SECRET: z.string().default(''),
  TELEGRAM_ALLOWED_USER_IDS: z.string().default(''),

  // WhatsApp
  WHATSAPP_PROVIDER: z
    .enum(['disabled', 'meta', 'evolution', 'waha'])
    .default('disabled'),
  WHATSAPP_ALLOWED_PHONES: z.string().default(''),

  WHATSAPP_META_ACCESS_TOKEN: z.string().default(''),
  WHATSAPP_META_PHONE_NUMBER_ID: z.string().default(''),
  WHATSAPP_META_VERIFY_TOKEN: z.string().default('jarvis-verify-token'),
  WHATSAPP_META_API_VERSION: z.string().default('v22.0'),

  WHATSAPP_EVOLUTION_API_URL: z.string().default(''),
  WHATSAPP_EVOLUTION_API_KEY: z.string().default(''),
  WHATSAPP_EVOLUTION_INSTANCE: z.string().default('jarvis'),

  WHATSAPP_WAHA_API_URL: z.string().default(''),
  WHATSAPP_WAHA_API_KEY: z.string().default(''),
  WHATSAPP_WAHA_SESSION: z.string().default('default'),

  // Custom REST API connectors
  CUSTOM_WEBHOOK_TOOLS: z.string().default('[]'),
});

export interface AppConfig {
  server: {
    port: number;
    host: string;
    baseUrl: string;
    apiKey: string;
    tokenEncryptionKey: string;
    databasePath: string;
    defaultTimezone: string;
    defaultLanguage: string;
    corsOrigin: string;
  };
  llm: {
    provider: 'google' | 'openai' | 'anthropic' | 'gateway';
    model: string;
    googleApiKey: string;
    openaiApiKey: string;
    anthropicApiKey: string;
    gatewayApiKey: string;
  };
  google: {
    clientId: string;
    clientSecret: string;
    redirectUri: string;
  };
  telegram: {
    botToken: string;
    mode: 'polling' | 'webhook';
    webhookSecret: string;
    allowedUserIds: Set<string>;
  };
  whatsapp: {
    provider: 'disabled' | 'meta' | 'evolution' | 'waha';
    allowedPhones: Set<string>;
    meta: {
      accessToken: string;
      phoneNumberId: string;
      verifyToken: string;
      apiVersion: string;
    };
    evolution: {
      apiUrl: string;
      apiKey: string;
      instance: string;
    };
    waha: {
      apiUrl: string;
      apiKey: string;
      session: string;
    };
  };
  customWebhookTools: CustomWebhookToolConfig[];
}

function parseCsvSet(raw: string): Set<string> {
  return new Set(
    raw
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)
  );
}

function parseCustomWebhookTools(raw: string): CustomWebhookToolConfig[] {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '[]') return [];
  const parsed = JSON.parse(trimmed);
  return z.array(customWebhookToolSchema).parse(parsed);
}

export function loadConfig(source: NodeJS.ProcessEnv = process.env): AppConfig {
  const env = envSchema.parse(source);
  const baseUrl = env.BASE_URL.replace(/\/+$/, '');

  return {
    server: {
      port: env.PORT,
      host: env.HOST,
      baseUrl,
      apiKey: env.JARVIS_API_KEY,
      tokenEncryptionKey: env.TOKEN_ENCRYPTION_KEY,
      databasePath: env.DATABASE_PATH,
      defaultTimezone: env.DEFAULT_TIMEZONE,
      defaultLanguage: env.DEFAULT_LANGUAGE,
      corsOrigin: env.CORS_ORIGIN,
    },
    llm: {
      provider: env.LLM_PROVIDER,
      model: env.LLM_MODEL,
      googleApiKey: env.GOOGLE_GENERATIVE_AI_API_KEY,
      openaiApiKey: env.OPENAI_API_KEY,
      anthropicApiKey: env.ANTHROPIC_API_KEY,
      gatewayApiKey: env.AI_GATEWAY_API_KEY,
    },
    google: {
      clientId: env.GOOGLE_CLIENT_ID,
      clientSecret: env.GOOGLE_CLIENT_SECRET,
      redirectUri:
        env.GOOGLE_REDIRECT_URI || `${baseUrl}/auth/google/callback`,
    },
    telegram: {
      botToken: env.TELEGRAM_BOT_TOKEN,
      mode: env.TELEGRAM_MODE,
      webhookSecret: env.TELEGRAM_WEBHOOK_SECRET,
      allowedUserIds: parseCsvSet(env.TELEGRAM_ALLOWED_USER_IDS),
    },
    whatsapp: {
      provider: env.WHATSAPP_PROVIDER,
      allowedPhones: parseCsvSet(env.WHATSAPP_ALLOWED_PHONES),
      meta: {
        accessToken: env.WHATSAPP_META_ACCESS_TOKEN,
        phoneNumberId: env.WHATSAPP_META_PHONE_NUMBER_ID,
        verifyToken: env.WHATSAPP_META_VERIFY_TOKEN,
        apiVersion: env.WHATSAPP_META_API_VERSION,
      },
      evolution: {
        apiUrl: env.WHATSAPP_EVOLUTION_API_URL.replace(/\/+$/, ''),
        apiKey: env.WHATSAPP_EVOLUTION_API_KEY,
        instance: env.WHATSAPP_EVOLUTION_INSTANCE,
      },
      waha: {
        apiUrl: env.WHATSAPP_WAHA_API_URL.replace(/\/+$/, ''),
        apiKey: env.WHATSAPP_WAHA_API_KEY,
        session: env.WHATSAPP_WAHA_SESSION,
      },
    },
    customWebhookTools: parseCustomWebhookTools(env.CUSTOM_WEBHOOK_TOOLS),
  };
}
