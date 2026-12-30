import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { describe, it } from 'node:test';
import { MockLanguageModelV4 } from 'ai/test';
import { createApp } from '../src/api/server.js';
import { MetaWhatsAppChannel } from '../src/channels/whatsapp/meta-cloud.channel.js';
import { loadConfig } from '../src/config/env.js';
import { GoogleAuthManager } from '../src/connectors/google/auth.js';
import { GoogleCalendarConnector } from '../src/connectors/google/calendar.connector.js';
import { GoogleDriveConnector } from '../src/connectors/google/drive.connector.js';
import { GmailConnector } from '../src/connectors/google/gmail.connector.js';
import { CustomWebhookConnector } from '../src/connectors/http-webhook.connector.js';
import { MemoryConnector } from '../src/connectors/memory.connector.js';
import { JarvisAgent } from '../src/core/agent.js';
import { ConnectorRegistry } from '../src/core/registry.js';
import { JarvisDatabase } from '../src/storage/database.js';
import { MemoryStore } from '../src/storage/memory.store.js';
import { TokenStore } from '../src/storage/token.store.js';

function createTestConfig() {
  return loadConfig({
    DATABASE_PATH: ':memory:',
    JARVIS_API_KEY: 'test-secret-key',
    WHATSAPP_PROVIDER: 'meta',
    WHATSAPP_META_VERIFY_TOKEN: 'verify-me-123',
    CUSTOM_WEBHOOK_TOOLS: JSON.stringify([
      {
        name: 'crm_lookup',
        description: 'Look up customer in CRM',
        method: 'GET',
        url: 'https://example.com/api/crm',
      },
    ]),
  });
}

describe('Jarvis Storage & Encryption', () => {
  it('encrypts and decrypts OAuth tokens using AES-256-GCM', () => {
    const db = new JarvisDatabase(':memory:');
    const keyHex = crypto.randomBytes(32).toString('hex');
    const store = new TokenStore(db, keyHex);

    store.save('google_workspace', {
      access_token: 'ya29.secret-access',
      refresh_token: '1//secret-refresh',
      expiry_date: 1893456000000,
    });

    const rawRow = db.db
      .prepare('SELECT payload, encrypted FROM oauth_tokens WHERE provider = ?')
      .get('google_workspace') as { payload: string; encrypted: number };

    assert.equal(rawRow.encrypted, 1);
    assert.equal(rawRow.payload.includes('ya29.secret-access'), false);

    const loaded = store.get('google_workspace');
    assert.equal(loaded?.access_token, 'ya29.secret-access');
    assert.equal(loaded?.refresh_token, '1//secret-refresh');
    db.close();
  });

  it('stores, searches, and deletes long-term memory facts and chat history', () => {
    const db = new JarvisDatabase(':memory:');
    const memory = new MemoryStore(db);

    memory.upsertFact('work_email', 'boss@company.com', 'contacts');
    memory.upsertFact('timezone', 'Asia/Almaty', 'preferences');

    assert.equal(memory.listFacts().length, 2);
    assert.equal(memory.searchFacts('boss').length, 1);
    assert.equal(memory.deleteFact('work_email'), true);
    assert.equal(memory.listFacts().length, 1);

    memory.appendMessage('telegram:123', 'telegram', 'user', 'Привет');
    memory.appendMessage('telegram:123', 'telegram', 'assistant', 'Здравствуйте!');

    const recent = memory.getRecentMessages('telegram:123');
    assert.equal(recent.length, 2);
    assert.equal(recent[0].role, 'user');
    assert.equal(recent[1].role, 'assistant');

    memory.clearSession('telegram:123');
    assert.equal(memory.getRecentMessages('telegram:123').length, 0);
    db.close();
  });
});

