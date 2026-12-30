import type { JarvisDatabase } from './database.js';

export interface StoredChatMessage {
  id: number;
  sessionId: string;
  channel: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
}

export interface MemoryFact {
  key: string;
  value: string;
  category: string;
  updatedAt: string;
}

export class MemoryStore {
  constructor(private readonly database: JarvisDatabase) {}

  appendMessage(
    sessionId: string,
    channel: string,
    role: 'user' | 'assistant',
    content: string
  ): void {
    const stmt = this.database.db.prepare(`
      INSERT INTO chat_messages (session_id, channel, role, content, created_at)
      VALUES (?, ?, ?, ?, ?)
    `);
    stmt.run(sessionId, channel, role, content, new Date().toISOString());
  }

  getRecentMessages(sessionId: string, limit = 20): StoredChatMessage[] {
    const stmt = this.database.db.prepare(`
      SELECT id, session_id, channel, role, content, created_at
      FROM chat_messages
      WHERE session_id = ?
      ORDER BY id DESC
      LIMIT ?
    `);
    const rows = stmt.all(sessionId, limit) as Array<{
      id: number;
      session_id: string;
      channel: string;
      role: 'user' | 'assistant';
      content: string;
      created_at: string;
    }>;

    return rows.reverse().map((row) => ({
      id: row.id,
      sessionId: row.session_id,
      channel: row.channel,
      role: row.role,
      content: row.content,
      createdAt: row.created_at,
    }));
  }

  clearSession(sessionId: string): void {
    const stmt = this.database.db.prepare(
      'DELETE FROM chat_messages WHERE session_id = ?'
    );
    stmt.run(sessionId);
  }

  upsertFact(key: string, value: string, category = 'general'): MemoryFact {
    const updatedAt = new Date().toISOString();
    const stmt = this.database.db.prepare(`
      INSERT INTO memories (key, value, category, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET
        value = excluded.value,
        category = excluded.category,
        updated_at = excluded.updated_at
    `);
    stmt.run(key.trim(), value.trim(), category.trim() || 'general', updatedAt);
    return {
      key: key.trim(),
      value: value.trim(),
      category: category.trim() || 'general',
      updatedAt,
    };
  }

  listFacts(category?: string): MemoryFact[] {
    const rows = category
      ? (this.database.db
          .prepare(
            'SELECT key, value, category, updated_at FROM memories WHERE category = ? ORDER BY updated_at DESC'
          )
          .all(category) as Array<{
          key: string;
          value: string;
          category: string;
          updated_at: string;
        }>)
      : (this.database.db
          .prepare(
            'SELECT key, value, category, updated_at FROM memories ORDER BY updated_at DESC'
          )
          .all() as Array<{
          key: string;
          value: string;
          category: string;
          updated_at: string;
        }>);

    return rows.map((row) => ({
      key: row.key,
      value: row.value,
      category: row.category,
      updatedAt: row.updated_at,
    }));
  }

  searchFacts(query: string): MemoryFact[] {
    const pattern = `%${query.trim()}%`;
    const rows = this.database.db
      .prepare(
        'SELECT key, value, category, updated_at FROM memories WHERE key LIKE ? OR value LIKE ? OR category LIKE ? ORDER BY updated_at DESC'
      )
      .all(pattern, pattern, pattern) as Array<{
      key: string;
      value: string;
      category: string;
      updated_at: string;
    }>;

    return rows.map((row) => ({
      key: row.key,
      value: row.value,
      category: row.category,
      updatedAt: row.updated_at,
    }));
  }

  deleteFact(key: string): boolean {
    const res = this.database.db
      .prepare('DELETE FROM memories WHERE key = ?')
      .run(key.trim());
    return Number(res.changes) > 0;
  }

  logToolCall(
    sessionId: string,
    channel: string,
    toolName: string,
    args: unknown,
    status: 'ok' | 'error'
  ): void {
    const stmt = this.database.db.prepare(`
      INSERT INTO audit_logs (session_id, channel, tool_name, args_json, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    stmt.run(
      sessionId,
      channel,
      toolName,
      JSON.stringify(args ?? {}),
      status,
      new Date().toISOString()
    );
  }
}
