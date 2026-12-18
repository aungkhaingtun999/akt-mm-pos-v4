import type { SessionPayload } from './auth.ts';

export interface StaffSessionIdentity {
  tenantId: string;
  userId: string;
  sessionJti: string;
  issuedAt: number;
  expiresAt: number;
}

export interface StaffSessionRegistryOptions {
  url: string;
  apiKey: string;
  fetcher?: typeof fetch;
  timeoutMs?: number;
}

export class StaffSessionRegistry {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly fetcher: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: StaffSessionRegistryOptions) {
    const parsedUrl = new URL(options.url);
    if (parsedUrl.protocol !== 'https:' && parsedUrl.hostname !== 'localhost' && parsedUrl.hostname !== '127.0.0.1') {
      throw new Error('Session registry URL must use HTTPS outside localhost.');
    }
    this.baseUrl = parsedUrl.toString().replace(/\\/+$/, '');
    this.apiKey = options.apiKey.trim();
    if (!this.apiKey) throw new Error('Session registry requires a server-only Supabase key.');
    this.fetcher = options.fetcher || globalThis.fetch.bind(globalThis);
    this.timeoutMs = options.timeoutMs ?? 5000;
  }

  async acquire(identity: StaffSessionIdentity): Promise<boolean> {
    const result = await this.rpc('akt_mm_acquire_staff_session', {
      p_tenant_id: identity.tenantId,
      p_user_id: identity.userId,
      p_session_jti: identity.sessionJti,
      p_issued_at: new Date(identity.issuedAt).toISOString(),
      p_expires_at: new Date(identity.expiresAt).toISOString(),
    });
    return result === true;
  }

  async validate(session: Pick<SessionPayload, 'tenantId' | 'sub' | 'jti'>): Promise<boolean> {
    if (!session.tenantId || !session.sub || !session.jti) return false;
    const result = await this.rpc('akt_mm_validate_staff_session', {
      p_tenant_id: session.tenantId,
      p_user_id: session.sub,
      p_session_jti: session.jti,
    });
    return result === true;
  }

  async rotate(
    previous: Pick<SessionPayload, 'tenantId' | 'sub' | 'jti'>,
    next: StaffSessionIdentity,
  ): Promise<boolean> {
    if (!previous.tenantId || !previous.sub || !previous.jti ||
        previous.tenantId !== next.tenantId || previous.sub !== next.userId) return false;
    const result = await this.rpc('akt_mm_rotate_staff_session', {
      p_tenant_id: next.tenantId,
      p_user_id: next.userId,
      p_old_session_jti: previous.jti,
      p_new_session_jti: next.sessionJti,
      p_issued_at: new Date(next.issuedAt).toISOString(),
      p_expires_at: new Date(next.expiresAt).toISOString(),
    });
    return result === true;
  }

  async revoke(session: Pick<SessionPayload, 'tenantId' | 'sub' | 'jti'>): Promise<boolean> {
    if (!session.tenantId || !session.sub || !session.jti) return false;
    const result = await this.rpc('akt_mm_revoke_staff_session', {
      p_tenant_id: session.tenantId,
      p_user_id: session.sub,
      p_session_jti: session.jti,
    });
    return result === true;
  }

  private async rpc(name: string, args: Record<string, unknown>): Promise<unknown> {
    let response: Response;
    try {
      response = await this.fetcher(`${this.baseUrl}/rest/v1/rpc/${name}`, {
        method: 'POST',
        headers: {
          apikey: this.apiKey,
          ...(this.apiKey.startsWith('sb_secret_') ? {} : { Authorization: `Bearer ${this.apiKey}` }),
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(args),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'network error';
      throw new Error(`Session registry ${name} request failed: ${reason}`);
    }
    const responseText = await response.text();
    if (!response.ok) {
      throw new Error(`Session registry ${name} failed with HTTP ${response.status}: ${responseText.slice(0, 300)}`);
    }
    if (!responseText) return null;
    try {
      return JSON.parse(responseText) as unknown;
    } catch {
      throw new Error(`Session registry ${name} returned invalid JSON.`);
    }
  }
}