describe('Jarvis Connectors, Agent Tool Loop & HTTP API', () => {
  it('registers all connectors and runs a multi-step tool loop with MemoryConnector', async () => {
    const config = createTestConfig();
    const db = new JarvisDatabase(':memory:');
    const memoryStore = new MemoryStore(db);
    const tokenStore = new TokenStore(db);
    const googleAuth = new GoogleAuthManager(config.google, tokenStore);
    const registry = new ConnectorRegistry();

    registry.register(new MemoryConnector(memoryStore));
    registry.register(new GmailConnector(googleAuth, config.server.baseUrl));
    registry.register(
      new GoogleDriveConnector(googleAuth, config.server.baseUrl)
    );
    registry.register(
      new GoogleCalendarConnector(
        googleAuth,
        config.server.baseUrl,
        config.server.defaultTimezone
      )
    );
    registry.register(new CustomWebhookConnector(config.customWebhookTools));

    const tools = registry.getAllTools();
    assert.ok('gmail_search_messages' in tools);
    assert.ok('drive_search_files' in tools);
    assert.ok('calendar_list_events' in tools);
    assert.ok('memory_save' in tools);
    assert.ok('api_crm_lookup' in tools);

    let step = 0;
    const mockModel = new MockLanguageModelV4({
      doGenerate: async () => {
        step++;
        if (step === 1) {
          return {
            content: [
              {
                type: 'tool-call',
                toolCallId: 'call-1',
                toolName: 'memory_save',
                input: JSON.stringify({
                  key: 'favorite_drink',
                  value: 'Espresso',
                  category: 'preferences',
                }),
              },
            ],
            finishReason: { unified: 'tool-calls', raw: 'tool-calls' },
            usage: {
              inputTokens: {
                total: 20,
                noCache: 20,
                cacheRead: 0,
                cacheWrite: 0,
              },
              outputTokens: { total: 10, text: 0, reasoning: 0 },
            },
            warnings: [],
          };
        }
        return {
          content: [
            {
              type: 'text',
              text: 'Запомнил, что ваш любимый напиток — эспрессо.',
            },
          ],
          finishReason: { unified: 'stop', raw: 'stop' },
          usage: {
            inputTokens: {
              total: 30,
              noCache: 30,
              cacheRead: 0,
              cacheWrite: 0,
            },
            outputTokens: { total: 12, text: 12, reasoning: 0 },
          },
          warnings: [],
        };
      },
    });

    const agent = new JarvisAgent({
      config,
      registry,
      memoryStore,
      modelOverride: {
        model: mockModel,
        label: 'mock/test-model',
      },
    });

    const whatsAppChannel = new MetaWhatsAppChannel(config.whatsapp, (msg) =>
      agent.handleMessage(msg)
    );

    const app = createApp({
      config,
      agent,
      registry,
      memoryStore,
      googleAuth,
      whatsAppChannel,
    });

    // 1. Public health endpoint works without API key
    const healthRes = await app.request('/health');
    assert.equal(healthRes.status, 200);
    const healthJson = (await healthRes.json()) as { status: string };
    assert.equal(healthJson.status, 'ok');

    // 2. Protected /api/chat rejects missing API key
    const unauthRes = await app.request('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Запомни мой любимый напиток: эспрессо' }),
    });
    assert.equal(unauthRes.status, 401);

    // 3. Protected /api/chat executes tool loop and persists memory fact
    const chatRes = await app.request('/api/chat', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer test-secret-key',
      },
      body: JSON.stringify({
        sessionId: 'api:user-1',
        text: 'Запомни мой любимый напиток: эспрессо',
      }),
    });
    assert.equal(chatRes.status, 200);
    const chatJson = (await chatRes.json()) as {
      text: string;
      toolCalls: Array<{ toolName: string }>;
    };
    assert.equal(chatJson.text, 'Запомнил, что ваш любимый напиток — эспрессо.');
    assert.equal(chatJson.toolCalls.length, 1);
    assert.equal(chatJson.toolCalls[0].toolName, 'memory_save');

    // Verify memory fact actually persisted in SQLite
    const savedFacts = memoryStore.searchFacts('Espresso');
    assert.equal(savedFacts.length, 1);
    assert.equal(savedFacts[0].key, 'favorite_drink');

    // 4. WhatsApp Meta webhook verification challenge
    const verifyRes = await app.request(
      '/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=verify-me-123&hub.challenge=challenge-ok'
    );
    assert.equal(verifyRes.status, 200);
    assert.equal(await verifyRes.text(), 'challenge-ok');

    // 5. Session history endpoint returns persisted PWA/API messages
    const historyRes = await app.request('/api/sessions/api:user-1/messages', {
      headers: { Authorization: 'Bearer test-secret-key' },
    });
    assert.equal(historyRes.status, 200);
    const historyJson = (await historyRes.json()) as {
      count: number;
      messages: Array<{ role: string; content: string }>;
    };
    assert.equal(historyJson.count, 2);
    assert.equal(historyJson.messages[0].role, 'user');
    assert.equal(historyJson.messages[1].role, 'assistant');

    // 6. iPhone PWA static routes: index.html, manifest, service worker, PNG icon
    const indexRes = await app.request('/');
    assert.equal(indexRes.status, 200);
    const indexHtml = await indexRes.text();
    assert.ok(indexHtml.includes('apple-mobile-web-app-capable'));
    assert.ok(indexHtml.includes('./manifest.webmanifest'));

    const manifestRes = await app.request('/manifest.webmanifest');
    assert.equal(manifestRes.status, 200);
    assert.ok(
      (manifestRes.headers.get('content-type') ?? '').includes(
        'application/manifest+json'
      )
    );

    const swRes = await app.request('/sw.js');
    assert.equal(swRes.status, 200);
    assert.equal(swRes.headers.get('service-worker-allowed'), '/');

    const iconRes = await app.request('/icons/icon-180.png');
    assert.equal(iconRes.status, 200);
    assert.equal(iconRes.headers.get('content-type'), 'image/png');

    db.close();
  });

  it('accepts multipart voice uploads at POST /api/chat/voice', async () => {
    const config = createTestConfig();
    const db = new JarvisDatabase(':memory:');
    const memoryStore = new MemoryStore(db);
    const tokenStore = new TokenStore(db);
    const googleAuth = new GoogleAuthManager(config.google, tokenStore);
    const registry = new ConnectorRegistry();
    registry.register(new MemoryConnector(memoryStore));

    const mockModel = new MockLanguageModelV4({
      doGenerate: async () => ({
        content: [{ type: 'text', text: 'Голосовое сообщение принято!' }],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: {
          inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 5, text: 5, reasoning: 0 },
        },
        warnings: [],
      }),
    });

    const agent = new JarvisAgent({
      config,
      registry,
      memoryStore,
      modelOverride: {
        model: mockModel,
        label: 'mock/audio-capable',
        supportsNativeAudio: true,
      },
    });

    const app = createApp({
      config,
      agent,
      registry,
      memoryStore,
      googleAuth,
    });

    const form = new FormData();
    form.append(
      'audio',
      new File([new Uint8Array([0, 1, 2, 3])], 'voice.m4a', {
        type: 'audio/mp4',
      })
    );
    form.append('sessionId', 'pwa:iphone-test');

    const res = await app.request('/api/chat/voice', {
      method: 'POST',
      headers: { Authorization: 'Bearer test-secret-key' },
      body: form,
    });
    assert.equal(res.status, 200);
    const json = (await res.json()) as { text: string; sessionId: string };
    assert.equal(json.text, 'Голосовое сообщение принято!');
    assert.equal(json.sessionId, 'pwa:iphone-test');

    db.close();
  });
});
