import type { TenantDatabaseIdentity } from './tenant-device-identity.ts';

type SqlValue = string | number | null;
type PendingRequest = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
};

type WorkerReply = { id: string; ok: boolean; result?: unknown; error?: string };

/**
 * Dedicated OPFS-backed SQLite worker client.
 * It intentionally has no RAM, IndexedDB, or server fallback.
 */
export class OpfsSqliteWorkerClient {
  private readonly worker: Worker;
  private readonly pending = new Map<string, PendingRequest>();
  private sequence = 0;
  private closed = false;

  constructor(worker = new Worker(new URL('../workers/tenant-sqlite.worker.ts', import.meta.url), { type: 'module' })) {
    this.worker = worker;
    this.worker.onmessage = (event: MessageEvent<WorkerReply>) => {
      const reply = event.data;
      const pending = this.pending.get(reply.id);
      if (!pending) return;
      this.pending.delete(reply.id);
      if (reply.ok) pending.resolve(reply.result);
      else pending.reject(new Error(reply.error || 'SQLite worker request failed.'));
    };
    this.worker.onerror = () => this.rejectAll(new Error('SQLite worker crashed.'));
    this.worker.onmessageerror = () => this.rejectAll(new Error('SQLite worker message could not be decoded.'));
  }

  private request<T>(message: Record<string, unknown>): Promise<T> {
    if (this.closed) return Promise.reject(new Error('SQLite worker client is closed.'));
    const id = `sqlite-${++this.sequence}`;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: (value) => resolve(value as T), reject });
      this.worker.postMessage({ ...message, id });
    });
  }

  private rejectAll(error: Error): void {
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
  }

  async open(identity: TenantDatabaseIdentity): Promise<void> {
    const result = await this.request<{ filename: string; persistent: boolean }>({
      type: 'open',
      filename: identity.databaseFileName,
    });
    if (!result.persistent || result.filename !== identity.databaseFileName) {
      throw new Error('SQLite did not confirm the requested durable tenant/device database.');
    }
  }

  exec(sql: string, bind: readonly SqlValue[] = []): Promise<void> {
    return this.request<void>({ type: 'exec', sql, bind: [...bind] });
  }

  select<T extends Record<string, unknown>>(sql: string, bind: readonly SqlValue[] = []): Promise<T[]> {
    return this.request<T[]>({ type: 'select', sql, bind: [...bind] });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    try {
      await this.request<void>({ type: 'close' });
    } finally {
      this.closed = true;
      this.worker.terminate();
      this.rejectAll(new Error('SQLite worker client closed.'));
    }
  }
}
