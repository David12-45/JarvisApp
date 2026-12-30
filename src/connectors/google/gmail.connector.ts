import { gmail, type gmail_v1 } from '@googleapis/gmail';
import { tool, type ToolSet } from 'ai';
import { z } from 'zod';
import type { JarvisConnector } from '../../core/types.js';
import type { GoogleAuthManager } from './auth.js';

function decodeBase64Url(input: string): string {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(normalized, 'base64').toString('utf8');
}

function encodeBase64Url(input: string): string {
  return Buffer.from(input, 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function encodeMimeHeader(value: string): string {
  if (/^[\x20-\x7E]*$/.test(value)) return value;
  return `=?UTF-8?B?${Buffer.from(value, 'utf8').toString('base64')}?=`;
}

function extractHeader(
  headers: gmail_v1.Schema$MessagePartHeader[] | undefined,
  name: string
): string {
  const lower = name.toLowerCase();
  return (
    headers?.find((h) => h.name?.toLowerCase() === lower)?.value ?? ''
  );
}

function extractBodyText(payload?: gmail_v1.Schema$MessagePart): string {
  if (!payload) return '';

  if (payload.mimeType === 'text/plain' && payload.body?.data) {
    return decodeBase64Url(payload.body.data);
  }

  if (payload.parts?.length) {
    for (const part of payload.parts) {
      if (part.mimeType === 'text/plain' && part.body?.data) {
        return decodeBase64Url(part.body.data);
      }
    }
    for (const part of payload.parts) {
      const nested = extractBodyText(part);
      if (nested) return nested;
    }
  }

  if (payload.mimeType === 'text/html' && payload.body?.data) {
    const html = decodeBase64Url(payload.body.data);
    return html
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  return '';
}

function buildRawMimeMessage(params: {
  to: string;
  subject: string;
  body: string;
  cc?: string;
}): string {
  const lines = [
    `To: ${params.to}`,
    ...(params.cc ? [`Cc: ${params.cc}`] : []),
    `Subject: ${encodeMimeHeader(params.subject)}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: 8bit',
    '',
    params.body,
  ];
  return encodeBase64Url(lines.join('\r\n'));
}

export class GmailConnector implements JarvisConnector {
  public readonly id = 'gmail';
  public readonly name = 'Gmail';
  public readonly description =
    'Поиск, чтение, создание черновиков и отправка писем в Gmail.';

  constructor(
    private readonly auth: GoogleAuthManager,
    private readonly baseUrl: string
  ) {}

  isReady(): boolean {
    return this.auth.isAuthorized();
  }

  statusMessage(): string {
    if (!this.auth.isConfigured()) {
      return 'Не заданы GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET в .env';
    }
    if (!this.auth.isAuthorized()) {
      return `Требуется авторизация: ${this.baseUrl}/auth/google`;
    }
    return 'Подключён';
  }

  private getClient(): gmail_v1.Gmail | { error: string; authUrl: string } {
    if (!this.auth.isAuthorized()) {
      return {
        error: 'Google Workspace не авторизован.',
        authUrl: `${this.baseUrl}/auth/google`,
      };
    }
    return gmail({ version: 'v1', auth: this.auth.getAuthorizedClient() });
  }

  getTools(): ToolSet {
    return {
      gmail_search_messages: tool({
        description:
          'Search emails in Gmail using standard Gmail query syntax (e.g. "is:unread", "from:alice@example.com", "newer_than:2d").',
        inputSchema: z.object({
          query: z
            .string()
            .default('in:inbox')
            .describe('Gmail search query'),
          maxResults: z
            .number()
            .int()
            .min(1)
            .max(25)
            .default(10)
            .describe('Maximum number of emails to return'),
        }),
        execute: async ({ query, maxResults }) => {
          const client = this.getClient();
          if ('error' in client) return client;

          const listRes = await client.users.messages.list({
            userId: 'me',
            q: query,
            maxResults,
          });

          const refs = listRes.data.messages ?? [];
          const items = await Promise.all(
            refs.map(async (ref) => {
              const detail = await client.users.messages.get({
                userId: 'me',
                id: ref.id!,
                format: 'metadata',
                metadataHeaders: ['From', 'To', 'Subject', 'Date'],
              });
              const headers = detail.data.payload?.headers;
              return {
                id: detail.data.id,
                threadId: detail.data.threadId,
                from: extractHeader(headers, 'From'),
                to: extractHeader(headers, 'To'),
                subject: extractHeader(headers, 'Subject'),
                date: extractHeader(headers, 'Date'),
                snippet: detail.data.snippet ?? '',
                labels: detail.data.labelIds ?? [],
              };
            })
          );

          return { count: items.length, messages: items };
        },
      }),

      gmail_read_message: tool({
        description: 'Read the full text content and headers of a Gmail message by its ID.',
        inputSchema: z.object({
          messageId: z.string().min(1).describe('Gmail message ID'),
        }),
        execute: async ({ messageId }) => {
          const client = this.getClient();
          if ('error' in client) return client;

          const res = await client.users.messages.get({
            userId: 'me',
            id: messageId,
            format: 'full',
          });

          const headers = res.data.payload?.headers;
          const body = extractBodyText(res.data.payload);

          return {
            id: res.data.id,
            threadId: res.data.threadId,
            from: extractHeader(headers, 'From'),
            to: extractHeader(headers, 'To'),
            cc: extractHeader(headers, 'Cc'),
            subject: extractHeader(headers, 'Subject'),
            date: extractHeader(headers, 'Date'),
            body: body.slice(0, 15000),
            truncated: body.length > 15000,
          };
        },
      }),

      gmail_create_draft: tool({
        description: 'Create an email draft in Gmail (safe preview before sending).',
        inputSchema: z.object({
          to: z.string().min(3).describe('Recipient email address'),
          subject: z.string().min(1).describe('Email subject'),
          body: z.string().min(1).describe('Plain text email body'),
          cc: z.string().optional().describe('Optional CC recipients'),
          threadId: z
            .string()
            .optional()
            .describe('Optional threadId to reply inside an existing thread'),
        }),
        execute: async ({ to, subject, body, cc, threadId }) => {
          const client = this.getClient();
          if ('error' in client) return client;

          const raw = buildRawMimeMessage({ to, subject, body, cc });
          const res = await client.users.drafts.create({
            userId: 'me',
            requestBody: {
              message: {
                raw,
                threadId,
              },
            },
          });

          return {
            draftId: res.data.id,
            messageId: res.data.message?.id,
            status: 'draft_created',
          };
        },
      }),

      gmail_send_message: tool({
        description:
          'Send an email directly via Gmail. Use when the user explicitly confirms sending.',
        inputSchema: z.object({
          to: z.string().min(3).describe('Recipient email address'),
          subject: z.string().min(1).describe('Email subject'),
          body: z.string().min(1).describe('Plain text email body'),
          cc: z.string().optional().describe('Optional CC recipients'),
          threadId: z
            .string()
            .optional()
            .describe('Optional threadId to reply inside an existing thread'),
        }),
        execute: async ({ to, subject, body, cc, threadId }) => {
          const client = this.getClient();
          if ('error' in client) return client;

          const raw = buildRawMimeMessage({ to, subject, body, cc });
          const res = await client.users.messages.send({
            userId: 'me',
            requestBody: {
              raw,
              threadId,
            },
          });

          return {
            messageId: res.data.id,
            threadId: res.data.threadId,
            status: 'sent',
          };
        },
      }),
    };
  }
}
