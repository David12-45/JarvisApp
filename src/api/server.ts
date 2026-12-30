import crypto from 'node:crypto';
import { Hono, type Context, type Next } from 'hono';
import { cors } from 'hono/cors';
import { z } from 'zod';
import { registerPwaRoutes } from './pwa-static.js';
import type { WhatsAppAdapter } from '../channels/channel.types.js';
import type { TelegramChannel } from '../channels/telegram/telegram.channel.js';
import type { AppConfig } from '../config/env.js';
import type { GoogleAuthManager } from '../connectors/google/auth.js';
import type { JarvisAgent } from '../core/agent.js';
import type { ConnectorRegistry } from '../core/registry.js';
import type { MemoryStore } from '../storage/memory.store.js';

export interface ServerDeps {
  config: AppConfig;
  agent: JarvisAgent;
  registry: ConnectorRegistry;
  memoryStore: MemoryStore;
  googleAuth: GoogleAuthManager;
  telegramChannel?: TelegramChannel;
  whatsAppChannel?: WhatsAppAdapter;
}

const chatRequestSchema = z.object({
  text: z.string().min(1, 'text is required'),
  sessionId: z.string().min(1).default('api:default'),
  userId: z.string().min(1).default('api-user'),
  userName: z.string().optional(),
});

const memoryUpsertSchema = z.object({
  key: z.string().min(1),
  value: z.string().min(1),
  category: z.string().default('general'),
});

const sendWhatsAppSchema = z.object({
  to: z.string().min(5),
  text: z.string().min(1),
});

const sendTelegramSchema = z.object({
  chatId: z.union([z.string().min(1), z.number()]),
  text: z.string().min(1),
});

