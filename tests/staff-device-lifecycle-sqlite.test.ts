import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { generateKeyPairSync } from "node:crypto";
import test from "node:test";
import {
  StaffDeviceLifecycleError,
  StaffDeviceLifecycleSqliteRepository,
  signStaffDeviceLifecycleProof,
} from "../server/staff-device-lifecycle-sqlite.ts";

const migration = fs.readFileSync(
  path.join(process.cwd(), "db/staff-signin/006_staff_device_registry_sqlite.sql"), "utf8",
);
const actor = { staffId: "stf_owner_001", reason: "Approved device registration for store operations." };
const baseTime = 1_800_000_000_000;

function keyPair() {
  const pair = generateKeyPairSync("ed25519");
  return {
    privateKey: pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    publicKey: pair.publicKey.export({ type: "spki", format: "der" }).toString("base64"),
  };
}

function setup() {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec(migration);
  return { db, repository: new StaffDeviceLifecycleSqliteRepository(db) };
}

function issue(repository: StaffDeviceLifecycleSqliteRepository, input: {
  tenantId?: string; deviceId?: string; operation: "register" | "rotate_old" | "rotate_new";
  requestId: string; key: ReturnType<typeof keyPair>; at?: number;
}) {
  const payload = repository.issueChallenge({
    tenantId: input.tenantId ?? "tenant-a",
    deviceId: input.deviceId ?? "device-installation-001",
    operation: input.operation,
    requestId: input.requestId,
    publicKeySpkiBase64: input.key.publicKey,
    issuedAtMs: input.at ?? baseTime,
  });
  return { payload, proof: signStaffDeviceLifecycleProof(payload, input.key.privateKey) };
}

function registerOne(repository: StaffDeviceLifecycleSqliteRepository, deviceId = "device-installation-001") {
  const key = keyPair();
  const challenge = issue(repository, { deviceId, operation: "register", requestId: "register-001", key });
  const result = repository.register({
    challengeId: challenge.payload.challengeId, proof: challenge.proof,
    publicKeySpkiBase64: key.publicKey, actor, nowMs: baseTime + 1,
  });
  return { key, challenge, result };
}

test("registers an Ed25519 device and persists only public key material", () => {
  const { db, repository } = setup();
  try {
    const { key, result } = registerOne(repository);
    assert.equal(result.status, "active");
    assert.equal(result.activeKeyVersion, 1);
    assert.ok(result.activeKeyFingerprint);
    const stored = repository.getActiveKey("tenant-a", result.deviceId);
    assert.ok(stored);
    assert.equal(stored.publicKeySpkiBase64, key.publicKey);
    assert.equal(stored.status, "active");
    const serialized = JSON.stringify(stored);
    assert.equal(serialized.includes(key.privateKey), false);
    const audit = db.prepare("SELECT operation, actor_staff_id, reason FROM staff_device_audit_events").get() as Record<string, unknown>;
    assert.equal(audit.operation, "register");
    assert.equal(audit.actor_staff_id, actor.staffId);
  } finally { db.close(); }
});

test("registration exact retry is idempotent but changed key/request binding is rejected", () => {
  const { db, repository } = setup();
  try {
    const { key, challenge, result } = registerOne(repository);
    const retry = repository.register({
      challengeId: challenge.payload.challengeId, proof: challenge.proof,
      publicKeySpkiBase64: key.publicKey, actor, nowMs: baseTime + 2,
    });
    assert.deepEqual(retry, result);
    const anotherKey = keyPair();
    assert.throws(() => repository.register({
      challengeId: challenge.payload.challengeId, proof: challenge.proof,
      publicKeySpkiBase64: anotherKey.publicKey, actor, nowMs: baseTime + 2,
    }), (error: unknown) => error instanceof StaffDeviceLifecycleError && error.code === "PROOF_INVALID");
    const count = db.prepare("SELECT COUNT(*) AS count FROM staff_device_audit_events").get() as { count: number };
    assert.equal(count.count, 1);
  } finally { db.close(); }
});

test("registration rejects invalid public keys, mismatched signatures, expired and replayed challenges", () => {
  const { db, repository } = setup();
  try {
    assert.throws(() => repository.issueChallenge({
      tenantId: "tenant-a", deviceId: "device-bad", operation: "register",
      requestId: "bad-key", publicKeySpkiBase64: "not-a-public-key", issuedAtMs: baseTime,
    }), (error: unknown) => error instanceof StaffDeviceLifecycleError && error.code === "INVALID_INPUT");

    const key = keyPair();
    const wrong = keyPair();
    const challenge = issue(repository, { operation: "register", requestId: "register-expired", key });
    assert.throws(() => repository.register({
      challengeId: challenge.payload.challengeId,
      proof: signStaffDeviceLifecycleProof(challenge.payload, wrong.privateKey),
      publicKeySpkiBase64: key.publicKey, actor, nowMs: baseTime + 1,
    }), (error: unknown) => error instanceof StaffDeviceLifecycleError && error.code === "PROOF_INVALID");
    assert.throws(() => repository.register({
      challengeId: challenge.payload.challengeId, proof: challenge.proof,
      publicKeySpkiBase64: key.publicKey, actor, nowMs: baseTime + 60_001,
    }), (error: unknown) => error instanceof StaffDeviceLifecycleError && error.code === "PROOF_INVALID");
    const success = repository.register({
      challengeId: challenge.payload.challengeId, proof: challenge.proof,
      publicKeySpkiBase64: key.publicKey, actor, nowMs: baseTime + 2,
    });
    assert.equal(success.status, "active");
    db.prepare("DELETE FROM staff_device_lifecycle_requests WHERE tenant_id = ? AND device_id = ? AND operation = 'register' AND request_id = ?")
      .run(challenge.payload.tenantId, challenge.payload.deviceId, challenge.payload.requestId);
    assert.throws(() => repository.register({
      challengeId: challenge.payload.challengeId, proof: challenge.proof,
      publicKeySpkiBase64: key.publicKey, actor, nowMs: baseTime + 3,
    }), (error: unknown) => error instanceof StaffDeviceLifecycleError && error.code === "CHALLENGE_INVALID");
  } finally { db.close(); }
});

