import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assertOpfsWorkerSupported,
  getOpfsCapabilityFailure,
  inspectOpfsWorkerCapabilities,
  requireDurableOfflineStorage,
} from '../src/lib/opfs-worker-capabilities.ts';

const supported = {
  isSecureContext: true,
  Worker: class Worker {},
  crossOriginIsolated: true,
  storage: { getDirectory: () => Promise.resolve({}) },
};

test('detects a supported secure isolated OPFS worker environment', () => {
  const capabilities = inspectOpfsWorkerCapabilities(supported);
  assert.equal(getOpfsCapabilityFailure(capabilities), null);
  assert.doesNotThrow(() => assertOpfsWorkerSupported(supported));
});

test('fails closed when OPFS is unavailable', () => {
  const environment = { ...supported, storage: {} };
  assert.equal(getOpfsCapabilityFailure(inspectOpfsWorkerCapabilities(environment)), 'opfs_unavailable');
  assert.throws(() => assertOpfsWorkerSupported(environment), /opfs_unavailable/u);
});

test('fails closed when cross-origin isolation is missing', () => {
  const environment = { ...supported, crossOriginIsolated: false };
  assert.equal(getOpfsCapabilityFailure(inspectOpfsWorkerCapabilities(environment)), 'cross_origin_isolation_required');
});

test('does not invoke a volatile fallback when durable storage is unavailable', () => {
  let opened = false;
  assert.throws(() => requireDurableOfflineStorage(
    { secureContext: true, workerAvailable: true, opfsAvailable: false, crossOriginIsolated: true },
    () => { opened = true; return {}; },
  ), /Durable offline storage is unavailable/u);
  assert.equal(opened, false);
});

test('opens durable storage only after all capability checks pass', () => {
  const value = { durable: true };
  assert.equal(requireDurableOfflineStorage(
    { secureContext: true, workerAvailable: true, opfsAvailable: true, crossOriginIsolated: true },
    () => value,
  ), value);
});
