import { neon } from '@neondatabase/serverless';
import type { SessionPayload } from './auth.ts';

export interface NeonStaffSessionRegistryOptions {
  connectionString: string;
  rpcRunner?: (operation: string, args: readonly unknown[]) => Promise<unknown>;
}

type RegistrySession = Pick<SessionPayload, 'tenantId' | 'sub' | 'jti'>;

export class NeonStaffSessionRegistry {
  private readonly rpcRunner: (operation: string, args: readonly unknown[]) => Promise<unknown>;

  constructor(options: NeonStaffSessionRegistryOptions) {
    const connectionString = options.connectionString.trim();
    if (!connectionString) throw new Error('Neon staff session registry requires NEON_DATABASE_URL.');

    let parsed: URL;
    try {
      parsed = new URL(connectionString);
    } catch {
      throw new Error('Neon staff session registry received an invalid connection URL.');
    }

    if (!['postgres:', 'postgresql:'].includes(parsed.protocol) || !parsed.hostname.toLowerCase().endsWith('.neon.tech')) {
      throw new Error('Neon staff session registry requires a PostgreSQL connection URL hosted by Neon.');
    }
    if (decodeURIComponent(parsed.username) !== 'akt_mm_session_runtime') {
      throw new Error('Neon staff session registry must use the least-privileged akt_mm_session_runtime role.');
    }

    if (options.rpcRunner) {
      this.rpcRunner = options.rpcRunner;
      return;
    }

    const sql = neon(connectionString);
    this.rpcRunner = async (operation, args) => {
      let rows: Array<{ result?: unknown }>;
      switch (operation) {
        case 'acquire': {
          const [tenantId, userId, sessionJti, issuedAt, expiresAt] = args as [string, string, string, string, string];
          rows = await sql`select public.akt_mm_acquire_staff_session_result(
            ${tenantId}::text, ${userId}::text, ${sessionJti}::text,
            ${issuedAt}::timestamptz, ${expiresAt}::timestamptz
          ) as result`;
          break;
        }
        case 'getActiveSessionJti': {
          const [tenantId, userId] = args as [string, string];
          rows = await sql`select public.akt_mm_get_active_staff_session_jti(${tenantId}::text, ${userId}::text) as result`;
          break;
        }
        case 'takeover': {
          const [tenantId, userId, expectedSessionJti, sessionJti, issuedAt, expiresAt] = args as [string, string, string, string, string, string];
          rows = await sql`select public.akt_mm_takeover_staff_session(
            ${tenantId}::text, ${userId}::text, ${expectedSessionJti}::text, ${sessionJti}::text,
            ${issuedAt}::timestamptz, ${expiresAt}::timestamptz
          ) as result`;
          break;
        }
        case 'validate': {
          const [tenantId, userId, sessionJti] = args as [string, string, string];
          rows = await sql`select public.akt_mm_validate_staff_session(
            ${tenantId}::text, ${userId}::text, ${sessionJti}::text
          ) as result`;
          break;
        }
        case 'revoke': {
          const [tenantId, userId, sessionJti] = args as [string, string, string];
          rows = await sql`select public.akt_mm_revoke_staff_session(
            ${tenantId}::text, ${userId}::text, ${sessionJti}::text
          ) as result`;
          break;
        }
        case 'revokeUser': {
          const [tenantId, userId] = args as [string, string];
          rows = await sql`select public.akt_mm_revoke_staff_sessions_for_user(
            ${tenantId}::text, ${userId}::text
          ) as result`;
          break;
        }
        default:
          throw new Error('Unsupported Neon staff session registry operation.');
      }
      return rows[0]?.result;
    };
  }

  async acquire(identity: {
    tenantId: string;
    userId: string;
    sessionJti: string;
    issuedAt: number;
    expiresAt: number;
  }): Promise<'acquired' | 'already_active' | 'recently_revoked' | 'invalid'> {
    if (!identity.tenantId.trim() || !identity.userId.trim() || identity.sessionJti.trim().length < 16) return 'invalid';
    if (!Number.isFinite(identity.issuedAt) || !Number.isFinite(identity.expiresAt) || identity.expiresAt <= identity.issuedAt) return 'invalid';
    const result = await this.rpcRunner('acquire', [
      identity.tenantId,
      identity.userId,
      identity.sessionJti,
      new Date(identity.issuedAt).toISOString(),
      new Date(identity.expiresAt).toISOString(),
    ]);
    if (result === 'acquired' || result === 'already_active' || result === 'recently_revoked') return result;
    throw new Error('Neon staff session acquisition returned an unknown result.');
  }

  async getActiveSessionJti(tenantId: string, userId: string): Promise<string | null> {
    if (!tenantId.trim() || !userId.trim()) return null;
    const result = await this.rpcRunner('getActiveSessionJti', [tenantId, userId]);
    return typeof result === 'string' && result.length >= 16 ? result : null;
  }

  async takeover(identity: { tenantId: string; userId: string; sessionJti: string; issuedAt: number; expiresAt: number }, expectedSessionJti: string): Promise<boolean> {
    if (!identity.tenantId.trim() || !identity.userId.trim() || identity.sessionJti.trim().length < 16 || expectedSessionJti.trim().length < 16 ||
        !Number.isFinite(identity.issuedAt) || !Number.isFinite(identity.expiresAt) || identity.expiresAt <= identity.issuedAt) return false;
    return (await this.rpcRunner('takeover', [identity.tenantId, identity.userId, expectedSessionJti, identity.sessionJti,
      new Date(identity.issuedAt).toISOString(), new Date(identity.expiresAt).toISOString()])) === true;
  }

  async validate(session: RegistrySession): Promise<boolean> {
    if (!session.tenantId?.trim() || !session.sub.trim() || !session.jti.trim()) return false;
    const result = await this.rpcRunner('validate', [session.tenantId, session.sub, session.jti]);
    return result === true;
  }

  async revoke(session: RegistrySession): Promise<boolean> {
    if (!session.tenantId?.trim() || !session.sub.trim() || !session.jti.trim()) return false;
    const result = await this.rpcRunner('revoke', [session.tenantId, session.sub, session.jti]);
    return result === true;
  }

  async revokeUser(tenantId: string, userId: string): Promise<boolean> {
    if (!tenantId.trim() || !userId.trim()) return false;
    const result = await this.rpcRunner('revokeUser', [tenantId, userId]);
    return result === true;
  }
}
