import assert from 'node:assert/strict';
import test from 'node:test';
import { allocateStaffSignInId } from '../server/staff-signin-id-allocator.ts';
import { isStaffSignInCheckDigitValid } from '../server/staff-signin-id.ts';

test('automatically allocates a valid 10-character ID without a user-supplied prefix', () => {
  const id = allocateStaffSignInId([], () => 0);
  assert.equal(id, 'AAAA000014');
  assert.equal(id.length, 10);
  assert.equal(isStaffSignInCheckDigitValid(id), true);
});

test('allocator advances the global serial and avoids a used prefix discriminator', () => {
  const existing = [{ signInId: 'AAAA000014', status: 'active' as const }];
  const id = allocateStaffSignInId(existing, () => 0);
  assert.equal(id, 'AAAB000021');
  assert.equal(isStaffSignInCheckDigitValid(id), true);
});

test('allocator does not reuse revoked IDs and skips all used discriminators', () => {
  const existing = Array.from({ length: 2 }, (_, index) => ({
    signInId: index === 0 ? 'AAAA000014' : 'AAAB000021',
    status: 'revoked' as const,
  }));
  const id = allocateStaffSignInId(existing, () => 0);
  assert.equal(id, 'AAAC000038');
  assert.equal(isStaffSignInCheckDigitValid(id), true);
});

test('allocator rejects exhausted serial space', () => {
  assert.throws(() => allocateStaffSignInId([
    { signInId: 'AAAA999999', status: 'active' },
  ], () => 0), /serial range is exhausted/u);
});
