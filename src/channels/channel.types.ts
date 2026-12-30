import type { AppConfig } from '../config/env.js';

export interface IncomingChannelMessage {
  channel: 'telegram' | 'whatsapp' | 'api';
  sessionId: string;
  userId: string;
  userName?: string;
  text?: string;
  audio?: {
    data: Uint8Array;
    mediaType: string;
    fileName?: string;
  };
}

export interface AgentReply {
  text: string;
  toolCalls: Array<{
    toolName: string;
    status: 'ok' | 'error';
  }>;
  model: string;
}

export type MessageHandler = (
  message: IncomingChannelMessage
) => Promise<AgentReply>;

export function normalizePhone(phone: string): string {
  return phone.replace(/[^\d]/g, '');
}

export function splitMessage(text: string, maxLength: number): string[] {
  if (text.length <= maxLength) return [text];

  const chunks: string[] = [];
  let remaining = text;

  while (remaining.length > maxLength) {
    let splitIdx = remaining.lastIndexOf('\n', maxLength);
    if (splitIdx < maxLength * 0.4) {
      splitIdx = remaining.lastIndexOf(' ', maxLength);
    }
    if (splitIdx <= 0) {
      splitIdx = maxLength;
    }
    chunks.push(remaining.slice(0, splitIdx).trim());
    remaining = remaining.slice(splitIdx).trim();
  }

  if (remaining.length > 0) {
    chunks.push(remaining);
  }
  return chunks;
}

export interface WhatsAppAdapter {
  readonly provider: 'meta' | 'evolution' | 'waha';
  verifyWebhook?(query: Record<string, string | undefined>): {
    ok: boolean;
    body: string;
    status: number;
  };
  handleWebhook(payload: unknown): Promise<{ handled: boolean; repliesSent: number }>;
  sendText(toPhone: string, text: string): Promise<void>;
}

export function isPhoneAllowed(
  config: AppConfig['whatsapp'],
  rawPhone: string
): boolean {
  if (config.allowedPhones.size === 0) return true;
  const normalized = normalizePhone(rawPhone);
  return config.allowedPhones.has(normalized);
}
