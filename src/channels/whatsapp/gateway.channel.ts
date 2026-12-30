import type { AppConfig } from '../../config/env.js';
import {
  isPhoneAllowed,
  normalizePhone,
  splitMessage,
  type MessageHandler,
  type WhatsAppAdapter,
} from '../channel.types.js';

interface EvolutionWebhookPayload {
  event?: string;
  data?: {
    key?: {
      remoteJid?: string;
      fromMe?: boolean;
    };
    pushName?: string;
    message?: {
      conversation?: string;
      extendedTextMessage?: { text?: string };
      audioMessage?: { mimetype?: string };
      base64?: string;
    };
  };
}

interface WahaWebhookPayload {
  event?: string;
  payload?: {
    from?: string;
    fromMe?: boolean;
    body?: string;
    _data?: {
      notifyName?: string;
    };
    media?: {
      url?: string;
      mimetype?: string;
    };
  };
}

/**
 * Adapter for Evolution API (self-hosted WhatsApp gateway via QR code).
 */
export class EvolutionWhatsAppChannel implements WhatsAppAdapter {
  public readonly provider = 'evolution' as const;

  constructor(
    private readonly config: AppConfig['whatsapp'],
    private readonly onMessage: MessageHandler
  ) {}

  async handleWebhook(
    payload: unknown
  ): Promise<{ handled: boolean; repliesSent: number }> {
    const body = payload as EvolutionWebhookPayload;
    if (body?.data?.key?.fromMe) {
      return { handled: false, repliesSent: 0 };
    }

    const remoteJid = body?.data?.key?.remoteJid;
    if (!remoteJid || remoteJid.endsWith('@g.us')) {
      // Ignore group messages by default so Jarvis does not spam group chats
      return { handled: false, repliesSent: 0 };
    }

    const phone = normalizePhone(remoteJid.split('@')[0] ?? '');
    if (!phone || !isPhoneAllowed(this.config, phone)) {
      return { handled: false, repliesSent: 0 };
    }

    const text =
      body?.data?.message?.conversation ??
      body?.data?.message?.extendedTextMessage?.text;

    let audio:
      | { data: Uint8Array; mediaType: string; fileName?: string }
      | undefined;

    if (body?.data?.message?.audioMessage && body?.data?.message?.base64) {
      audio = {
        data: new Uint8Array(Buffer.from(body.data.message.base64, 'base64')),
        mediaType: body.data.message.audioMessage.mimetype ?? 'audio/ogg',
        fileName: 'voice.ogg',
      };
    }

    if (!text && !audio) {
      return { handled: false, repliesSent: 0 };
    }

    const reply = await this.onMessage({
      channel: 'whatsapp',
      sessionId: `whatsapp:${phone}`,
      userId: phone,
      userName: body?.data?.pushName,
      text,
      audio,
    });

    await this.sendText(phone, reply.text);
    return { handled: true, repliesSent: 1 };
  }

  async sendText(toPhone: string, text: string): Promise<void> {
    const { apiUrl, apiKey, instance } = this.config.evolution;
    if (!apiUrl || !apiKey) {
      throw new Error(
        'Evolution API credentials missing (WHATSAPP_EVOLUTION_API_URL / WHATSAPP_EVOLUTION_API_KEY).'
      );
    }

    const endpoint = `${apiUrl}/message/sendText/${encodeURIComponent(instance)}`;
    for (const chunk of splitMessage(text, 4000)) {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          apikey: apiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          number: normalizePhone(toPhone),
          text: chunk,
        }),
      });
      if (!response.ok) {
        const errText = await response.text();
        throw new Error(`Evolution API send failed (${response.status}): ${errText}`);
      }
    }
  }
}

/**
 * Adapter for WAHA (WhatsApp HTTP API).
 */
export class WahaWhatsAppChannel implements WhatsAppAdapter {
  public readonly provider = 'waha' as const;

  constructor(
    private readonly config: AppConfig['whatsapp'],
    private readonly onMessage: MessageHandler
  ) {}

  async handleWebhook(
    payload: unknown
  ): Promise<{ handled: boolean; repliesSent: number }> {
    const body = payload as WahaWebhookPayload;
    const msg = body?.payload;
    if (!msg || msg.fromMe || !msg.from || msg.from.endsWith('@g.us')) {
      return { handled: false, repliesSent: 0 };
    }

    const phone = normalizePhone(msg.from.split('@')[0] ?? '');
    if (!phone || !isPhoneAllowed(this.config, phone)) {
      return { handled: false, repliesSent: 0 };
    }

    let audio:
      | { data: Uint8Array; mediaType: string; fileName?: string }
      | undefined;

    if (msg.media?.url && msg.media.mimetype?.startsWith('audio/')) {
      const headers: Record<string, string> = {};
      if (this.config.waha.apiKey) {
        headers['X-Api-Key'] = this.config.waha.apiKey;
      }
      const res = await fetch(msg.media.url, { headers });
      if (res.ok) {
        audio = {
          data: new Uint8Array(await res.arrayBuffer()),
          mediaType: msg.media.mimetype,
          fileName: 'voice.ogg',
        };
      }
    }

    if (!msg.body && !audio) {
      return { handled: false, repliesSent: 0 };
    }

    const reply = await this.onMessage({
      channel: 'whatsapp',
      sessionId: `whatsapp:${phone}`,
      userId: phone,
      userName: msg._data?.notifyName,
      text: msg.body,
      audio,
    });

    await this.sendText(phone, reply.text);
    return { handled: true, repliesSent: 1 };
  }

  async sendText(toPhone: string, text: string): Promise<void> {
    const { apiUrl, apiKey, session } = this.config.waha;
    if (!apiUrl) {
      throw new Error('WAHA API URL missing (WHATSAPP_WAHA_API_URL).');
    }

    const endpoint = `${apiUrl}/api/sendText`;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (apiKey) {
      headers['X-Api-Key'] = apiKey;
    }

    for (const chunk of splitMessage(text, 4000)) {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          session,
          chatId: `${normalizePhone(toPhone)}@c.us`,
          text: chunk,
        }),
      });
      if (!response.ok) {
        const errText = await response.text();
        throw new Error(`WAHA send failed (${response.status}): ${errText}`);
      }
    }
  }
}
