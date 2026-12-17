import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const queue = readFileSync(new URL('../src/components/InventoryApprovalQueue.tsx', import.meta.url), 'utf8');

test('manual ledger requests have readable details', () => {
  assert.match(queue, /request\.action === 'ledger_entry'/u);
  assert.match(queue, /Manual stock ledger review/u);
  assert.match(queue, /Manual stock entry/u);
  assert.match(queue, /Quantity change/u);
  assert.match(queue, /Reason \/ note/u);
  assert.match(queue, /Damaged \/ expired stock out/u);
});

test('unrecognized approval payloads use readable field summaries instead of raw JSON', () => {
  assert.match(queue, /Request summary/u);
  assert.match(queue, /formatKey/u);
  assert.match(queue, /formatValue/u);
  assert.doesNotMatch(queue, /JSON\.stringify\(request\.payload/u);
});
