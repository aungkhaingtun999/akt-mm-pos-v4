/// <reference lib="webworker" />
import sqlite3InitModule from '@sqlite.org/sqlite-wasm';

type SqlValue = string | number | null;
type RequestMessage =
  | { id: string; type: 'open'; filename: string }
  | { id: string; type: 'exec'; sql: string; bind?: SqlValue[] }
  | { id: string; type: 'select'; sql: string; bind?: SqlValue[] }
  | { id: string; type: 'close' };

type ResponseMessage =
  | { id: string; ok: true; result?: unknown }
  | { id: string; ok: false; error: string };

let database: any = null;
let activeFilename: string | null = null;

function respond(message: ResponseMessage): void {
  self.postMessage(message);
}

self.onmessage = async (event: MessageEvent<RequestMessage>) => {
  const request = event.data;
  try {
    if (!request || typeof request.id !== 'string') throw new Error('Invalid SQLite worker request.');
    if (request.type === 'open') {
      if (!/^akt-mm-[a-f0-9]{64}\.sqlite3$/u.test(request.filename)) {
        throw new Error('Invalid tenant/device database filename.');
      }
      if (database && activeFilename !== request.filename) {
        database.close();
        database = null;
        activeFilename = null;
      }
      if (!database) {
        if (!('storage' in navigator) || typeof navigator.storage.getDirectory !== 'function') {
          throw new Error('OPFS is not available in this browser.');
        }
        if (!self.crossOriginIsolated) throw new Error('Cross-origin isolation is required for durable OPFS SQLite.');
        const sqlite3 = await sqlite3InitModule();
        database = new sqlite3.oo1.OpfsDb(`/${request.filename}`, 'ct');
        activeFilename = request.filename;
      }
      respond({ id: request.id, ok: true, result: { filename: activeFilename, persistent: true } });
      return;
    }
    if (!database) throw new Error('SQLite database is not open.');
    if (request.type === 'exec') {
      const options: { sql: string; bind?: SqlValue[] } = { sql: request.sql };
      if (request.bind && request.bind.length > 0) options.bind = request.bind;
      database.exec(options);
      respond({ id: request.id, ok: true });
      return;
    }
    if (request.type === 'select') {
      const rows = database.selectObjects({ sql: request.sql, bind: request.bind ?? [] });
      respond({ id: request.id, ok: true, result: rows });
      return;
    }
    if (request.type === 'close') {
      database.close();
      database = null;
      activeFilename = null;
      respond({ id: request.id, ok: true });
    }
  } catch (error) {
    respond({
      id: request.id,
      ok: false,
      error: error instanceof Error ? error.message : 'Unknown SQLite worker error.',
    });
  }
};

export {};
