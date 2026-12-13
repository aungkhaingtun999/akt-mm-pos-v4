import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const settings = read('../src/components/StoreSettingsView.tsx');
const superAdmin = read('../src/components/SuperAdminView.tsx');
const app = read('../src/App.tsx');
const types = read('../src/types/pos.ts');
const server = read('../server.ts');
const envExample = read('../.env.example');

test('Store Settings and Super Admin no longer expose Medusa mapping or source download', () => {
  assert.doesNotMatch(settings, /Medusa|api\/export-source|Download Project Source|Akt_MM-source\.zip/iu);
  assert.match(settings, /lg:col-span-12/u);
  assert.doesNotMatch(superAdmin, /Medusa|api\/export-source|Download ZIP|Akt_MM-source\.zip/iu);
  assert.doesNotMatch(app, /MedusaStatus|medusaStatus|data\.medusa/iu);
  assert.doesNotMatch(types, /MedusaStatus/iu);
});

test('Public source archive is disabled and no Medusa status endpoints remain', () => {
  assert.match(server, /app\.all\('\/api\/export-source',\s*\(_req, res\) => \{\s*res\.status\(404\)/u);
  assert.doesNotMatch(server, /checkMedusaConnection|app\.get\('\/api\/medusa\/status'|new JSZip|import JSZip/iu);
  assert.doesNotMatch(envExample, /MEDUSA_/iu);
});
