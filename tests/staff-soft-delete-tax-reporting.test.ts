import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const server = readFileSync(new URL('../server.ts', import.meta.url), 'utf8');
const admin = readFileSync(new URL('../src/components/AdminControlView.tsx', import.meta.url), 'utf8');
const reports = readFileSync(new URL('../src/components/ShiftsReportsView.tsx', import.meta.url), 'utf8');

test('staff removal endpoint deactivates the existing record instead of deleting it', () => {
  const routeStart = server.indexOf("app.delete('/api/staff/:id'");
  const routeEnd = server.indexOf("app.patch('/api/platform'", routeStart);
  assert.notEqual(routeStart, -1);
  assert.notEqual(routeEnd, -1);
  const route = server.slice(routeStart, routeEnd);
  assert.match(route, /member\.active = false/u);
  assert.match(route, /invalidateSubjectSessions\(member\.id\)/u);
  assert.match(route, /Staff Deactivated/u);
  assert.match(route, /history and linked records were retained/u);
  assert.doesNotMatch(route, /db\.staff\.splice/u);
});

test('staff deactivation protects self and the last active Store Owner', () => {
  const routeStart = server.indexOf("app.delete('/api/staff/:id'");
  const routeEnd = server.indexOf("app.patch('/api/platform'", routeStart);
  const route = server.slice(routeStart, routeEnd);
  assert.match(route, /member\.id === auth\.id/u);
  assert.match(route, /activeOwners <= 1/u);
});

test('staff quota counts only active accounts and can be restored via active toggle', () => {
  assert.match(server, /db\.staff\.filter\(\(s\) => s\.tenantId === tenant\.id && s\.active\)\.length/u);
  assert.match(server, /if \(typeof body\.active === 'boolean'\)/u);
  assert.match(admin, /stageStaffChange\(member, \{ active: !displayedActive \}\)/u);
});

test('staff UI confirms deactivation and explicitly tells the owner history is retained', () => {
  assert.match(admin, /window\.confirm/u);
  assert.match(admin, /sales, approvals, and audit history will be retained/u);
  assert.match(admin, /Deactivate account \(history retained\)/u);
});

test('P&L separates net sales, tax collected, and gross receipts', () => {
  assert.match(reports, /Net Sales \(After Refunds, Excl\. Tax\)/u);
  assert.match(reports, /Tax Collected \(After Refunds\)/u);
  assert.match(reports, /Gross Receipts \(After Refunds, Incl\. Tax\)/u);
  assert.match(reports, /formatMmk\(metrics\.netSalesExclTax\)/u);
  assert.match(reports, /formatMmk\(metrics\.netTax\)/u);
  assert.match(reports, /formatMmk\(metrics\.netRevenue\)/u);
});
