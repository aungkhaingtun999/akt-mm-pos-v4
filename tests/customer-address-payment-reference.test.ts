import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const root = new URL('../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), 'utf8');
const pos = read('src/components/PosTerminal.tsx');
const server = read('server.ts');
const customerView = read('src/components/CustomersView.tsx');
const receipt = read('src/components/ReceiptModal.tsx');
const types = read('src/types/pos.ts');

test('credit checkout captures and submits customer address', () => {
  assert.match(pos, /paymentMethod === 'credit' && \([\s\S]*?Customer Address/u);
  assert.match(pos, /customerAddress: customerAddress\.trim\(\) \|\| selectedCustomer\?\.address/u);
  assert.match(server, /const cleanCustomerAddress = body\.customerAddress\?\.trim\(\)/u);
  assert.match(server, /address: cleanCustomerAddress \|\| undefined/u);
  assert.match(server, /if \(cleanCustomerAddress\) cust\.address = cleanCustomerAddress/u);
});

test('customer create and edit forms persist optional address', () => {
  assert.match(customerView, /Address \(Optional\)/u);
  assert.match(customerView, /address: address\.trim\(\) \|\| undefined/u);
  assert.match(customerView, /address: editing\.address/u);
  assert.match(server, /address: body\.address\?\.trim\(\) \|\| undefined/u);
  assert.match(server, /customer\.address = body\.address\?\.trim\(\) \|\| undefined/u);
  assert.match(types, /export interface Customer \{[\s\S]*?address\?: string/u);
});

test('electronic payment reference is stored on order and printed on receipt', () => {
  assert.match(pos, /Transaction ID \/ Reference No\./u);
  assert.match(pos, /paymentReferenceNo: \['kbzpay', 'wavepay', 'card', 'split'\]/u);
  assert.match(server, /paymentReferenceNo: cleanPaymentReferenceNo \|\| undefined/u);
  assert.match(server, /paymentReferenceNo: body\.paymentReferenceNo/u);
  assert.match(receipt, /Transaction Ref/u);
  assert.match(types, /paymentReferenceNo\?: string/u);
});

test('checkout idempotency fingerprint includes customer address and payment reference', () => {
  assert.match(server, /customerAddress: body\.customerAddress/u);
  assert.match(server, /paymentReferenceNo: body\.paymentReferenceNo/u);
});
