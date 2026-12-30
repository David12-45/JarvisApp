import type { AppConfig } from '../../config/env.js';
import {
  isPhoneAllowed,
  normalizePhone,
  splitMessage,
  type MessageHandler,
  type WhatsAppAdapter,
} from '../channel.types.js';

interface MetaWebhookPayload {
  entry?: Array<{
    changes?: Array<{
      value?: {
        contacts?: Array<{
          wa_id?: string;
          profile?: { name?: string };
        }>;
        messages?: Array<{
          id?: string;
          from?: string;
          type?: string;
          text?: { body?: string };
          audio?: { id?: string; mime_type?: string };
        }>;
      };
    }>;
  }>;
}

export class MetaWhatsAppChannel implements WhatsAppAdapter {
  public readonly provider = 'meta' as const;

  constructor(
    private readonly config: AppConfig['whatsapp'],
    private readonly onMessage: MessageHandler
  ) {}

  verifyWebhook(query: Record<string, string | undefined>): {
    ok: boolean;
    body: string;
    status: number;
  } {
    const mode = query['hub.mode'];
    const token = query['hub.verify_token'];
    const challenge = query['hub.challenge'];

    if (
      mode === 'subscribe' &&
      token &&
      token === this.config.meta.verifyToken &&
      challenge
    ) {
      return { ok: true, body: challenge, status: 200 };
    }

    return { ok: false, body: 'Forbidden', status: 403 };
  }

  async handleWebhook(
    payload: unknown
  ): Promise<{ handled: boolean; repliesSent: number }> {
    const data = payload as MetaWebhookPayload;
    const entries = data?.entry ?? [];
    let repliesSent = 0;

    for (const entry of entries) {
      for (const change of entry.changes ?? []) {
        const value = change.value;
        if (!value?.messages?.length) continue;

        const contactMap = new Map<string, string>();
        for (const c of value.contacts ?? []) {
          if (c.wa_id && c.profile?.name) {
            contactMap.set(normalizePhone(c.wa_id), c.profile.name);
          }
        }

        for (const msg of value.messages) {
          if (!msg.from) continue;
          const phone = normalizePhone(msg.from);

          if (!isPhoneAllowed(this.config, phone)) {
            console.warn(`[WhatsApp:Meta] Blocked message from unauthorized phone: ${phone}`);
            continue;
          }

          const userName = contactMap.get(phone);
          let text: string | undefined;
          let audio:
            | { data: Uint8Array; mediaType: string; fileName?: string }
            | undefined;

          if (msg.type === 'text' && msg.text?.body) {
            text = msg.text.body;
          } else if (msg.type === 'audio' && msg.audio?.id) {
            audio = await this.downloadMedia(
              msg.audio.id,
              msg.audio.mime_type ?? 'audio/ogg'
            );
          } else {
            await this.sendText(
              phone,
              'Я пока поддерживаю текстовые и голосовые сообщения в WhatsApp.'
            );
            repliesSent++;
            continue;
          }

          try {
            const reply = await this.onMessage({
              channel: 'whatsapp',
              sessionId: `whatsapp:${phone}`,
              userId: phone,
              userName,
              text,
              audio,
            });

            await this.sendText(phone, reply.text);
            repliesSent++;
          } catch (error) {
            console.error('[WhatsApp:Meta] Error processing message:', error);
            await this.sendText(
              phone,
              'Произошла ошибка при обработке запроса. Попробуйте чуть позже.'
            );
            repliesSent++;
          }
        }
      }
    }

    return { handled: repliesSent > 0, repliesSent };
  }

  private async downloadMedia(
    mediaId: string,
    fallbackMime: string
  ): Promise<{ data: Uint8Array; mediaType: string; fileName?: string }> {
    const version = this.config.meta.apiVersion;
    const authHeader = {
      Authorization: `Bearer ${this.config.meta.accessToken}`,
    };

    const metaRes = await fetch(
      `https://graph.facebook.com/${version}/${mediaId}`,
      { headers: authHeader }
    );
    if (!metaRes.ok) {
      throw new Error(`Meta media lookup failed: ${metaRes.status}`);
    }
    const metaJson = (await metaRes.json()) as {
      url: string;
      mime_type?: string;
    };

    const fileRes = await fetch(metaJson.url, { headers: authHeader });
    if (!fileRes.ok) {
      throw new Error(`Meta media download failed: ${fileRes.status}`);
    }
    const arrayBuffer = await fileRes.arrayBuffer();

    return {
      data: new Uint8Array(arrayBuffer),
      mediaType: metaJson.mime_type ?? fallbackMime,
      fileName: `${mediaId}.ogg`,
    };
  }

  async sendText(toPhone: string, text: string): Promise<void> {
    const { accessToken, phoneNumberId, apiVersion } = this.config.meta;
    if (!accessToken || !phoneNumberId) {
      throw new Error(
        'Meta WhatsApp credentials missing (WHATSAPP_META_ACCESS_TOKEN / WHATSAPP_META_PHONE_NUMBER_ID).'
      );
    }

    const endpoint = `https://graph.facebook.com/${apiVersion}/${phoneNumberId}/messages`;
    const chunks = splitMessage(text, 4000);

    for (const chunk of chunks) {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: normalizePhone(toPhone),
          type: 'text',
          text: { body: chunk },
        }),
      });

      if (!response.ok) {
        const errBody = await response.text();
        throw new Error(`Meta WhatsApp send failed (${response.status}): ${errBody}`);
      }
    }
  }
}
