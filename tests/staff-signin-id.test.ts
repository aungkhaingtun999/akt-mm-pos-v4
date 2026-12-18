import assert from 'node:assert/strict';
import test from 'node:test';

import {
  calculateStaffSignInIdCheckDigit,
  createStaffSignInId,
  isValidStaffSignInId,
  normalizeStaffSignInId,
} from '../server/staff-signin-id.ts';

test('creates a 10-character ID with five-digit zero-padded serial and numeric check digit', () => {
  const id = createStaffSignInId('AKT', 'A', 1);
  assert.equal(id, 'AKTA000014');
  assert.equal(id.length, 10);
  assert.match(id, /^[A-Z]{4}[0-9]{6}$/u);
});

test('uses the approved alternating 2,1 MOD-10 weights and A=1 through Z=26', () => {
  assert.equal(calculateStaffSignInIdCheckDigit('AKTA00001'), '4');
  assert.equal(calculateStaffSignInIdCheckDigit('ABCX00001'), '4');
  assert.equal(calculateStaffSignInIdCheckDigit('KYTA12345'), '8');
});

test('normalizes lowercase IDs and surrounding whitespace', () => {
  const id = createStaffSignInId('akt', 'a', '42');
  assert.equal(normalizeStaffSignInId(`  ${id.toLowerCase()}  `), id);
  assert.equal(isValidStaffSignInId(id.toLowerCase()), true);
});

test('rejects a changed check digit and malformed values', () => {
  const id = createStaffSignInId('AKT', 'A', 1);
  const wrongDigit = id.slice(0, 9) + (id[9] === '9' ? '0' : String(Number(id[9]) + 1));
  for (const value of [wrongDigit, '', 'AKTA00001', 'AKT-000014', 'AKT1000014', null, 123]) {
    assert.equal(normalizeStaffSignInId(value), null);
    assert.equal(isValidStaffSignInId(value), false);
  }
});

test('rejects invalid prefix, discriminator, and serial inputs', () => {
  assert.throws(() => createStaffSignInId('AK', 'A', 1), /3 letters/u);
  assert.throws(() => createStaffSignInId('AKT1', 'A', 1), /3 letters/u);
  assert.throws(() => createStaffSignInId('AKT', 'AA', 1), /1 letter/u);
  assert.throws(() => createStaffSignInId('AKT', '1', 1), /1 letter/u);
  for (const serial of [0, '00000', -1, 100_000, 1.5, '12A', '']) {
    assert.throws(() => createStaffSignInId('AKT', 'A', serial), /Serial/u);
  }
});

test('supports the serial namespace boundaries without allocating serials', () => {
  assert.equal(createStaffSignInId('AKT', 'Z', 1).slice(4, 9), '00001');
  assert.equal(createStaffSignInId('AKT', 'Z', 99_999).slice(4, 9), '99999');
});
