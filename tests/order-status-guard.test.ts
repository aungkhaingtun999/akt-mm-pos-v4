import assert from 'node:assert/strict';
import test from 'node:test';
import { getOrderStatusMutationError } from '../server/order-status-guard.ts';

test('rejects refund status through the generic status endpoint', () => {
  assert.match(
    getOrderStatusMutationError('refunded') || '',
    /POST \/api\/orders\/:id\/refund/
  );
});

test('rejects exchange status through the generic status endpoint', () => {
  assert.match(
    getOrderStatusMutationError('exchanged') || '',
    /POST \/api\/orders\/:id\/refund/
  );
});

test('allows normal completion status updates', () => {
  assert.equal(getOrderStatusMutationError('completed'), null);
});

test('allows requests that only update kitchen status', () => {
  assert.equal(getOrderStatusMutationError(undefined), null);
});
