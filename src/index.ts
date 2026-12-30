import { serve } from '@hono/node-server';
import { createApp } from './api/server.js';
import type { WhatsAppAdapter } from './channels/channel.types.js';
import { TelegramChannel } from './channels/telegram/telegram.channel.js';
import {
  EvolutionWhatsAppChannel,
  WahaWhatsAppChannel,
} from './channels/whatsapp/gateway.channel.js';
import { MetaWhatsAppChannel } from './channels/whatsapp/meta-cloud.channel.js';
import { loadConfig } from './config/env.js';
import { GoogleAuthManager } from './connectors/google/auth.js';
import { GoogleCalendarConnector } from './connectors/google/calendar.connector.js';
import { GoogleDriveConnector } from './connectors/google/drive.connector.js';
import { GmailConnector } from './connectors/google/gmail.connector.js';
import { CustomWebhookConnector } from './connectors/http-webhook.connector.js';
import { MemoryConnector } from './connectors/memory.connector.js';
import { JarvisAgent } from './core/agent.js';
import { ConnectorRegistry } from './core/registry.js';
import { JarvisDatabase } from './storage/database.js';
import { MemoryStore } from './storage/memory.store.js';
import { TokenStore } from './storage/token.store.js';

async function main(): Promise<void> {
  const config = loadConfig();

  // 1. Storage
  const database = new JarvisDatabase(config.server.databasePath);
  const memoryStore = new MemoryStore(database);
  const tokenStore = new TokenStore(
    database,
    config.server.tokenEncryptionKey
  );

  // 2. Connectors & Registry
  const googleAuth = new GoogleAuthManager(config.google, tokenStore);
  const registry = new ConnectorRegistry();

  registry.register(new MemoryConnector(memoryStore));
  registry.register(new GmailConnector(googleAuth, config.server.baseUrl));
  registry.register(new GoogleDriveConnector(googleAuth, config.server.baseUrl));
  registry.register(
    new GoogleCalendarConnector(
      googleAuth,
      config.server.baseUrl,
      config.server.defaultTimezone
    )
  );
  registry.register(new CustomWebhookConnector(config.customWebhookTools));

  // 3. Jarvis Brain (Multi-Provider LLM + Tool Loop)
  const agent = new JarvisAgent({
    config,
    registry,
    memoryStore,
  });

  // 4. Channels (Telegram + WhatsApp)
  let telegramChannel: TelegramChannel | undefined;
  if (config.telegram.botToken) {
    telegramChannel = new TelegramChannel({
      config: config.telegram,
      onMessage: (msg) => agent.handleMessage(msg),
      onClearSession: (sessionId) => memoryStore.clearSession(sessionId),
      getStatusSummary: () => registry.formatStatusSummary(),
    });
  }

  let whatsAppChannel: WhatsAppAdapter | undefined;
  switch (config.whatsapp.provider) {
    case 'meta':
      whatsAppChannel = new MetaWhatsAppChannel(config.whatsapp, (msg) =>
        agent.handleMessage(msg)
      );
      break;
    case 'evolution':
      whatsAppChannel = new EvolutionWhatsAppChannel(config.whatsapp, (msg) =>
        agent.handleMessage(msg)
      );
      break;
    case 'waha':
      whatsAppChannel = new WahaWhatsAppChannel(config.whatsapp, (msg) =>
        agent.handleMessage(msg)
      );
      break;
    case 'disabled':
      break;
  }

  // 5. HTTP API & Webhook Server
  const app = createApp({
    config,
    agent,
    registry,
    memoryStore,
    googleAuth,
    telegramChannel,
    whatsAppChannel,
  });

  const server = serve(
    {
      fetch: app.fetch,
      port: config.server.port,
      hostname: config.server.host,
    },
    (info) => {
      console.log('===============================================');
      console.log(`🤖 Jarvis API server listening on http://${info.address}:${info.port}`);
      console.log(`🧠 LLM: ${config.llm.provider}/${config.llm.model}`);
      console.log(`📡 Telegram: ${telegramChannel ? config.telegram.mode : 'disabled'}`);
      console.log(`💬 WhatsApp: ${whatsAppChannel ? whatsAppChannel.provider : 'disabled'}`);
      console.log('-----------------------------------------------');
      console.log(registry.formatStatusSummary());
      console.log('===============================================');
    }
  );

  // Start Telegram polling or register webhook
  if (telegramChannel) {
    if (config.telegram.mode === 'polling') {
      await telegramChannel.startPolling();
    } else {
      await telegramChannel.configureWebhook(
        `${config.server.baseUrl}/webhooks/telegram`
      );
    }
  }

  // Graceful shutdown
  const shutdown = async (signal: string) => {
    console.log(`\nReceived ${signal}, shutting down Jarvis...`);
    if (telegramChannel) {
      await telegramChannel.stop();
    }
    server.close();
    database.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('Fatal startup error:', err);
  process.exit(1);
});
