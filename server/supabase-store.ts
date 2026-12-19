import type { PosDatabase } from '../src/types/pos.ts';
import { isStaffSignInCheckDigitValid } from './staff-signin-id.ts';

export interface SupabaseStateStoreOptions {
  url: string;
  apiKey: string;
  fetcher?: typeof fetch;
  timeoutMs?: number;
}

export interface LoadedSupabaseState {
  state: PosDatabase | null;
  revision: number;
  appName: string;
}

type RpcName = 'akt_mm_load_state' | 'akt_mm_save_state';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isPosDatabaseState(value: unknown): value is PosDatabase {
  if (!isRecord(value) || !Array.isArray(value.staff)) return false;
  const collections = [
    'tenants', 'products', 'orders', 'tables', 'shifts', 'staff', 'customers',
    'creditTransactions', 'itemLedger', 'inventoryApprovalRequests', 'expenses',
    'heldTickets', 'adminAuditLogs', 'rentalInvoices',
  ];
  const identityMappings = value.staffSignInIdentities;
  let identityMappingsValid = identityMappings === undefined;
  if (Array.isArray(identityMappings)) {
    const seenSignInIds = new Set<string>();
    const seenStaffKeys = new Set<string>();
    identityMappingsValid = identityMappings.every((item) => {
      if (!isRecord(item)
        || typeof item.signInId !== 'string'
        || !/^[A-Z]{4}[0-9]{6}$/u.test(item.signInId)
        || !isStaffSignInCheckDigitValid(item.signInId)
        || typeof item.tenantId !== 'string' || !item.tenantId.trim()
        || typeof item.staffId !== 'string' || !item.staffId.trim()
        || (item.status !== 'active' && item.status !== 'revoked')
        || item.formatVersion !== 1
        || typeof item.assignedAt !== 'string'
        || !Number.isFinite(Date.parse(item.assignedAt))
        || (item.status === 'active' && item.revokedAt !== undefined)
        || (item.status === 'revoked' && (typeof item.revokedAt !== 'string' || !Number.isFinite(Date.parse(item.revokedAt))))) {
        return false;
      }
      const staffKey = JSON.stringify([item.tenantId, item.staffId]);
      if (seenSignInIds.has(item.signInId) || seenStaffKeys.has(staffKey)) return false;
      const matchingStaff = (value.staff as unknown[]).filter((staff) =>
        isRecord(staff) && staff.id === item.staffId && staff.tenantId === item.tenantId
      );
      if (matchingStaff.length !== 1) return false;
      seenSignInIds.add(item.signInId);
      seenStaffKeys.add(staffKey);
      return true;
    });
  }
  return collections.every((key) => Array.isArray(value[key]))
    && identityMappingsValid
    && isRecord(value.platformConfig);
}

export class SupabaseStateStore {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly fetcher: typeof fetch;
  private readonly timeoutMs: number;
  private revision = 0;
  private writeQueue: Promise<void> = Promise.resolve();
  private pending: Promise<number> | null = null;
  private failure: Error | null = null;

  constructor(options: SupabaseStateStoreOptions) {
    const parsedUrl = new URL(options.url);
    if (parsedUrl.protocol !== 'https:' && parsedUrl.hostname !== 'localhost' && parsedUrl.hostname !== '127.0.0.1') {
      throw new Error('Supabase URL must use HTTPS outside localhost.');
    }
    const apiKey = options.apiKey.trim();
    if (!apiKey) throw new Error('Supabase server-side Secret / service_role key is required.');
    if (!apiKey.startsWith('sb_secret_')) {
      const jwtParts = apiKey.split('.');
      let role = '';
      if (jwtParts.length === 3) {
        try {
          const claims = JSON.parse(Buffer.from(jwtParts[1], 'base64url').toString('utf8')) as unknown;
          if (typeof claims === 'object' && claims !== null && 'role' in claims && typeof claims.role === 'string') {
            role = claims.role;
          }
        } catch {
          role = '';
        }
      }
      if (role !== 'service_role') {
        throw new Error('SUPABASE_KEY is not a server Secret key or legacy service_role JWT. Do not use the publishable/anon key for server database writes.');
      }
    }
    this.baseUrl = parsedUrl.toString().replace(/\/+$/, '');
    this.apiKey = apiKey;
    this.fetcher = options.fetcher || globalThis.fetch.bind(globalThis);
    this.timeoutMs = options.timeoutMs ?? 15000;
  }

