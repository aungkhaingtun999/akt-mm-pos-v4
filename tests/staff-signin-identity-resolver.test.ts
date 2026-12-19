import assert from 'node:assert/strict';
import test from 'node:test';

import {
  resolveStaffLoginCandidates,
  type StaffLoginIdentityRecord,
  type StaffSignInIdentityMapping,
} from '../server/staff-signin-identity-resolver.ts';

function fixtures() {
  const staff: StaffLoginIdentityRecord[] = [
    {
      id: 'stf_original_001',
      tenantId: 'tenant-a',
      email: 'cashier@example.test',
      active: true,
      passwordHash: '$argon2id$synthetic-existing-hash-A',
    },
    {
      id: 'stf_original_002',
      tenantId: 'tenant-b',
      email: 'cashier@example.test',
      active: true,
      passwordHash: '$argon2id$synthetic-existing-hash-B',
    },
    {
      id: 'stf_original_003',
      tenantId: 'tenant-a',
      email: 'disabled@example.test',
      active: false,
      passwordHash: '$argon2id$synthetic-existing-hash-C',
    },
  ];
  const mappings: StaffSignInIdentityMapping[] = [
    {
      signInId: 'AKTA000014',
      tenantId: 'tenant-a',
      staffId: 'stf_original_001',
      status: 'active',
    },
    {
      signInId: 'AKTB000021',
      tenantId: 'tenant-b',
      staffId: 'stf_original_002',
      status: 'active',
    },
    {
      signInId: 'AKTC000038',
      tenantId: 'tenant-a',
      staffId: 'stf_original_003',
      status: 'active',
    },
  ];
  return { staff, mappings };
}

test('email and Sign-In ID resolve to the exact same existing internal staff identity', () => {
  const { staff, mappings } = fixtures();
  const byEmail = resolveStaffLoginCandidates({
    staff,
    mappings,
    identifier: ' CASHIER@EXAMPLE.TEST ',
    tenantId: 'tenant-a',
  });
  const bySignInId = resolveStaffLoginCandidates({
    staff,
    mappings,
    identifier: 'akta000017',
    tenantId: 'tenant-a',
  });

  assert.equal(byEmail.length, 1);
  assert.equal(bySignInId.length, 1);
  assert.equal(byEmail[0], staff[0]);
  assert.equal(bySignInId[0], staff[0]);
  assert.equal(byEmail[0].id, 'stf_original_001');
  assert.equal(bySignInId[0].id, 'stf_original_001');
});

test('tenant scope prevents an otherwise matching email or Sign-In ID crossing tenants', () => {
  const { staff, mappings } = fixtures();
  assert.deepEqual(resolveStaffLoginCandidates({
    staff, mappings, identifier: 'cashier@example.test', tenantId: 'tenant-c',
  }), []);
  assert.deepEqual(resolveStaffLoginCandidates({
    staff, mappings, identifier: 'AKTA000014', tenantId: 'tenant-b',
  }), []);
});

test('duplicate Sign-In ID mappings fail closed instead of choosing an arbitrary account', () => {
  const { staff, mappings } = fixtures();
  const duplicate = [...mappings, {
    signInId: 'AKTA000014',
    tenantId: 'tenant-a',
    staffId: 'stf_original_003',
    status: 'active' as const,
  }];
  assert.deepEqual(resolveStaffLoginCandidates({
    staff, mappings: duplicate, identifier: 'AKTA000014',
  }), []);
});

test('mapping with a missing staff record or mismatched tenant fails closed', () => {
  const { staff, mappings } = fixtures();
  const orphaned = [{
    signInId: 'AKTD000045',
    tenantId: 'tenant-a',
    staffId: 'stf_missing',
    status: 'active' as const,
  }];
  const mismatched = [{
    signInId: 'AKTE000052',
    tenantId: 'tenant-b',
    staffId: 'stf_original_001',
    status: 'active' as const,
  }];
  assert.deepEqual(resolveStaffLoginCandidates({
    staff, mappings: orphaned, identifier: 'AKTD000045',
  }), []);
  assert.deepEqual(resolveStaffLoginCandidates({
    staff, mappings: mismatched, identifier: 'AKTE000052',
  }), []);
});

test('revoked Sign-In ID mappings cannot resolve a staff account', () => {
  const { staff, mappings } = fixtures();
  const revoked = mappings.map((mapping) => ({
    ...mapping,
    status: mapping.signInId === 'AKTA000014' ? 'revoked' as const : mapping.status,
  }));
  assert.deepEqual(resolveStaffLoginCandidates({
    staff, mappings: revoked, identifier: 'AKTA000014',
  }), []);
});

test('disabled staff still resolves to its original identity so the existing active-account guard can reject login', () => {
  const { staff, mappings } = fixtures();
  const result = resolveStaffLoginCandidates({
    staff, mappings, identifier: 'AKTC000038', tenantId: 'tenant-a',
  });
  assert.equal(result.length, 1);
  assert.equal(result[0].id, 'stf_original_003');
  assert.equal(result[0].active, false);
});

test('malformed ID-like strings do not fall through to email lookup', () => {
  const { staff, mappings } = fixtures();
  for (const identifier of ['AKTA00001', 'AKTA000017X', 'AKT-000017', '1234567890']) {
    assert.deepEqual(resolveStaffLoginCandidates({
      staff, mappings, identifier,
    }), []);
  }
});

test('resolution does not mutate staff IDs, password hashes, or identity mapping fixtures', () => {
  const { staff, mappings } = fixtures();
  const staffBefore = structuredClone(staff);
  const mappingsBefore = structuredClone(mappings);

  resolveStaffLoginCandidates({
    staff, mappings, identifier: 'AKTA000014', tenantId: 'tenant-a',
  });
  resolveStaffLoginCandidates({
    staff, mappings, identifier: 'cashier@example.test', tenantId: 'tenant-a',
  });

  assert.deepEqual(staff, staffBefore);
  assert.deepEqual(mappings, mappingsBefore);
  assert.equal(staff[0].id, 'stf_original_001');
  assert.equal(staff[0].passwordHash, '$argon2id$synthetic-existing-hash-A');
});


test('structurally valid IDs with an invalid MOD-10 digit never resolve', () => {
  const { staff, mappings } = fixtures();
  assert.deepEqual(resolveStaffLoginCandidates({
    staff, mappings, identifier: 'AKTA000017', tenantId: 'tenant-a',
  }), []);
});
