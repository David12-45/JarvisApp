import { tool, type ToolSet } from 'ai';
import { z } from 'zod';
import type { CustomWebhookToolConfig } from '../config/env.js';
import type { JarvisConnector } from '../core/types.js';

/**
 * Dynamic connector that turns entries from CUSTOM_WEBHOOK_TOOLS (.env)
 * into callable Jarvis tools, letting you connect any external REST API
 * (CRM, Notion, n8n, Home Assistant, internal microservices) without writing code.
 */
export class CustomWebhookConnector implements JarvisConnector {
  public readonly id = 'custom_webhooks';
  public readonly name = 'Custom REST APIs';
  public readonly description =
    'Пользовательские внешние API и вебхуки из CUSTOM_WEBHOOK_TOOLS.';

  constructor(private readonly configs: CustomWebhookToolConfig[]) {}

  isReady(): boolean {
    return this.configs.length > 0;
  }

  statusMessage(): string {
    if (this.configs.length === 0) {
      return 'Не настроено (можно добавить JSON в CUSTOM_WEBHOOK_TOOLS)';
    }
    return `Активно кастомных API-инструментов: ${this.configs.length}`;
  }

  getTools(): ToolSet {
    const tools: ToolSet = {};

    for (const cfg of this.configs) {
      const toolName = `api_${cfg.name}`;
      tools[toolName] = tool({
        description: `${cfg.description} (${cfg.method} ${cfg.url})`,
        inputSchema: z.object({
          query: z
            .record(z.string(), z.string())
            .optional()
            .describe('Optional URL query string parameters'),
          body: z
            .record(z.string(), z.unknown())
            .optional()
            .describe('Optional JSON request body (for POST/PUT/PATCH)'),
        }),
        execute: async ({ query, body }) => {
          const url = new URL(cfg.url);
          if (query) {
            for (const [k, v] of Object.entries(query)) {
              url.searchParams.set(k, v);
            }
          }

          const headers: Record<string, string> = {
            Accept: 'application/json',
            ...cfg.headers,
          };

          const init: RequestInit = {
            method: cfg.method,
            headers,
          };

          if (body && cfg.method !== 'GET' && cfg.method !== 'DELETE') {
            headers['Content-Type'] = 'application/json';
            init.body = JSON.stringify(body);
          }

          const response = await fetch(url.toString(), init);
          const contentType = response.headers.get('content-type') ?? '';
          const raw = await response.text();
          let data: unknown = raw;
          if (contentType.includes('application/json')) {
            try {
              data = JSON.parse(raw);
            } catch {
              data = raw;
            }
          }

          return {
            ok: response.ok,
            status: response.status,
            data,
          };
        },
      });
    }

    return tools;
  }
}
