import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const server = readFileSync(new URL('../server.ts', import.meta.url), 'utf8');
const settings = readFileSync(new URL('../src/components/StoreSettingsView.tsx', import.meta.url), 'utf8');

test('full application restore requires exact confirmation and a bounded reason on the server', () => {
  const start = server.indexOf("app.post('/api/backup/restore'");
  assert.notEqual(start, -1);
  const end = server.indexOf("\n  app.", start + 1);
  const route = server.slice(start, end === -1 ? undefined : end);
  assert.match(route, /backup\.confirmationText !== 'RESTORE FULL APPLICATION BACKUP'/);
  assert.match(route, /backup\.reason\.trim\(\)\.length < 10/);
  assert.match(route, /backup\.reason\.trim\(\)\.length > 500/);
  assert.match(route, /action: 'Full Application Backup Restored'/);
  assert.match(route, /Reason: \$\{backup\.reason\.trim\(\)\}/);
});

test('restore checksum is validated before restore audit is appended', () => {
  const start = server.indexOf("app.post('/api/backup/restore'");
  const end = server.indexOf("\n  app.", start + 1);
  const route = server.slice(start, end === -1 ? undefined : end);
  const digest = route.indexOf("const digest = crypto.createHash");
  const validation = route.indexOf("backup.sha256 !== digest");
  const audit = route.indexOf("action: 'Full Application Backup Restored'");
  assert.ok(digest >= 0 && validation > digest && audit > validation);
});

test('full restore UI collects reason and exact confirmation and sends both to server', () => {
  const start = settings.indexOf("fetch('/api/backup/restore'");
  assert.ok(start > 0);
  const begin = settings.lastIndexOf("const reason =", start);
  const route = settings.slice(begin, start + 500);
  assert.match(route, /Reason for full application restore/);
  assert.match(route, /RESTORE FULL APPLICATION BACKUP/);
  assert.match(route, /JSON\.stringify\(\{ \.\.\.parsed, reason, confirmationText \}\)/);
});
