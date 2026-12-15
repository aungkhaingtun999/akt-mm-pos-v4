import assert from 'node:assert/strict';
import test from 'node:test';
import { jsonColumn, mmkToMinorUnits, percentToBasisPoints, quantityToText } from '../server/sqlite/json-migration-values.ts';

test('MMK converts to integer minor units using decimal half-up rounding', () => {
  assert.equal(mmkToMinorUnits(511.875), 51188);
  assert.equal(mmkToMinorUnits('511.874'), 51187);
  assert.equal(mmkToMinorUnits('0.005'), 1);
  assert.equal(mmkToMinorUnits('-1.235'), -124);
  assert.equal(mmkToMinorUnits('75000'), 7500000);
});

test('money conversion rejects non-finite, exponent and unsafe integer inputs', () => {
  assert.throws(() => mmkToMinorUnits(Number.NaN), /finite number/u);
  assert.throws(() => mmkToMinorUnits('1e-7'), /plain decimal/u);
  assert.throws(() => mmkToMinorUnits('90071992547409.92'), /safe integer range/u);
});

test('percentage converts to basis points exactly', () => {
  assert.equal(percentToBasisPoints(5), 500);
  assert.equal(percentToBasisPoints('5.25'), 525);
  assert.throws(() => percentToBasisPoints('5.251'), /two decimal places/u);
});

test('quantities remain canonical decimal text and never pass through SQLite REAL', () => {
  assert.equal(quantityToText(1), '1');
  assert.equal(quantityToText(1.2500), '1.25');
  assert.equal(quantityToText('0.5000'), '0.5');
  assert.equal(quantityToText('-2.000'), '-2');
  assert.throws(() => quantityToText('1e-7'), /plain decimal/u);
});

test('JSON column encoding rejects undefined and circular values', () => {
  assert.equal(jsonColumn({ ok: true }), '{"ok":true}');
  assert.throws(() => jsonColumn(undefined), /not JSON serializable/u);
  const circular: { self?: unknown } = {};
  circular.self = circular;
  assert.throws(() => jsonColumn(circular), /not JSON serializable/u);
});

test('MMK half-up rounding boundaries and maximum safe minor-unit value are exact', () => {
  assert.equal(mmkToMinorUnits('0.0049'), 0);
  assert.equal(mmkToMinorUnits('0.0050'), 1);
  assert.equal(mmkToMinorUnits('0.0051'), 1);
  assert.equal(mmkToMinorUnits('1.0049'), 100);
  assert.equal(mmkToMinorUnits('1.0050'), 101);
  assert.equal(mmkToMinorUnits('1.0051'), 101);
  assert.equal(mmkToMinorUnits('-0.0050'), -1);
  assert.equal(mmkToMinorUnits('90071992547409.91'), Number.MAX_SAFE_INTEGER);
  assert.throws(() => mmkToMinorUnits('90071992547409.92'), /safe integer range/u);
});

test('quantity canonicalization preserves large decimal strings without numeric coercion', () => {
  assert.equal(quantityToText('12345678901234567890.0001000'), '12345678901234567890.0001');
  assert.equal(quantityToText('0.00000000000000000001'), '0.00000000000000000001');
});
