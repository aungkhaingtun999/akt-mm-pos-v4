import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { PosDatabase } from '../src/types/pos';
import { buildLegacyStockPreflightReport } from '../server/legacy-stock-preflight.ts';

export interface LegacyStockFileAudit {
  sourcePath: string;
  sourceFileSha256: string;
  sourceFileBytes: number;
  report: ReturnType<typeof buildLegacyStockPreflightReport>;
}

/**
 * Reads the selected legacy JSON file only. It never calls ensureDb/saveDb,
 * never opens SQLite, and never writes or normalizes the source file.
 */
export async function auditLegacyStockFile(filePath: string): Promise<LegacyStockFileAudit> {
  if (typeof filePath !== 'string' || !filePath.trim()) {
    throw new Error('Provide an explicit path to the legacy JSON database file.');
  }
  const sourcePath = path.resolve(filePath);
  const fileInfo = await stat(sourcePath);
  if (!fileInfo.isFile()) throw new Error('The supplied source path must be a regular file.');

  const bytes = await readFile(sourcePath);
  const parsed: unknown = JSON.parse(bytes.toString('utf8'));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Legacy source JSON must contain a top-level object.');
  }

  const report = buildLegacyStockPreflightReport(parsed as PosDatabase);
  return {
    sourcePath,
    sourceFileSha256: createHash('sha256').update(bytes).digest('hex'),
    sourceFileBytes: bytes.byteLength,
    report,
  };
}

async function main(): Promise<void> {
  const inputPath = process.argv[2];
  if (!inputPath) {
    throw new Error('Usage: npm run audit:legacy-stock -- <path-to-kala-pos-db.json>');
  }
  const result = await auditLegacyStockFile(inputPath);
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  if (result.report.status === 'BLOCKED') process.exitCode = 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`Legacy stock preflight failed: ${message}\n`);
    process.exitCode = 1;
  });
}