  get currentRevision(): number {
    return this.revision;
  }

  get pendingWrite(): Promise<number> | null {
    return this.pending;
  }

  async load(): Promise<LoadedSupabaseState> {
    const result = await this.rpc('akt_mm_load_state', {}) as unknown;
    if (!isRecord(result)) throw new Error('Supabase load RPC returned an invalid response.');
    const revision = Number(result.revision);
    if (!Number.isSafeInteger(revision) || revision < 0) {
      throw new Error('Supabase returned an invalid database revision.');
    }
    const settings = isRecord(result.appSettings) ? result.appSettings : {};
    const appName = typeof settings.appName === 'string' && settings.appName.trim().length > 0 && settings.appName.length <= 48
      ? settings.appName.trim()
      : 'Akt_MM_+959267772367';
    const state = result.state;
    if (state === null || state === undefined) {
      this.revision = revision;
      return { state: null, revision, appName };
    }
    if (!isPosDatabaseState(state)) {
      throw new Error('Supabase database state is incomplete or has an unsupported schema. Startup was stopped to protect data.');
    }
    this.revision = revision;
    return { state, revision, appName };
  }

  save(state: PosDatabase, appName: string): Promise<number> {
    if (this.failure) {
      return Promise.reject(new Error(`Supabase persistence is fail-closed after a previous write error. Restart the service to reload the committed cloud state. Cause: ${this.failure.message}`));
    }
    if (!isPosDatabaseState(state)) return Promise.reject(new Error('Refusing to save an incomplete POS database state.'));
    const normalizedAppName = appName.trim();
    if (!normalizedAppName || normalizedAppName.length > 48 || /[<>\r\n]/.test(normalizedAppName)) {
      return Promise.reject(new Error('Refusing to save an invalid application name.'));
    }
    const snapshot = JSON.parse(JSON.stringify(state)) as PosDatabase;
    const operation = this.writeQueue.then(async () => {
      if (this.failure) throw new Error(`Supabase persistence is fail-closed. Cause: ${this.failure.message}`);
      try {
        const result = await this.rpc('akt_mm_save_state', {
        p_state: { ...snapshot, appSettings: { appName: normalizedAppName } },
        p_expected_revision: this.revision,
      }) as unknown;
      if (!isRecord(result)) throw new Error('Supabase save RPC returned an invalid response.');
      const nextRevision = Number(result.revision);
      if (!Number.isSafeInteger(nextRevision) || nextRevision !== this.revision + 1) {
        throw new Error('Supabase returned an unexpected database revision.');
      }
        this.revision = nextRevision;
        return nextRevision;
      } catch (error) {
        this.failure = error instanceof Error ? error : new Error('Unknown Supabase persistence error.');
        throw this.failure;
      }
    });

    // The failed request receives the error; later writes are blocked until restart/reload.
    this.writeQueue = operation.then(() => undefined, () => undefined);
    this.pending = operation;
    operation.then(
      () => { if (this.pending === operation) this.pending = null; },
      () => { if (this.pending === operation) this.pending = null; },
    );
    return operation;
  }

  private async rpc(name: RpcName, args: Record<string, unknown>): Promise<unknown> {
    let response: Response;
    try {
      response = await this.fetcher(`${this.baseUrl}/rest/v1/rpc/${name}`, {
        method: 'POST',
        headers: {
          apikey: this.apiKey,
          // New sb_secret keys are opaque and must not be sent as Bearer JWTs.
          ...(this.apiKey.startsWith('sb_secret_') ? {} : { Authorization: `Bearer ${this.apiKey}` }),
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(args),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'network error';
      throw new Error(`Supabase ${name} request failed: ${reason}`);
    }

    const responseText = await response.text();
    let payload: unknown = null;
    if (responseText) {
      try { payload = JSON.parse(responseText) as unknown; }
      catch { throw new Error(`Supabase ${name} returned invalid JSON (HTTP ${response.status}).`); }
    }
    if (!response.ok) {
      const detail = isRecord(payload) && typeof payload.message === 'string'
        ? payload.message
        : isRecord(payload) && typeof payload.details === 'string'
          ? payload.details
          : `HTTP ${response.status}`;
      throw new Error(`Supabase ${name} failed: ${detail.slice(0, 500)}`);
    }
    return payload;
  }
}
