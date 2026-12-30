import { tool, type ToolSet } from 'ai';
import { z } from 'zod';
import type { JarvisConnector } from '../core/types.js';
import type { MemoryStore } from '../storage/memory.store.js';

export class MemoryConnector implements JarvisConnector {
  public readonly id = 'memory';
  public readonly name = 'Long-Term Memory';
  public readonly description =
    'Сохраняет, ищет и удаляет долговременные факты и предпочтения пользователя.';

  constructor(private readonly store: MemoryStore) {}

  isReady(): boolean {
    return true;
  }

  statusMessage(): string {
    const count = this.store.listFacts().length;
    return `Активен (сохранено фактов: ${count})`;
  }

  getTools(): ToolSet {
    return {
      memory_save: tool({
        description:
          'Save or update a long-term fact, preference, contact, or instruction about the user.',
        inputSchema: z.object({
          key: z
            .string()
            .min(1)
            .describe('Short unique identifier, e.g. "work_email" or "preferred_meeting_duration"'),
          value: z.string().min(1).describe('Fact value to remember'),
          category: z
            .string()
            .default('general')
            .describe('Category like "profile", "contacts", "preferences", "projects"'),
        }),
        execute: async ({ key, value, category }) => {
          const saved = this.store.upsertFact(key, value, category);
          return { saved };
        },
      }),

      memory_search: tool({
        description: 'Search saved long-term memories by keyword or list all memories.',
        inputSchema: z.object({
          query: z
            .string()
            .optional()
            .describe('Optional search query. Leave empty to list all memories.'),
        }),
        execute: async ({ query }) => {
          const items = query?.trim()
            ? this.store.searchFacts(query)
            : this.store.listFacts();
          return { count: items.length, items };
        },
      }),

      memory_delete: tool({
        description: 'Delete a saved long-term memory by its exact key.',
        inputSchema: z.object({
          key: z.string().min(1).describe('Exact memory key to remove'),
        }),
        execute: async ({ key }) => {
          const deleted = this.store.deleteFact(key);
          return { deleted, key };
        },
      }),
    };
  }
}
