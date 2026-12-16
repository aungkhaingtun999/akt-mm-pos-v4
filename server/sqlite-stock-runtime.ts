import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { initializeSqliteStockSchema } from './sqlite-stock-store.ts';

export interface SqliteStockRuntime {
  db: DatabaseSync;
  databasePath: string;
  close(): void;
}

/**
 * Opens the dedicated local stock database beneath the app data directory.
 *
 * This deliberately does not import legacy JSON balances or change checkout,
 * refund, or Supabase persistence. Callers must complete the separately
 * reviewed migration and route cutover before treating this database as the
 * operational stock source.
 */
export function openSqliteStockRuntime(dataDir: string): SqliteStockRuntime {
  if (typeof dataDir !== 'string' || !dataDir.trim()) {
    throw new Error('A valid application data directory is required.');
  }

  const resolvedDataDir = path.resolve(dataDir);
  fs.mkdirSync(resolvedDataDir, { recursive: true });
  const databasePath = path.join(resolvedDataDir, 'stock.sqlite');
  const db = new DatabaseSync(databasePath);

  try {
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA synchronous = FULL;');
    db.exec('PRAGMA busy_timeout = 5000;');
    initializeSqliteStockSchema(db);
    return {
      db,
      databasePath,
      close: () => db.close(),
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