test("registration challenge cannot be claimed by another tenant or device", () => {
  const { db, repository } = setup();
  try {
    const key = keyPair();
    const challenge = issue(repository, { tenantId: "tenant-a", deviceId: "device-a", operation: "register", requestId: "register-tenant", key });
    const tampered = { ...challenge.proof, payload: { ...challenge.proof.payload, tenantId: "tenant-b" } };
    assert.throws(() => repository.register({
      challengeId: challenge.payload.challengeId, proof: tampered,
      publicKeySpkiBase64: key.publicKey, actor, nowMs: baseTime + 1,
    }), (error: unknown) => error instanceof StaffDeviceLifecycleError && error.code === "PROOF_INVALID");
    assert.equal(repository.getActiveKey("tenant-b", "device-a"), null);
  } finally { db.close(); }
});

test("key rotation requires both old and new key proofs and preserves key history", () => {
  const { db, repository } = setup();
  try {
    const first = registerOne(repository);
    const next = keyPair();
    const oldChallenge = issue(repository, {
      deviceId: first.result.deviceId, operation: "rotate_old",
      requestId: "rotate-001", key: first.key, at: baseTime + 10,
    });
    const newChallenge = issue(repository, {
      deviceId: first.result.deviceId, operation: "rotate_new",
      requestId: "rotate-001", key: next, at: baseTime + 10,
    });
    const rotated = repository.rotateKey({
      tenantId: "tenant-a", deviceId: first.result.deviceId, requestId: "rotate-001",
      oldChallengeId: oldChallenge.payload.challengeId, oldProof: oldChallenge.proof,
      newChallengeId: newChallenge.payload.challengeId, newProof: newChallenge.proof,
      newPublicKeySpkiBase64: next.publicKey, actor, nowMs: baseTime + 11,
    });
    assert.equal(rotated.activeKeyVersion, 2);
    assert.equal(rotated.activeKeyFingerprint, newChallenge.payload.keyFingerprint);
    const old = db.prepare("SELECT status, revoked_at_ms FROM staff_device_keys WHERE key_fingerprint = ?")
      .get(first.result.activeKeyFingerprint) as { status: string; revoked_at_ms: number };
    assert.equal(old.status, "revoked");
    assert.equal(old.revoked_at_ms, baseTime + 11);
    assert.equal(repository.getActiveKey("tenant-a", first.result.deviceId)?.fingerprint, rotated.activeKeyFingerprint);
    const history = db.prepare("SELECT COUNT(*) AS count FROM staff_device_keys").get() as { count: number };
    assert.equal(history.count, 2);
  } finally { db.close(); }
});

test("failed rotation rolls back old-key revocation, new key insert, challenge consumption and audit", () => {
  const { db, repository } = setup();
  try {
    const first = registerOne(repository);
    const next = keyPair();
    const oldChallenge = issue(repository, { deviceId: first.result.deviceId, operation: "rotate_old", requestId: "rotate-rollback", key: first.key, at: baseTime + 10 });
    const newChallenge = issue(repository, { deviceId: first.result.deviceId, operation: "rotate_new", requestId: "rotate-rollback", key: next, at: baseTime + 10 });
    const consumedBefore = db.prepare("SELECT COUNT(*) AS count FROM staff_device_lifecycle_challenges WHERE consumed_at_ms IS NOT NULL").get() as { count: number };
    db.exec("CREATE TRIGGER reject_device_audit BEFORE INSERT ON staff_device_audit_events WHEN NEW.operation = 'rotate' BEGIN SELECT RAISE(ABORT, 'forced audit failure'); END;");
    assert.throws(() => repository.rotateKey({
      tenantId: "tenant-a", deviceId: first.result.deviceId, requestId: "rotate-rollback",
      oldChallengeId: oldChallenge.payload.challengeId, oldProof: oldChallenge.proof,
      newChallengeId: newChallenge.payload.challengeId, newProof: newChallenge.proof,
      newPublicKeySpkiBase64: next.publicKey, actor, nowMs: baseTime + 11,
    }), /forced audit failure/u);
    assert.equal(repository.getActiveKey("tenant-a", first.result.deviceId)?.fingerprint, first.result.activeKeyFingerprint);
    const revoked = db.prepare("SELECT COUNT(*) AS count FROM staff_device_keys WHERE status = 'revoked'").get() as { count: number };
    assert.equal(revoked.count, 0);
    const consumed = db.prepare("SELECT COUNT(*) AS count FROM staff_device_lifecycle_challenges WHERE consumed_at_ms IS NOT NULL").get() as { count: number };
    assert.equal(consumed.count, consumedBefore.count);
    db.exec("DROP TRIGGER reject_device_audit;");
    const retry = repository.rotateKey({
      tenantId: "tenant-a", deviceId: first.result.deviceId, requestId: "rotate-rollback",
      oldChallengeId: oldChallenge.payload.challengeId, oldProof: oldChallenge.proof,
      newChallengeId: newChallenge.payload.challengeId, newProof: newChallenge.proof,
      newPublicKeySpkiBase64: next.publicKey, actor, nowMs: baseTime + 11,
    });
    assert.equal(retry.activeKeyVersion, 2);
  } finally { db.close(); }
});

