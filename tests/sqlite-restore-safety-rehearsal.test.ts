import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { closeSync, copyFileSync, existsSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawnSync } from 'node:child_process';

type RestoreHooks = { beforeSwap?: () => void; afterLiveMoved?: () => void; afterCandidatePromoted?: () => void; beforeSnapshot?: () => void; beforeStageCopy?: () => void; afterStageCopy?: (stagedPath: string) => void };

function withDirectory(run: (directory: string) => void): void {
  const directory = mkdtempSync(path.join(tmpdir(), 'akt-mm-restore-'));
  try { run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

function openDb(file: string): DatabaseSync {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS tenants (id TEXT PRIMARY KEY) STRICT;
    CREATE TABLE IF NOT EXISTS business_rows (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id),
      value TEXT NOT NULL
    ) STRICT;
  `);
  return db;
}

function addRow(file: string, tenant: string, id: string, value: string): void {
  const db = openDb(file);
  try {
    db.prepare('INSERT OR IGNORE INTO tenants (id) VALUES (?)').run(tenant);
    db.prepare('INSERT INTO business_rows (id, tenant_id, value) VALUES (?, ?, ?)').run(id, tenant, value);
  } finally { db.close(); }
}

function snapshot(source: string, target: string): void {
  const db = new DatabaseSync(source, { timeout: 5000 });
  try {
    const escaped = target.replace(/'/gu, "''");
    db.exec(`VACUUM INTO '${escaped}'`);
  } finally { db.close(); }
}

function sha256(file: string): string {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

function assertHealthy(file: string): void {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    assert.equal((db.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check, 'ok');
    assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
    assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='business_rows'").get());
  } finally { db.close(); }
}

function acquireProcessLock(lockPath: string): () => void {
  const fd = openSync(lockPath, 'wx');
  writeFileSync(fd, String(process.pid));
  return () => { closeSync(fd); unlinkSync(lockPath); };
}

/**
 * Test-only restore rehearsal. This is deliberately not imported by server.ts.
 * It models validation + safety snapshot + same-volume rename and rollback.
 */
function restoreForTest(live: string, candidate: string, expectedSha256: string, lockPath: string, hooks: RestoreHooks = {}): void {
  const release = acquireProcessLock(lockPath);
  const directory = path.dirname(live);
  const safety = path.join(directory, `pre-restore-${path.basename(live)}`);
  const staged = path.join(directory, `staged-${path.basename(live)}`);
  const displaced = path.join(directory, `displaced-${path.basename(live)}`);
  let liveMoved = false;
  try {
    assertHealthy(candidate);
    assert.equal(sha256(candidate), expectedSha256, 'candidate SHA-256 must match the independently supplied manifest digest');
    hooks.beforeSnapshot?.();
    snapshot(live, safety);
    hooks.beforeStageCopy?.();
    copyFileSync(candidate, staged);
    hooks.afterStageCopy?.(staged);
    assert.equal(sha256(staged), expectedSha256, 'staged restore copy must still match the independently supplied manifest digest');
    assertHealthy(staged);
    hooks.beforeSwap?.();
    renameSync(live, displaced);
    liveMoved = true;
    hooks.afterLiveMoved?.();
    renameSync(staged, live);
    hooks.afterCandidatePromoted?.();
    assertHealthy(live);
    rmSync(displaced, { force: true });
  } catch (error) {
    if (liveMoved && existsSync(displaced)) {
      if (existsSync(live)) rmSync(live, { force: true });
      renameSync(displaced, live);
    }
    if (!existsSync(live) && existsSync(safety)) copyFileSync(safety, live);
    throw error;
  } finally {
    if (existsSync(staged)) rmSync(staged, { force: true });
    release();
  }
}

function readValue(file: string, id: string): string | undefined {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return (db.prepare('SELECT value FROM business_rows WHERE id = ?').get(id) as { value: string } | undefined)?.value;
  } finally { db.close(); }
}

test('restore validates candidate, snapshots live DB, and atomically promotes staged DB', () => {
  withDirectory((directory) => {
    const live = path.join(directory, 'live.sqlite');
    const candidateSource = path.join(directory, 'candidate-source.sqlite');
    const candidate = path.join(directory, 'candidate.sqlite');
    const lock = path.join(directory, 'app.lock');
    addRow(live, 'tenant-A', 'old-row', 'keep-until-restore');
    addRow(candidateSource, 'tenant-A', 'new-row', 'restored-value');
    snapshot(candidateSource, candidate);

    restoreForTest(live, candidate, sha256(candidate), lock);

    assert.equal(readValue(live, 'new-row'), 'restored-value');
    assert.equal(readValue(live, 'old-row'), undefined);
    assertHealthy(live);
    assertHealthy(path.join(directory, 'pre-restore-live.sqlite'));
  });
});

test('invalid candidate is rejected before live database is changed', () => {
  withDirectory((directory) => {
    const live = path.join(directory, 'live.sqlite');
    const candidate = path.join(directory, 'bad.sqlite');
    const lock = path.join(directory, 'app.lock');
    addRow(live, 'tenant-A', 'live-row', 'must-survive');
    writeFileSync(candidate, 'not a sqlite database');

    assert.throws(() => restoreForTest(live, candidate, '0'.repeat(64), lock));
    assert.equal(readValue(live, 'live-row'), 'must-survive');
    assertHealthy(live);
  });
});

test('failure after live file is displaced restores the original live database', () => {
  withDirectory((directory) => {
    const live = path.join(directory, 'live.sqlite');
    const candidateSource = path.join(directory, 'candidate-source.sqlite');
    const candidate = path.join(directory, 'candidate.sqlite');
    const lock = path.join(directory, 'app.lock');
    addRow(live, 'tenant-A', 'live-row', 'original');
    addRow(candidateSource, 'tenant-A', 'new-row', 'candidate');
    snapshot(candidateSource, candidate);

    assert.throws(() => restoreForTest(live, candidate, sha256(candidate), lock, {
      afterLiveMoved: () => { throw new Error('injected failure after live displacement'); },
    }), /injected failure/u);

    assert.equal(readValue(live, 'live-row'), 'original');
    assert.equal(readValue(live, 'new-row'), undefined);
    assertHealthy(live);
    assertHealthy(path.join(directory, 'pre-restore-live.sqlite'));
  });
});

test('exclusive process lock refuses a second holder', () => {
  withDirectory((directory) => {
    const lock = path.join(directory, 'app.lock');
    const release = acquireProcessLock(lock);
    try {
      assert.throws(() => acquireProcessLock(lock));
    } finally { release(); }
    const releaseAgain = acquireProcessLock(lock);
    releaseAgain();
  });
});


test('candidate with a mismatched independently supplied digest is rejected before snapshot or swap', () => {
  withDirectory((directory) => {
    const live = path.join(directory, 'live.sqlite');
    const candidateSource = path.join(directory, 'candidate-source.sqlite');
    const candidate = path.join(directory, 'candidate.sqlite');
    const lock = path.join(directory, 'app.lock');
    addRow(live, 'tenant-A', 'live-row', 'must-survive');
    addRow(candidateSource, 'tenant-A', 'candidate-row', 'candidate');
    snapshot(candidateSource, candidate);
    const independentlyExpectedDigest = 'f'.repeat(64);

    assert.notEqual(sha256(candidate), independentlyExpectedDigest);
    assert.throws(
      () => restoreForTest(live, candidate, independentlyExpectedDigest, lock),
      /candidate SHA-256 must match/u,
    );
    assert.equal(readValue(live, 'live-row'), 'must-survive');
    assert.equal(existsSync(path.join(directory, 'pre-restore-live.sqlite')), false);
    assert.equal(existsSync(lock), false);
    assertHealthy(live);
  });
});

test('restore lock is released after validation failure', () => {
  withDirectory((directory) => {
    const live = path.join(directory, 'live.sqlite');
    const invalidCandidate = path.join(directory, 'invalid.sqlite');
    const lock = path.join(directory, 'app.lock');
    addRow(live, 'tenant-A', 'live-row', 'must-survive');
    writeFileSync(invalidCandidate, 'invalid sqlite bytes');

    assert.throws(() => restoreForTest(live, invalidCandidate, '0'.repeat(64), lock));
    assert.equal(existsSync(lock), false);
    const release = acquireProcessLock(lock);
    release();
    assert.equal(existsSync(lock), false);
    assert.equal(readValue(live, 'live-row'), 'must-survive');
  });
});


test('failure after candidate promotion rolls back to the original live database', () => {
  withDirectory((directory) => {
    const live = path.join(directory, 'live.sqlite');
    const candidateSource = path.join(directory, 'candidate-source.sqlite');
    const candidate = path.join(directory, 'candidate.sqlite');
    const lock = path.join(directory, 'app.lock');
    const staged = path.join(directory, 'staged-live.sqlite');
    addRow(live, 'tenant-A', 'live-row', 'original');
    addRow(candidateSource, 'tenant-A', 'new-row', 'candidate');
    snapshot(candidateSource, candidate);

    assert.throws(() => restoreForTest(live, candidate, sha256(candidate), lock, {
      afterCandidatePromoted: () => { throw new Error('injected failure after candidate promotion'); },
    }), /injected failure after candidate promotion/u);

    assert.equal(readValue(live, 'live-row'), 'original');
    assert.equal(readValue(live, 'new-row'), undefined);
    assert.equal(existsSync(staged), false);
    assert.equal(existsSync(lock), false);
    assertHealthy(live);
    assertHealthy(path.join(directory, 'pre-restore-live.sqlite'));
  });
});


test('exclusive lock prevents a separate OS process from acquiring the same lock', () => {
  withDirectory((directory) => {
    const lock = path.join(directory, 'app.lock');
    const release = acquireProcessLock(lock);
    try {
      const child = spawnSync(process.execPath, [
        '-e',
        `const fs = require('node:fs'); try { const fd = fs.openSync(process.argv[1], 'wx'); fs.closeSync(fd); process.exit(0); } catch (error) { process.exit(error && error.code === 'EEXIST' ? 17 : 2); }`,
        lock,
      ], { encoding: 'utf8' });

      assert.equal(child.error, undefined);
      assert.equal(child.status, 17, child.stderr || child.stdout);
    } finally {
      release();
    }
    assert.equal(existsSync(lock), false);
  });
});


test('existing stale-looking lock fails closed without deleting the lock or touching live DB', () => {
  withDirectory((directory) => {
    const live = path.join(directory, 'live.sqlite');
    const candidateSource = path.join(directory, 'candidate-source.sqlite');
    const candidate = path.join(directory, 'candidate.sqlite');
    const lock = path.join(directory, 'app.lock');
    addRow(live, 'tenant-A', 'live-row', 'must-survive');
    addRow(candidateSource, 'tenant-A', 'candidate-row', 'candidate');
    snapshot(candidateSource, candidate);
    writeFileSync(lock, 'stale-pid-marker');

    assert.throws(() => restoreForTest(live, candidate, sha256(candidate), lock));
    assert.equal(readFileSync(lock, 'utf8'), 'stale-pid-marker');
    assert.equal(readValue(live, 'live-row'), 'must-survive');
    assert.equal(readValue(live, 'candidate-row'), undefined);
    assertHealthy(live);
  });
});

test('candidate with foreign-key violations is rejected before live DB is changed', () => {
  withDirectory((directory) => {
    const live = path.join(directory, 'live.sqlite');
    const candidate = path.join(directory, 'orphan-candidate.sqlite');
    const lock = path.join(directory, 'app.lock');
    addRow(live, 'tenant-A', 'live-row', 'must-survive');

    const db = new DatabaseSync(candidate);
    try {
      db.exec(`
        PRAGMA foreign_keys = OFF;
        CREATE TABLE tenants (id TEXT PRIMARY KEY) STRICT;
        CREATE TABLE business_rows (
          id TEXT PRIMARY KEY,
          tenant_id TEXT NOT NULL REFERENCES tenants(id),
          value TEXT NOT NULL
        ) STRICT;
        INSERT INTO business_rows (id, tenant_id, value)
        VALUES ('orphan-row', 'missing-tenant', 'invalid');
      `);
    } finally {
      db.close();
    }

    assert.throws(() => restoreForTest(live, candidate, sha256(candidate), lock));
    assert.equal(readValue(live, 'live-row'), 'must-survive');
    assert.equal(readValue(live, 'orphan-row'), undefined);
    assertHealthy(live);
    assert.equal(existsSync(lock), false);
  });
});


test('candidate with required table missing is rejected before live DB is changed', () => {
  withDirectory((directory) => {
    const live = path.join(directory, 'live.sqlite');
    const candidate = path.join(directory, 'missing-table.sqlite');
    const lock = path.join(directory, 'app.lock');
    addRow(live, 'tenant-A', 'live-row', 'must-survive');

    const db = new DatabaseSync(candidate);
    try {
      db.exec('CREATE TABLE tenants (id TEXT PRIMARY KEY) STRICT;');
    } finally {
      db.close();
    }

    assert.throws(() => restoreForTest(live, candidate, sha256(candidate), lock));
    assert.equal(readValue(live, 'live-row'), 'must-survive');
    assertHealthy(live);
    assert.equal(existsSync(lock), false);
  });
});

test('restore lock acquisition failure does not modify live DB or existing lock', () => {
  withDirectory((directory) => {
    const live = path.join(directory, 'live.sqlite');
    const candidateSource = path.join(directory, 'candidate-source.sqlite');
    const candidate = path.join(directory, 'candidate.sqlite');
    const lock = path.join(directory, 'app.lock');
    addRow(live, 'tenant-A', 'live-row', 'must-survive');
    addRow(candidateSource, 'tenant-A', 'candidate-row', 'candidate');
    snapshot(candidateSource, candidate);
    writeFileSync(lock, 'held-by-another-process');

    assert.throws(() => restoreForTest(live, candidate, sha256(candidate), lock));
    assert.equal(readFileSync(lock, 'utf8'), 'held-by-another-process');
    assert.equal(readValue(live, 'live-row'), 'must-survive');
    assert.equal(readValue(live, 'candidate-row'), undefined);
    assertHealthy(live);
  });
});


test('snapshot failure leaves live DB unchanged and releases restore lock', () => {
  withDirectory((directory) => {
    const live = path.join(directory, 'live.sqlite');
    const candidateSource = path.join(directory, 'candidate-source.sqlite');
    const candidate = path.join(directory, 'candidate.sqlite');
    const lock = path.join(directory, 'app.lock');
    addRow(live, 'tenant-A', 'live-row', 'original');
    addRow(candidateSource, 'tenant-A', 'candidate-row', 'candidate');
    snapshot(candidateSource, candidate);

    assert.throws(() => restoreForTest(live, candidate, sha256(candidate), lock, {
      beforeSnapshot: () => { throw new Error('injected snapshot I/O failure'); },
    }), /injected snapshot I\/O failure/u);

    assert.equal(readValue(live, 'live-row'), 'original');
    assert.equal(readValue(live, 'candidate-row'), undefined);
    assert.equal(existsSync(path.join(directory, 'pre-restore-live.sqlite')), false);
    assert.equal(existsSync(lock), false);
    assertHealthy(live);
  });
});

test('staging ENOSPC failure preserves live DB and keeps the verified safety snapshot', () => {
  withDirectory((directory) => {
    const live = path.join(directory, 'live.sqlite');
    const candidateSource = path.join(directory, 'candidate-source.sqlite');
    const candidate = path.join(directory, 'candidate.sqlite');
    const lock = path.join(directory, 'app.lock');
    const safety = path.join(directory, 'pre-restore-live.sqlite');
    addRow(live, 'tenant-A', 'live-row', 'original');
    addRow(candidateSource, 'tenant-A', 'candidate-row', 'candidate');
    snapshot(candidateSource, candidate);

    assert.throws(() => restoreForTest(live, candidate, sha256(candidate), lock, {
      beforeStageCopy: () => {
        const error = new Error('injected disk-full condition') as NodeJS.ErrnoException;
        error.code = 'ENOSPC';
        throw error;
      },
    }), (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOSPC');

    assert.equal(readValue(live, 'live-row'), 'original');
    assert.equal(readValue(live, 'candidate-row'), undefined);
    assertHealthy(live);
    assertHealthy(safety);
    assert.equal(existsSync(lock), false);
  });
});


test('staged restore copy is re-hashed before promotion to prevent candidate change between validation and copy', () => {
  withDirectory((directory) => {
    const live = path.join(directory, 'live.sqlite');
    const candidateSource = path.join(directory, 'candidate-source.sqlite');
    const candidate = path.join(directory, 'candidate.sqlite');
    const lock = path.join(directory, 'app.lock');
    addRow(live, 'tenant-A', 'live-row', 'original');
    addRow(candidateSource, 'tenant-A', 'candidate-row', 'candidate');
    snapshot(candidateSource, candidate);
    const expectedDigest = sha256(candidate);

    assert.throws(() => restoreForTest(live, candidate, expectedDigest, lock, {
      afterStageCopy: (stagedPath) => writeFileSync(stagedPath, 'tampered after initial candidate validation'),
    }), /staged restore copy must still match/u);

    assert.equal(readValue(live, 'live-row'), 'original');
    assert.equal(readValue(live, 'candidate-row'), undefined);
    assertHealthy(live);
    assertHealthy(path.join(directory, 'pre-restore-live.sqlite'));
    assert.equal(existsSync(lock), false);
  });
});


test('existing pre-restore safety snapshot is never overwritten by a new restore attempt', () => {
  withDirectory((directory) => {
    const live = path.join(directory, 'live.sqlite');
    const candidateSource = path.join(directory, 'candidate-source.sqlite');
    const candidate = path.join(directory, 'candidate.sqlite');
    const lock = path.join(directory, 'app.lock');
    const safety = path.join(directory, 'pre-restore-live.sqlite');
    addRow(live, 'tenant-A', 'live-row', 'original');
    addRow(candidateSource, 'tenant-A', 'candidate-row', 'candidate');
    addRow(safety, 'tenant-A', 'previous-safety-row', 'preserve-this-backup');
    snapshot(candidateSource, candidate);
    const priorSafetyDigest = sha256(safety);

    assert.throws(() => restoreForTest(live, candidate, sha256(candidate), lock));

    assert.equal(readValue(live, 'live-row'), 'original');
    assert.equal(readValue(live, 'candidate-row'), undefined);
    assert.equal(readValue(safety, 'previous-safety-row'), 'preserve-this-backup');
    assert.equal(sha256(safety), priorSafetyDigest);
    assertHealthy(live);
    assertHealthy(safety);
    assert.equal(existsSync(lock), false);
  });
});
