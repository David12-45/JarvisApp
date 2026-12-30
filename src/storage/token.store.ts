import crypto from 'node:crypto';
import type { JarvisDatabase } from './database.js';

export interface StoredTokenSet {
  access_token?: string | null;
  refresh_token?: string | null;
  scope?: string;
  token_type?: string | null;
  expiry_date?: number | null;
}

const ALGORITHM = 'aes-256-gcm';

export class TokenStore {
  private readonly key: Buffer | null;

  constructor(
    private readonly database: JarvisDatabase,
    encryptionKeyHex?: string
  ) {
    if (encryptionKeyHex && encryptionKeyHex.trim().length > 0) {
      const normalized = encryptionKeyHex.trim();
      this.key =
        /^[0-9a-fA-F]{64}$/.test(normalized)
          ? Buffer.from(normalized, 'hex')
          : crypto.createHash('sha256').update(normalized).digest();
    } else {
      this.key = null;
    }
  }

  save(provider: string, tokens: StoredTokenSet): void {
    const serialized = JSON.stringify(tokens);
    let payload = serialized;
    let encrypted = 0;

    if (this.key) {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv(ALGORITHM, this.key, iv);
      const ciphertext = Buffer.concat([
        cipher.update(serialized, 'utf8'),
        cipher.final(),
      ]);
      const authTag = cipher.getAuthTag();
      payload = JSON.stringify({
        iv: iv.toString('base64'),
        tag: authTag.toString('base64'),
        data: ciphertext.toString('base64'),
      });
      encrypted = 1;
    }

    const stmt = this.database.db.prepare(`
      INSERT INTO oauth_tokens (provider, payload, encrypted, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(provider) DO UPDATE SET
        payload = excluded.payload,
        encrypted = excluded.encrypted,
        updated_at = excluded.updated_at
    `);
    stmt.run(provider, payload, encrypted, new Date().toISOString());
  }

  get(provider: string): StoredTokenSet | null {
    const stmt = this.database.db.prepare(
      'SELECT payload, encrypted FROM oauth_tokens WHERE provider = ?'
    );
    const row = stmt.get(provider) as
      | { payload: string; encrypted: number }
      | undefined;

    if (!row) return null;

    if (row.encrypted === 1) {
      if (!this.key) {
        throw new Error(
          `OAuth token for "${provider}" is encrypted, but TOKEN_ENCRYPTION_KEY is not configured.`
        );
      }
      const parsed = JSON.parse(row.payload) as {
        iv: string;
        tag: string;
        data: string;
      };
      const decipher = crypto.createDecipheriv(
        ALGORITHM,
        this.key,
        Buffer.from(parsed.iv, 'base64')
      );
      decipher.setAuthTag(Buffer.from(parsed.tag, 'base64'));
      const decrypted = Buffer.concat([
        decipher.update(Buffer.from(parsed.data, 'base64')),
        decipher.final(),
      ]);
      return JSON.parse(decrypted.toString('utf8')) as StoredTokenSet;
    }

    return JSON.parse(row.payload) as StoredTokenSet;
  }

  delete(provider: string): void {
    const stmt = this.database.db.prepare(
      'DELETE FROM oauth_tokens WHERE provider = ?'
    );
    stmt.run(provider);
  }

  has(provider: string): boolean {
    const stmt = this.database.db.prepare(
      'SELECT 1 FROM oauth_tokens WHERE provider = ?'
    );
    return Boolean(stmt.get(provider));
  }
}
