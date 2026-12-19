import assert from 'node:assert/strict';
import test from 'node:test';

import {
  calculateStaffSignInCheckDigit,
  createStaffSignInId,
  createStaffSignInIdWithCheckDigit,
  isStaffSignInCheckDigitValid,
  isValidStaffSignInId,
  normalizeStaffSignInId,
} from '../server/staff-signin-id.ts';

test('creates the agreed 10-character ID and calculates the approved MOD-10 digit', () => {
  const id = createStaffSignInId('AKT', 'A', 1);
  assert.equal(id, 'AKTA000014');
  assert.equal(id.length, 10);
  assert.match(id, /^[A-Z]{4}[0-9]{6}$/u);
  assert.equal(isStaffSignInCheckDigitValid(id), true);
});

test('legacy structural helpers remain structural-only for compatibility', () => {
  assert.equal(normalizeStaffSignInId('AKTA000017'), 'AKTA000017');
  assert.equal(isValidStaffSignInId('AKTA000017'), true);
  assert.equal(isStaffSignInCheckDigitValid('AKTA000017'), false);
});

test('normalizes lowercase IDs and surrounding whitespace', () => {
  const id = createStaffSignInId('akt', 'a', '42');
  assert.equal(normalizeStaffSignInId(`  ${id.toLowerCase()}  `), id);
  assert.equal(isStaffSignInCheckDigitValid(id.toLowerCase()), true);
});

test('rejects malformed values and non-numeric final character', () => {
  for (const value of ['', 'AKTA00001', 'AKT-000014', 'AKT1000014', null, 123, 'AKTA00001X']) {
    assert.equal(normalizeStaffSignInId(value), null);
    assert.equal(isValidStaffSignInId(value), false);
    assert.equal(isStaffSignInCheckDigitValid(value), false);
  }
});

test('rejects invalid prefix, discriminator, serial, and supplied check digit', () => {
  assert.throws(() => createStaffSignInId('AK', 'A', 1), /3 letters/u);
  assert.throws(() => createStaffSignInId('AKT1', 'A', 1), /3 letters/u);
  assert.throws(() => createStaffSignInId('AKT', 'AA', 1), /1 letter/u);
  assert.throws(() => createStaffSignInId('AKT', '1', 1), /1 letter/u);
  for (const serial of [0, '00000', -1, 100_000, 1.5, '12A', '']) {
    assert.throws(() => createStaffSignInId('AKT', 'A', serial), /Serial/u);
  }
  assert.throws(() => createStaffSignInId('AKT', 'A', 1, '12'), /numeric character/u);
  assert.throws(() => createStaffSignInId('AKT', 'A', 1, '7'), /does not match/u);
});

test('supports serial namespace boundaries without allocating serials', () => {
  assert.equal(createStaffSignInId('AKT', 'Z', 1).slice(4, 9), '00001');
  assert.equal(createStaffSignInId('AKT', 'Z', 99_999).slice(4, 9), '99999');
});

test('calculates the approved MOD-10 digit with A-Z mapped to 1-26', () => {
  assert.equal(calculateStaffSignInCheckDigit('AKTA00001'), '4');
  assert.equal(createStaffSignInIdWithCheckDigit('AKT', 'A', 1), 'AKTA000014');
  assert.equal(createStaffSignInId('AKT', 'A', 1), 'AKTA000014');
  assert.equal(isStaffSignInCheckDigitValid('AKTA000014'), true);
});

test('rejects a changed check digit', () => {
  assert.equal(isStaffSignInCheckDigitValid('AKTA000015'), false);
  assert.equal(isStaffSignInCheckDigitValid('AKTA000017'), false);
});

test('rejects invalid check-digit payload lengths and characters', () => {
  for (const payload of ['', 'AKTA0000', 'AKTA000001', 'AKT-00001', 'AKT100001']) {
    assert.throws(() => calculateStaffSignInCheckDigit(payload), /exactly 9 characters/u);
  }
});