test("revocation is permanent, idempotent, tenant-scoped and blocks active-key lookup", () => {
  const { db, repository } = setup();
  try {
    const first = registerOne(repository);
    const revoked = repository.revoke({
      tenantId: "tenant-a", deviceId: first.result.deviceId, requestId: "revoke-001",
      actor, nowMs: baseTime + 20,
    });
    assert.equal(revoked.status, "revoked");
    assert.equal(repository.getActiveKey("tenant-a", first.result.deviceId), null);
    const retry = repository.revoke({
      tenantId: "tenant-a", deviceId: first.result.deviceId, requestId: "revoke-001",
      actor, nowMs: baseTime + 21,
    });
    assert.deepEqual(retry, revoked);
    assert.throws(() => repository.issueChallenge({
      tenantId: "tenant-a", deviceId: first.result.deviceId, operation: "rotate_old",
      requestId: "rotate-after-revoke", publicKeySpkiBase64: first.key.publicKey, issuedAtMs: baseTime + 30,
    }), (error: unknown) => error instanceof StaffDeviceLifecycleError && error.code === "DEVICE_REVOKED");
    assert.throws(() => db.prepare("DELETE FROM staff_devices WHERE device_id = ?").run(first.result.deviceId), /permanent/u);
    assert.throws(() => db.prepare("DELETE FROM staff_device_keys WHERE key_fingerprint = ?").run(first.result.activeKeyFingerprint), /permanent/u);
    const audit = db.prepare("SELECT COUNT(*) AS count FROM staff_device_audit_events").get() as { count: number };
    assert.equal(audit.count, 2);
  } finally { db.close(); }
});

test("reusing a rotation request ID with another new key is rejected", () => {
  const { db, repository } = setup();
  try {
    const first = registerOne(repository);
    const next = keyPair();
    const oldChallenge = issue(repository, { deviceId: first.result.deviceId, operation: "rotate_old", requestId: "rotate-conflict", key: first.key, at: baseTime + 10 });
    const newChallenge = issue(repository, { deviceId: first.result.deviceId, operation: "rotate_new", requestId: "rotate-conflict", key: next, at: baseTime + 10 });
    repository.rotateKey({
      tenantId: "tenant-a", deviceId: first.result.deviceId, requestId: "rotate-conflict",
      oldChallengeId: oldChallenge.payload.challengeId, oldProof: oldChallenge.proof,
      newChallengeId: newChallenge.payload.challengeId, newProof: newChallenge.proof,
      newPublicKeySpkiBase64: next.publicKey, actor, nowMs: baseTime + 11,
    });
    const exactRetry = repository.rotateKey({
      tenantId: "tenant-a", deviceId: first.result.deviceId, requestId: "rotate-conflict",
      oldChallengeId: oldChallenge.payload.challengeId, oldProof: oldChallenge.proof,
      newChallengeId: newChallenge.payload.challengeId, newProof: newChallenge.proof,
      newPublicKeySpkiBase64: next.publicKey, actor, nowMs: baseTime + 12,
    });
    assert.equal(exactRetry.activeKeyFingerprint, newChallenge.payload.keyFingerprint);
    const another = keyPair();
    const newRetryChallenge = issue(repository, { deviceId: first.result.deviceId, operation: "rotate_new", requestId: "rotate-conflict", key: another, at: baseTime + 12 });
    assert.throws(() => repository.rotateKey({
      tenantId: "tenant-a", deviceId: first.result.deviceId, requestId: "rotate-conflict",
      oldChallengeId: oldChallenge.payload.challengeId, oldProof: oldChallenge.proof,
      newChallengeId: newRetryChallenge.payload.challengeId, newProof: newRetryChallenge.proof,
      newPublicKeySpkiBase64: another.publicKey, actor, nowMs: baseTime + 13,
    }), (error: unknown) => error instanceof StaffDeviceLifecycleError && error.code === "REQUEST_CONFLICT");
  } finally { db.close(); }
});