function timingSafeCompare(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function createApp(deps: ServerDeps): Hono {
  const app = new Hono();
  const pendingOAuthStates = new Map<string, number>();

  const configuredOrigin = deps.config.server.corsOrigin.trim();
  const allowedOrigins =
    configuredOrigin === '*' || configuredOrigin === ''
      ? '*'
      : configuredOrigin
          .split(',')
          .map((o) => o.trim())
          .filter(Boolean);

  app.use(
    '*',
    cors({
      origin: (origin) => {
        if (allowedOrigins === '*') return origin || '*';
        return allowedOrigins.includes(origin) ? origin : '';
      },
      allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowHeaders: ['Authorization', 'Content-Type', 'x-api-key'],
    })
  );

  const requireApiKey = async (c: Context, next: Next) => {
    const expected = deps.config.server.apiKey;
    if (!expected) {
      await next();
      return;
    }

    const authHeader = c.req.header('authorization') ?? '';
    const bearer = authHeader.startsWith('Bearer ')
      ? authHeader.slice(7).trim()
      : '';
    const headerKey = c.req.header('x-api-key') ?? '';
    const queryKey = c.req.query('api_key') ?? '';
    const provided = bearer || headerKey || queryKey;

    if (!provided || !timingSafeCompare(provided, expected)) {
      return c.json({ error: 'Unauthorized: invalid or missing API key' }, 401);
    }

    await next();
  };

  app.onError((err, c) => {
    console.error('[HTTP] Unhandled error:', err);
    const status = err instanceof z.ZodError ? 400 : 500;
    return c.json(
      {
        error: err instanceof Error ? err.message : 'Internal server error',
      },
      status
    );
  });

  // Public health endpoint
  app.get('/health', (c) => {
    return c.json({
      status: 'ok',
      service: 'jarvis-app',
      authRequired: Boolean(deps.config.server.apiKey),
      llm: {
        provider: deps.config.llm.provider,
        model: deps.config.llm.model,
      },
      channels: {
        telegram: deps.telegramChannel
          ? deps.config.telegram.mode
          : 'disabled',
        whatsapp: deps.whatsAppChannel?.provider ?? 'disabled',
      },
      connectors: deps.registry.listStatuses().map((item) => ({
        id: item.id,
        ready: item.ready,
        toolsCount: item.tools.length,
      })),
    });
  });

  // ==========================================
  // Protected Core REST API (/api/*)
  // ==========================================
  app.use('/api/*', requireApiKey);

  app.get('/api/auth/check', (c) => {
    return c.json({
      ok: true,
      authRequired: Boolean(deps.config.server.apiKey),
    });
  });

  app.post('/api/chat', async (c) => {
    const parsed = chatRequestSchema.parse(await c.req.json());
    const reply = await deps.agent.handleMessage({
      channel: 'api',
      sessionId: parsed.sessionId,
      userId: parsed.userId,
      userName: parsed.userName,
      text: parsed.text,
    });

    return c.json({
      sessionId: parsed.sessionId,
      ...reply,
    });
  });

  app.post('/api/chat/voice', async (c) => {
    const formData = await c.req.formData();
    const audioEntry = formData.get('audio');
    if (!(audioEntry instanceof File)) {
      return c.json({ error: 'Multipart field "audio" (File) is required' }, 400);
    }

    const maxBytes = 20 * 1024 * 1024;
    if (audioEntry.size === 0 || audioEntry.size > maxBytes) {
      return c.json(
        { error: 'Audio file must be between 1 byte and 20 MB' },
        400
      );
    }

    const sessionId =
      String(formData.get('sessionId') ?? '').trim() || 'pwa:default';
    const userId = String(formData.get('userId') ?? '').trim() || 'pwa-user';
    const userName = String(formData.get('userName') ?? '').trim() || undefined;
    const text = String(formData.get('text') ?? '').trim() || undefined;

    const audioBytes = new Uint8Array(await audioEntry.arrayBuffer());
    const mediaType = audioEntry.type || 'audio/mp4';

    const reply = await deps.agent.handleMessage({
      channel: 'api',
      sessionId,
      userId,
      userName,
      text,
      audio: {
        data: audioBytes,
        mediaType,
        fileName: audioEntry.name || 'voice.m4a',
      },
    });

    return c.json({
      sessionId,
      ...reply,
    });
  });

  app.get('/api/sessions/:sessionId/messages', (c) => {
    const sessionId = c.req.param('sessionId');
    const rawLimit = Number(c.req.query('limit') ?? '50');
    const limit = Number.isFinite(rawLimit)
      ? Math.min(Math.max(Math.trunc(rawLimit), 1), 200)
      : 50;
    const messages = deps.memoryStore.getRecentMessages(sessionId, limit);
    return c.json({ sessionId, count: messages.length, messages });
  });

  app.delete('/api/sessions/:sessionId', (c) => {
    const sessionId = c.req.param('sessionId');
    deps.memoryStore.clearSession(sessionId);
    return c.json({ cleared: true, sessionId });
  });

  app.get('/api/connectors', (c) => {
    return c.json({
      connectors: deps.registry.listStatuses(),
    });
  });

  app.get('/api/memory', (c) => {
    const category = c.req.query('category');
    const query = c.req.query('q');
    const items = query
      ? deps.memoryStore.searchFacts(query)
      : deps.memoryStore.listFacts(category);
    return c.json({ count: items.length, items });
  });

  app.post('/api/memory', async (c) => {
    const parsed = memoryUpsertSchema.parse(await c.req.json());
    const saved = deps.memoryStore.upsertFact(
      parsed.key,
      parsed.value,
      parsed.category
    );
    return c.json({ saved }, 201);
  });

  app.delete('/api/memory/:key', (c) => {
    const key = c.req.param('key');
    const deleted = deps.memoryStore.deleteFact(key);
    return c.json({ deleted, key });
  });

  app.post('/api/whatsapp/send', async (c) => {
    if (!deps.whatsAppChannel) {
      return c.json({ error: 'WhatsApp channel is not enabled' }, 400);
    }
    const parsed = sendWhatsAppSchema.parse(await c.req.json());
    await deps.whatsAppChannel.sendText(parsed.to, parsed.text);
    return c.json({ sent: true, provider: deps.whatsAppChannel.provider });
  });

  app.post('/api/telegram/send', async (c) => {
    if (!deps.telegramChannel) {
      return c.json({ error: 'Telegram channel is not enabled' }, 400);
    }
    const parsed = sendTelegramSchema.parse(await c.req.json());
    await deps.telegramChannel.bot.api.sendMessage(parsed.chatId, parsed.text);
    return c.json({ sent: true });
  });

  // ==========================================
  // Google Workspace OAuth2 Flow
  // ==========================================
  app.get('/auth/google', (c) => {
    if (!deps.googleAuth.isConfigured()) {
      return c.json(
        {
          error:
            'Google OAuth is not configured. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .env.',
        },
        400
      );
    }

    const state = crypto.randomBytes(24).toString('hex');
    pendingOAuthStates.set(state, Date.now() + 10 * 60 * 1000);

    // Cleanup expired states
    const now = Date.now();
    for (const [k, exp] of pendingOAuthStates.entries()) {
      if (exp < now) pendingOAuthStates.delete(k);
    }

    const url = deps.googleAuth.generateAuthUrl(state);
    return c.redirect(url);
  });

  app.get('/auth/google/callback', async (c) => {
    const code = c.req.query('code');
    const state = c.req.query('state');
    const error = c.req.query('error');

    if (error) {
      return c.html(
        `<h2>Авторизация отменена</h2><p>Google вернул ошибку: ${error}</p>`,
        400
      );
    }

    if (!code || !state) {
      return c.text('Missing code or state parameter', 400);
    }

    const expiresAt = pendingOAuthStates.get(state);
    pendingOAuthStates.delete(state);
    if (!expiresAt || expiresAt < Date.now()) {
      return c.text('Invalid or expired OAuth state. Try /auth/google again.', 400);
    }

    await deps.googleAuth.handleCallback(code);

    return c.html(`
      <!doctype html>
      <html lang="ru">
      <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
        <title>Jarvis — Google Workspace подключён</title>
      </head>
      <body style="font-family:-apple-system,BlinkMacSystemFont,system-ui,sans-serif;background:#060a14;color:#e6f1ff;max-width:520px;margin:0 auto;padding:60px 24px;text-align:center;">
        <h2 style="color:#38bdf8;">✅ Google Workspace подключён</h2>
        <p style="color:#94a3b8;line-height:1.5;">Gmail, Google Drive и Google Calendar теперь активны для Джарвиса.</p>
        <a href="/" style="display:inline-block;margin-top:20px;padding:12px 22px;border-radius:14px;background:#0ea5e9;color:#04111f;font-weight:600;text-decoration:none;">Вернуться в Jarvis</a>
      </body>
      </html>
    `);
  });

  app.post('/auth/google/disconnect', requireApiKey, (c) => {
    deps.googleAuth.disconnect();
    return c.json({ disconnected: true });
  });

  // ==========================================
  // Channel Webhooks (Telegram & WhatsApp)
  // ==========================================
  if (deps.telegramChannel) {
    const telegramHandler = deps.telegramChannel.createHonoWebhookHandler();
    app.post('/webhooks/telegram', (c) => telegramHandler(c));
  }

  const handleWhatsAppVerify = (c: Context) => {
    if (!deps.whatsAppChannel?.verifyWebhook) {
      return c.text('WhatsApp webhook verification not enabled', 404);
    }
    const result = deps.whatsAppChannel.verifyWebhook({
      'hub.mode': c.req.query('hub.mode'),
      'hub.verify_token': c.req.query('hub.verify_token'),
      'hub.challenge': c.req.query('hub.challenge'),
    });
    return c.text(result.body, result.status as 200 | 403);
  };

  const handleWhatsAppPost = async (c: Context) => {
    if (!deps.whatsAppChannel) {
      return c.json({ error: 'WhatsApp channel is disabled' }, 404);
    }
    const payload = await c.req.json();
    const outcome = await deps.whatsAppChannel.handleWebhook(payload);
    return c.json({ status: 'received', ...outcome });
  };

  app.get('/webhooks/whatsapp', handleWhatsAppVerify);
  app.post('/webhooks/whatsapp', handleWhatsAppPost);
  app.get('/webhooks/whatsapp/meta', handleWhatsAppVerify);
  app.post('/webhooks/whatsapp/meta', handleWhatsAppPost);
  app.post('/webhooks/whatsapp/evolution', handleWhatsAppPost);
  app.post('/webhooks/whatsapp/waha', handleWhatsAppPost);

  // ==========================================
  // iPhone PWA Frontend (/, /manifest.webmanifest, /sw.js, /icons/*)
  // ==========================================
  registerPwaRoutes(app);

  return app;
}
