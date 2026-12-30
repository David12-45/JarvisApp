import { OAuth2Client } from 'google-auth-library';
import type { AppConfig } from '../../config/env.js';
import type { StoredTokenSet, TokenStore } from '../../storage/token.store.js';

export const GOOGLE_TOKEN_PROVIDER = 'google_workspace';

export const GOOGLE_WORKSPACE_SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.compose',
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/drive.readonly',
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/calendar',
];

export class GoogleAuthManager {
  constructor(
    private readonly config: AppConfig['google'],
    private readonly tokenStore: TokenStore
  ) {}

  isConfigured(): boolean {
    return Boolean(this.config.clientId && this.config.clientSecret);
  }

  isAuthorized(): boolean {
    if (!this.isConfigured()) return false;
    const tokens = this.tokenStore.get(GOOGLE_TOKEN_PROVIDER);
    return Boolean(tokens?.access_token || tokens?.refresh_token);
  }

  createBaseClient(): OAuth2Client {
    if (!this.isConfigured()) {
      throw new Error(
        'Google OAuth is not configured. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .env.'
      );
    }
    return new OAuth2Client(
      this.config.clientId,
      this.config.clientSecret,
      this.config.redirectUri
    );
  }

  generateAuthUrl(state?: string): string {
    const client = this.createBaseClient();
    return client.generateAuthUrl({
      access_type: 'offline',
      prompt: 'consent',
      scope: GOOGLE_WORKSPACE_SCOPES,
      state,
    });
  }

  async handleCallback(code: string): Promise<StoredTokenSet> {
    const client = this.createBaseClient();
    const { tokens } = await client.getToken(code);
    const existing = this.tokenStore.get(GOOGLE_TOKEN_PROVIDER);
    const merged: StoredTokenSet = {
      ...existing,
      ...tokens,
      refresh_token: tokens.refresh_token ?? existing?.refresh_token ?? null,
    };
    this.tokenStore.save(GOOGLE_TOKEN_PROVIDER, merged);
    return merged;
  }

  getAuthorizedClient(): OAuth2Client {
    const tokens = this.tokenStore.get(GOOGLE_TOKEN_PROVIDER);
    if (!tokens || (!tokens.access_token && !tokens.refresh_token)) {
      throw new Error(
        'Google Workspace is not connected yet. Open GET /auth/google to authorize Gmail, Drive, and Calendar.'
      );
    }

    const client = this.createBaseClient();
    client.setCredentials(tokens);

    client.on('tokens', (refreshed) => {
      const current = this.tokenStore.get(GOOGLE_TOKEN_PROVIDER) ?? {};
      this.tokenStore.save(GOOGLE_TOKEN_PROVIDER, {
        ...current,
        ...refreshed,
        refresh_token: refreshed.refresh_token ?? current.refresh_token ?? null,
      });
    });

    return client;
  }

  disconnect(): void {
    this.tokenStore.delete(GOOGLE_TOKEN_PROVIDER);
  }
}
