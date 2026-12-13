import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const reports = read('../src/components/ShiftsReportsView.tsx');
const styles = read('../src/index.css');
const rental = read('../src/components/RentalAdminApp.tsx');
const settings = read('../src/components/StoreSettingsView.tsx');
const superAdmin = read('../src/components/SuperAdminView.tsx');
const catalog = read('../src/components/CatalogInventoryView.tsx');
const server = read('../server.ts');

test('Report Print targets the report instead of the receipt-only print area', () => {
  assert.match(reports, /id="business-report-print"/u);
  assert.match(reports, /document\.body\.classList\.add\('report-print-mode'\)/u);
  assert.match(reports, /onClick=\{handlePrintReport\}/u);
  assert.match(reports, /className="no-print flex flex-wrap items-center gap-2"/u);
  assert.match(reports, /className="no-print flex flex-wrap items-center gap-1\.5/u);
  assert.match(styles, /body\.report-print-mode #business-report-print,/u);
  assert.match(styles, /body\.report-print-mode #business-report-print \.overflow-x-auto/u);
  assert.match(styles, /display: table-header-group/u);
  assert.match(styles, /break-inside: avoid/u);
});

test('Receipt printing remains separately scoped', () => {
  assert.match(styles, /#thermal-receipt-print,/u);
  assert.match(styles, /body\.report-print-mode #thermal-receipt-print,/u);
});

test('Visible rental/admin branding and downloaded filenames use Akt_MM', () => {
  assert.match(rental, /Akt_MM Rental Control/u);
  assert.match(rental, /Akt_MM POS SaaS Invoice/u);
  assert.doesNotMatch(rental, /Kala Rental Control|Kala POS SaaS Invoice|kala-pos-source\.zip|kala-rental-invoices\.csv/iu);
  assert.match(settings, /Akt_MM-.*-backup-/u);
  assert.doesNotMatch(settings, /api\/export-source|Download Project Source|Akt_MM-source\.zip/iu);
  assert.match(settings, /Akt_MM-.*-backup-/u);
  assert.doesNotMatch(superAdmin, /api\/export-source|Download ZIP|Akt_MM-source\.zip|Medusa/iu);
  assert.match(catalog, /Akt_MM-sample-/u);
});

test('Server download names use Akt_MM while legacy data formats remain compatible', () => {
  assert.match(server, /filename="Akt_MM-tenant-/u);
  assert.match(server, /filename="Akt_MM-backup-/u);
  assert.match(server, /app\.all\('\/api\/export-source',\s*\(_req, res\) => \{\s*res\.status\(404\)/u);
  assert.match(server, /kala-pos-db\.json/u);
  assert.match(server, /KALA_POS_BACKUP/u);
  assert.match(server, /KALA_POS_TENANT_BACKUP/u);
  assert.doesNotMatch(server, /Kala POS server running/u);
});
