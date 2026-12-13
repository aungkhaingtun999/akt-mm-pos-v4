import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const settings = readFileSync(new URL('../src/components/StoreSettingsView.tsx', import.meta.url), 'utf8');
const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
const server = readFileSync(new URL('../server.ts', import.meta.url), 'utf8');

function routeBody(route: string): string {
  const start = server.indexOf(route);
  assert.notEqual(start, -1, `Missing route ${route}`);
  const next = server.indexOf('  app.', start + route.length);
  return server.slice(start, next === -1 ? server.length : next);
}

test('developer diagnostics and source download are limited to the Application Owner UI', () => {
  const medusaSection = settings.indexOf('Medusa Architecture Mapping');
  const ownerGuard = settings.lastIndexOf('{isApplicationOwner && (', medusaSection);
  const sourceDownload = settings.indexOf('href="/api/export-source"');
  const ownerGuardEnd = settings.indexOf('\n        )}', sourceDownload);

  assert.notEqual(ownerGuard, -1);
  assert.ok(medusaSection > ownerGuard, 'Medusa diagnostics must be inside the Application Owner guard');
  assert.ok(sourceDownload > medusaSection, 'Source download must be inside the Application Owner guard');
  assert.ok(ownerGuardEnd > sourceDownload, 'Application Owner guard must close after the source download');
  assert.match(app, /isApplicationOwner=\{authUser\?\.role === 'super_admin'\}/u);
});

test('tenant Store Owner backup and recovery remain available', () => {
  assert.match(settings, /\{isTenantOwner && \(/u);
  assert.match(settings, /fetch\('\/api\/tenant-backup'/u);
  assert.match(settings, /fetch\('\/api\/tenant-backup\/restore'/u);
});

test('source export endpoint requires an authenticated Super Admin before building the ZIP', () => {
  const body = routeBody("app.get('/api/export-source',");

  assert.match(body, /requireAuth\(req, res, db\)/u);
  assert.match(body, /if \(auth\.role !== 'super_admin'\)/u);
  assert.ok(
    body.indexOf("if (auth.role !== 'super_admin')") < body.indexOf('const zip = new JSZip();'),
    'Authorization must be checked before source files are read or packaged'
  );
});

test('source export authentication failure uses the shared 401 guard', () => {
  assert.match(server, /function requireAuth\([\s\S]*?if \(!user\) \{\s*res\.status\(401\)/u);
  assert.match(routeBody("app.get('/api/export-source',"), /if \(!auth\) return;/u);
});
