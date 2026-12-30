import { drive, type drive_v3 } from '@googleapis/drive';
import { Readable } from 'node:stream';
import { tool, type ToolSet } from 'ai';
import { z } from 'zod';
import type { JarvisConnector } from '../../core/types.js';
import type { GoogleAuthManager } from './auth.js';

const GOOGLE_EXPORT_MAP: Record<string, string> = {
  'application/vnd.google-apps.document': 'text/plain',
  'application/vnd.google-apps.spreadsheet': 'text/csv',
  'application/vnd.google-apps.presentation': 'text/plain',
};

function escapeDriveQueryLiteral(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

export class GoogleDriveConnector implements JarvisConnector {
  public readonly id = 'google_drive';
  public readonly name = 'Google Drive';
  public readonly description =
    'Поиск, чтение и создание текстовых файлов и папок на Google Диске.';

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

  private getClient(): drive_v3.Drive | { error: string; authUrl: string } {
    if (!this.auth.isAuthorized()) {
      return {
        error: 'Google Workspace не авторизован.',
        authUrl: `${this.baseUrl}/auth/google`,
      };
    }
    return drive({ version: 'v3', auth: this.auth.getAuthorizedClient() });
  }

  getTools(): ToolSet {
    return {
      drive_search_files: tool({
        description:
          'Search files and folders in Google Drive by name, full-text keyword, or list recent files.',
        inputSchema: z.object({
          nameContains: z
            .string()
            .optional()
            .describe('Filter files whose name contains this text'),
          fullTextContains: z
            .string()
            .optional()
            .describe('Filter files whose content contains this text'),
          pageSize: z
            .number()
            .int()
            .min(1)
            .max(30)
            .default(10)
            .describe('Number of files to return'),
        }),
        execute: async ({ nameContains, fullTextContains, pageSize }) => {
          const client = this.getClient();
          if ('error' in client) return client;

          const filters = ['trashed = false'];
          if (nameContains?.trim()) {
            filters.push(
              `name contains '${escapeDriveQueryLiteral(nameContains.trim())}'`
            );
          }
          if (fullTextContains?.trim()) {
            filters.push(
              `fullText contains '${escapeDriveQueryLiteral(fullTextContains.trim())}'`
            );
          }

          const res = await client.files.list({
            q: filters.join(' and '),
            pageSize,
            orderBy: 'modifiedTime desc',
            fields:
              'files(id, name, mimeType, modifiedTime, size, webViewLink)',
          });

          const files = res.data.files ?? [];
          return { count: files.length, files };
        },
      }),

      drive_read_file: tool({
        description:
          'Read text content of a Google Doc, Google Sheet (as CSV), or plain text/JSON/Markdown file from Google Drive.',
        inputSchema: z.object({
          fileId: z.string().min(1).describe('Google Drive file ID'),
        }),
        execute: async ({ fileId }) => {
          const client = this.getClient();
          if ('error' in client) return client;

          const meta = await client.files.get({
            fileId,
            fields: 'id, name, mimeType, modifiedTime, webViewLink',
          });

          const mimeType = meta.data.mimeType ?? '';
          const exportMime = GOOGLE_EXPORT_MAP[mimeType];

          let textContent = '';
          if (exportMime) {
            const exported = await client.files.export(
              { fileId, mimeType: exportMime },
              { responseType: 'text' }
            );
            textContent = String(exported.data ?? '');
          } else if (
            mimeType.startsWith('text/') ||
            mimeType === 'application/json'
          ) {
            const downloaded = await client.files.get(
              { fileId, alt: 'media' },
              { responseType: 'text' }
            );
            textContent = String(downloaded.data ?? '');
          } else {
            return {
              id: meta.data.id,
              name: meta.data.name,
              mimeType,
              webViewLink: meta.data.webViewLink,
              error: `Бинарный файл (${mimeType}) нельзя прочитать напрямую как текст. Откройте его по ссылке webViewLink.`,
            };
          }

          return {
            id: meta.data.id,
            name: meta.data.name,
            mimeType,
            webViewLink: meta.data.webViewLink,
            content: textContent.slice(0, 25000),
            truncated: textContent.length > 25000,
          };
        },
      }),

      drive_create_text_file: tool({
        description:
          'Create a new text, Markdown, or Google Doc file on Google Drive.',
        inputSchema: z.object({
          name: z.string().min(1).describe('File name, e.g. "Meeting Notes.md"'),
          content: z.string().describe('Text content of the file'),
          asGoogleDoc: z
            .boolean()
            .default(false)
            .describe('If true, converts uploaded text into a Google Doc'),
          parentFolderId: z
            .string()
            .optional()
            .describe('Optional parent folder ID'),
        }),
        execute: async ({ name, content, asGoogleDoc, parentFolderId }) => {
          const client = this.getClient();
          if ('error' in client) return client;

          const res = await client.files.create({
            requestBody: {
              name,
              mimeType: asGoogleDoc
                ? 'application/vnd.google-apps.document'
                : 'text/plain',
              parents: parentFolderId ? [parentFolderId] : undefined,
            },
            media: {
              mimeType: 'text/plain',
              body: Readable.from([content]),
            },
            fields: 'id, name, mimeType, webViewLink',
          });

          return {
            created: true,
            file: res.data,
          };
        },
      }),

      drive_create_folder: tool({
        description: 'Create a new folder in Google Drive.',
        inputSchema: z.object({
          name: z.string().min(1).describe('Folder name'),
          parentFolderId: z
            .string()
            .optional()
            .describe('Optional parent folder ID'),
        }),
        execute: async ({ name, parentFolderId }) => {
          const client = this.getClient();
          if ('error' in client) return client;

          const res = await client.files.create({
            requestBody: {
              name,
              mimeType: 'application/vnd.google-apps.folder',
              parents: parentFolderId ? [parentFolderId] : undefined,
            },
            fields: 'id, name, webViewLink',
          });

          return { created: true, folder: res.data };
        },
      }),
    };
  }
}
