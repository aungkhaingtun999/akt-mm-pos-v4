import {
  createHash,
  createPublicKey,
  createPrivateKey,
  randomBytes,
  randomUUID,
  sign as cryptoSign,
  verify as cryptoVerify,
} from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

export type StaffDeviceLifecycleOperation = "register" | "rotate_old" | "rotate_new";
export type StaffDeviceStatus = "active" | "revoked";

export interface StaffDeviceLifecycleChallenge {
  challengeId: string;
  nonce: string;
  tenantId: string;
  deviceId: string;
  operation: StaffDeviceLifecycleOperation;
  requestId: string;
  keyFingerprint: string;
  issuedAtMs: number;
  expiresAtMs: number;
}

export interface SignedStaffDeviceLifecycleProof {
  payload: StaffDeviceLifecycleChallenge;
  signature: string;
}

export interface StaffDeviceKeyRecord {
  fingerprint: string;
  tenantId: string;
  deviceId: string;
  keyVersion: number;
  publicKeySpkiBase64: string;
  status: StaffDeviceStatus;
  createdAtMs: number;
  revokedAtMs: number | null;
}

export interface StaffDeviceRecord {
  deviceId: string;
  tenantId: string;
  status: StaffDeviceStatus;
  createdAtMs: number;
  revokedAtMs: number | null;
  activeKeyFingerprint: string;
  activeKeyVersion: number;
}

export interface StaffDeviceActor {
  staffId: string;
  reason: string;
}

export type StaffDeviceLifecycleErrorCode =
  | "INVALID_INPUT" | "DEVICE_ALREADY_EXISTS" | "DEVICE_NOT_FOUND"
  | "DEVICE_REVOKED" | "KEY_NOT_ACTIVE" | "KEY_ALREADY_USED"
  | "CHALLENGE_INVALID" | "PROOF_INVALID" | "REQUEST_CONFLICT";

export class StaffDeviceLifecycleError extends Error {
  readonly code: StaffDeviceLifecycleErrorCode;
  constructor(code: StaffDeviceLifecycleErrorCode, message: string) {
    super(message);
    this.name = "StaffDeviceLifecycleError";
    this.code = code;
  }
}

const FINGERPRINT_RE = /^[a-f0-9]{64}$/u;
const NONCE_RE = /^[A-Za-z0-9_-]{32,128}$/u;
const MAX_CHALLENGE_TTL_MS = 5 * 60 * 1000;

function requiredText(value: unknown, field: string, max = 256): string {
  if (typeof value !== "string" || !value.trim() || value.length > max
    || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw new StaffDeviceLifecycleError("INVALID_INPUT", `Invalid ${field}.`);
  }
  return value.trim();
}

function validateActor(actor: StaffDeviceActor): { staffId: string; reason: string } {
  const staffId = requiredText(actor?.staffId, "actor staff ID");
  const reason = requiredText(actor?.reason, "audit reason", 500);
  if (reason.length < 10) {
    throw new StaffDeviceLifecycleError("INVALID_INPUT", "Audit reason must contain at least 10 characters.");
  }
  return { staffId, reason };
}

function sha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function parseEd25519PublicKey(spkiBase64: string): { der: Buffer; fingerprint: string } {
  let der: Buffer;
  try {
    der = Buffer.from(spkiBase64, "base64");
    if (!der.length || der.toString("base64") !== spkiBase64) throw new Error("non-canonical");
    const key = createPublicKey({ key: der, type: "spki", format: "der" });
    if (key.asymmetricKeyType !== "ed25519") throw new Error("not-ed25519");
    const canonicalDer = key.export({ type: "spki", format: "der" }) as Buffer;
    return { der: canonicalDer, fingerprint: sha256(canonicalDer) };
  } catch {
    throw new StaffDeviceLifecycleError("INVALID_INPUT", "A valid canonical Ed25519 SPKI public key is required.");
  }
}

function canonicalProofPayload(payload: StaffDeviceLifecycleChallenge): Buffer {
  return Buffer.from(JSON.stringify([
    1, payload.challengeId, payload.nonce, payload.tenantId, payload.deviceId,
    payload.operation, payload.requestId, payload.keyFingerprint,
    payload.issuedAtMs, payload.expiresAtMs,
  ]), "utf8");
}

export function signStaffDeviceLifecycleProof(
  payload: StaffDeviceLifecycleChallenge,
  privateKeyPem: string | Buffer,
): SignedStaffDeviceLifecycleProof {
  const key = createPrivateKey(privateKeyPem);
  if (key.asymmetricKeyType !== "ed25519") throw new TypeError("Device proof key must use Ed25519.");
  return {
    payload: { ...payload },
    signature: cryptoSign(null, canonicalProofPayload(payload), key).toString("base64url"),
  };
}

function verifyProof(
  proof: SignedStaffDeviceLifecycleProof,
  publicKeyDer: Buffer,
  expected: StaffDeviceLifecycleChallenge,
  nowMs: number,
): boolean {
  try {
    if (!proof || !proof.payload || typeof proof.signature !== "string"
      || !/^[A-Za-z0-9_-]{80,100}$/u.test(proof.signature)) return false;
    const actual = proof.payload;
    if (JSON.stringify(canonicalProofPayload(actual)) !== JSON.stringify(canonicalProofPayload(expected))) return false;
    if (!Number.isSafeInteger(nowMs) || nowMs < expected.issuedAtMs || nowMs >= expected.expiresAtMs) return false;
    const key = createPublicKey({ key: publicKeyDer, type: "spki", format: "der" });
    if (key.asymmetricKeyType !== "ed25519") return false;
    const signature = Buffer.from(proof.signature, "base64url");
    if (signature.toString("base64url") !== proof.signature) return false;
    return cryptoVerify(null, canonicalProofPayload(expected), key, signature);
  } catch {
    return false;
  }
}

function inTransaction<T>(db: DatabaseSync, callback: () => T): T {
  db.exec("BEGIN IMMEDIATE;");
  try {
    const value = callback();
    db.exec("COMMIT;");
    return value;
  } catch (error) {
    try { db.exec("ROLLBACK;"); } catch { /* retain original failure */ }
    throw error;
  }
}

function mapKey(row: Record<string, unknown>): StaffDeviceKeyRecord {
  return {
    fingerprint: String(row.key_fingerprint),
    tenantId: String(row.tenant_id),
    deviceId: String(row.device_id),
    keyVersion: Number(row.key_version),
    publicKeySpkiBase64: String(row.public_key_spki_base64),
    status: row.status as StaffDeviceStatus,
    createdAtMs: Number(row.created_at_ms),
    revokedAtMs: row.revoked_at_ms === null ? null : Number(row.revoked_at_ms),
  };
}

function mapDevice(row: Record<string, unknown>, key: Record<string, unknown>): StaffDeviceRecord {
  return {
    deviceId: String(row.device_id),
    tenantId: String(row.tenant_id),
    status: row.status as StaffDeviceStatus,
    createdAtMs: Number(row.created_at_ms),
    revokedAtMs: row.revoked_at_ms === null ? null : Number(row.revoked_at_ms),
    activeKeyFingerprint: String(key.key_fingerprint),
    activeKeyVersion: Number(key.key_version),
  };
}

function validateChallengeRow(row: Record<string, unknown>): StaffDeviceLifecycleChallenge {
  return {
    challengeId: String(row.challenge_id),
    nonce: String(row.nonce),
    tenantId: String(row.tenant_id),
    deviceId: String(row.device_id),
    operation: row.operation as StaffDeviceLifecycleOperation,
    requestId: String(row.request_id),
    keyFingerprint: String(row.key_fingerprint),
    issuedAtMs: Number(row.issued_at_ms),
    expiresAtMs: Number(row.expires_at_ms),
  };
}

function digest(value: unknown): string {
  return sha256(JSON.stringify(value));
}

/**
 * Test-stage SQLite device lifecycle repository. Caller must enforce owner/admin
 * authorization and tenant scope before invoking mutating operations. This
 * repository never creates an HTTP session, signs server leases, or stores
 * device private keys. It is not wired into server.ts.
 */
export class StaffDeviceLifecycleSqliteRepository {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    const fk = db.prepare("PRAGMA foreign_keys").get() as { foreign_keys: number };
    if (fk.foreign_keys !== 1) throw new Error("SQLite foreign key enforcement must be enabled.");
    for (const table of [
      "staff_devices", "staff_device_keys", "staff_device_lifecycle_challenges",
      "staff_device_lifecycle_requests", "staff_device_audit_events",
    ]) {
      const exists = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
      if (!exists) throw new Error(`Required staff device table is missing: ${table}`);
    }
  }

  issueChallenge(input: {
    tenantId: string; deviceId: string; operation: StaffDeviceLifecycleOperation;
    requestId: string; publicKeySpkiBase64: string; issuedAtMs: number; ttlMs?: number;
  }): StaffDeviceLifecycleChallenge {
    const tenantId = requiredText(input.tenantId, "tenant ID");
    const deviceId = requiredText(input.deviceId, "device ID");
    const requestId = requiredText(input.requestId, "request ID");
    const key = parseEd25519PublicKey(input.publicKeySpkiBase64);
    const ttlMs = input.ttlMs ?? 60_000;
    if (!Number.isSafeInteger(input.issuedAtMs) || input.issuedAtMs < 0
      || !Number.isSafeInteger(ttlMs) || ttlMs < 1 || ttlMs > MAX_CHALLENGE_TTL_MS
      || !["register", "rotate_old", "rotate_new"].includes(input.operation)) {
      throw new StaffDeviceLifecycleError("INVALID_INPUT", "Challenge time or operation is invalid.");
    }

    return inTransaction(this.db, () => {
      const device = this.db.prepare("SELECT * FROM staff_devices WHERE tenant_id = ? AND device_id = ?")
        .get(tenantId, deviceId) as Record<string, unknown> | undefined;
      if (input.operation === "register") {
        if (device) throw new StaffDeviceLifecycleError("DEVICE_ALREADY_EXISTS", "Device ID is already registered and cannot be re-registered.");
        const used = this.db.prepare("SELECT key_fingerprint FROM staff_device_keys WHERE key_fingerprint = ?").get(key.fingerprint);
        if (used) throw new StaffDeviceLifecycleError("KEY_ALREADY_USED", "This public key fingerprint has already been used.");
      } else {
        if (!device) throw new StaffDeviceLifecycleError("DEVICE_NOT_FOUND", "Device is not registered in this tenant.");
        if (device.status !== "active") throw new StaffDeviceLifecycleError("DEVICE_REVOKED", "Device is revoked.");
        const activeKey = this.db.prepare("SELECT key_fingerprint FROM staff_device_keys WHERE tenant_id = ? AND device_id = ? AND status = 'active'")
          .get(tenantId, deviceId) as { key_fingerprint: string } | undefined;
        if (!activeKey) throw new StaffDeviceLifecycleError("KEY_NOT_ACTIVE", "Device has no active key.");
        if (input.operation === "rotate_old" && activeKey.key_fingerprint !== key.fingerprint) {
          throw new StaffDeviceLifecycleError("KEY_NOT_ACTIVE", "Old-key challenge must bind to the current active key.");
        }
        if (input.operation === "rotate_new") {
          const used = this.db.prepare("SELECT key_fingerprint FROM staff_device_keys WHERE key_fingerprint = ?").get(key.fingerprint);
          if (used) throw new StaffDeviceLifecycleError("KEY_ALREADY_USED", "New key fingerprint has already been used.");
        }
      }

      const prior = this.db.prepare(`SELECT * FROM staff_device_lifecycle_challenges
        WHERE tenant_id = ? AND device_id = ? AND operation = ? AND request_id = ? AND key_fingerprint = ?`)
        .get(tenantId, deviceId, input.operation, requestId, key.fingerprint) as Record<string, unknown> | undefined;
      if (prior) {
        const challenge = validateChallengeRow(prior);
        if (challenge.issuedAtMs !== input.issuedAtMs || challenge.expiresAtMs !== input.issuedAtMs + ttlMs) {
          throw new StaffDeviceLifecycleError("REQUEST_CONFLICT", "Challenge request ID was reused with different timing.");
        }
        if (challenge.expiresAtMs <= input.issuedAtMs) throw new StaffDeviceLifecycleError("CHALLENGE_INVALID", "Existing challenge has expired.");
        return challenge;
      }

      const challenge: StaffDeviceLifecycleChallenge = {
        challengeId: randomUUID(),
        nonce: randomBytes(32).toString("base64url"),
        tenantId, deviceId, operation: input.operation, requestId,
        keyFingerprint: key.fingerprint,
        issuedAtMs: input.issuedAtMs,
        expiresAtMs: input.issuedAtMs + ttlMs,
      };
      this.db.prepare(`INSERT INTO staff_device_lifecycle_challenges
        (challenge_id, nonce, tenant_id, device_id, operation, request_id, key_fingerprint, issued_at_ms, expires_at_ms, consumed_at_ms)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`)
        .run(challenge.challengeId, challenge.nonce, tenantId, deviceId, input.operation,
          requestId, key.fingerprint, challenge.issuedAtMs, challenge.expiresAtMs);
      return challenge;
    });
  }

  register(input: {
    challengeId: string; proof: SignedStaffDeviceLifecycleProof; publicKeySpkiBase64: string;
    actor: StaffDeviceActor; nowMs: number;
  }): StaffDeviceRecord {
    const actor = validateActor(input.actor);
    const key = parseEd25519PublicKey(input.publicKeySpkiBase64);
    if (!Number.isSafeInteger(input.nowMs) || input.nowMs < 0) throw new StaffDeviceLifecycleError("INVALID_INPUT", "Current time is invalid.");

    return inTransaction(this.db, () => {
      const challengeRow = this.db.prepare("SELECT * FROM staff_device_lifecycle_challenges WHERE challenge_id = ?")
        .get(requiredText(input.challengeId, "challenge ID")) as Record<string, unknown> | undefined;
      if (!challengeRow) throw new StaffDeviceLifecycleError("CHALLENGE_INVALID", "Registration challenge was not found.");
      const challenge = validateChallengeRow(challengeRow);
      if (challenge.operation !== "register" || challenge.keyFingerprint !== key.fingerprint
        || !verifyProof(input.proof, key.der, challenge, input.nowMs)) {
        throw new StaffDeviceLifecycleError("PROOF_INVALID", "Registration proof is invalid.");
      }

      const requestDigest = digest({ tenantId: challenge.tenantId, deviceId: challenge.deviceId, fingerprint: key.fingerprint });
      const existingRequest = this.db.prepare(`SELECT request_digest, result_json FROM staff_device_lifecycle_requests
        WHERE tenant_id = ? AND device_id = ? AND operation = 'register' AND request_id = ?`)
        .get(challenge.tenantId, challenge.deviceId, challenge.requestId) as { request_digest: string; result_json: string } | undefined;
      if (existingRequest) {
        if (existingRequest.request_digest !== requestDigest) throw new StaffDeviceLifecycleError("REQUEST_CONFLICT", "Registration request ID was reused with different content.");
        const result = JSON.parse(existingRequest.result_json) as StaffDeviceRecord;
        return result;
      }

      const consumed = this.consumeChallenge(challenge, input.nowMs);
      if (!consumed) throw new StaffDeviceLifecycleError("CHALLENGE_INVALID", "Registration challenge was expired or already consumed.");

      this.db.prepare("INSERT INTO staff_devices (device_id, tenant_id, status, created_at_ms, revoked_at_ms) VALUES (?, ?, 'active', ?, NULL)")
        .run(challenge.deviceId, challenge.tenantId, input.nowMs);
      this.db.prepare(`INSERT INTO staff_device_keys
        (key_fingerprint, tenant_id, device_id, key_version, public_key_spki_base64, status, created_at_ms, revoked_at_ms)
        VALUES (?, ?, ?, 1, ?, 'active', ?, NULL)`)
        .run(key.fingerprint, challenge.tenantId, challenge.deviceId, key.der.toString("base64"), input.nowMs);
      this.audit(challenge.tenantId, challenge.deviceId, "register", actor.staffId, actor.reason, null, key.fingerprint, input.nowMs);
      const result: StaffDeviceRecord = {
        deviceId: challenge.deviceId, tenantId: challenge.tenantId, status: "active",
        createdAtMs: input.nowMs, revokedAtMs: null,
        activeKeyFingerprint: key.fingerprint, activeKeyVersion: 1,
      };
      this.saveRequest(challenge, "register", requestDigest, result, input.nowMs);
      return result;
    });
  }

  rotateKey(input: {
    tenantId: string; deviceId: string; requestId: string;
    oldChallengeId: string; oldProof: SignedStaffDeviceLifecycleProof;
    newChallengeId: string; newProof: SignedStaffDeviceLifecycleProof;
    newPublicKeySpkiBase64: string; actor: StaffDeviceActor; nowMs: number;
  }): StaffDeviceRecord {
    const actor = validateActor(input.actor);
    const tenantId = requiredText(input.tenantId, "tenant ID");
    const deviceId = requiredText(input.deviceId, "device ID");
    const requestId = requiredText(input.requestId, "request ID");
    const newKey = parseEd25519PublicKey(input.newPublicKeySpkiBase64);
    if (!Number.isSafeInteger(input.nowMs) || input.nowMs < 0) throw new StaffDeviceLifecycleError("INVALID_INPUT", "Current time is invalid.");

    return inTransaction(this.db, () => {
      const device = this.db.prepare("SELECT * FROM staff_devices WHERE tenant_id = ? AND device_id = ?")
        .get(tenantId, deviceId) as Record<string, unknown> | undefined;
      if (!device) throw new StaffDeviceLifecycleError("DEVICE_NOT_FOUND", "Device is not registered in this tenant.");
      if (device.status !== "active") throw new StaffDeviceLifecycleError("DEVICE_REVOKED", "Device is revoked.");

      const oldChallengeRow = this.db.prepare("SELECT * FROM staff_device_lifecycle_challenges WHERE challenge_id = ?")
        .get(requiredText(input.oldChallengeId, "old challenge ID")) as Record<string, unknown> | undefined;
      const newChallengeRow = this.db.prepare("SELECT * FROM staff_device_lifecycle_challenges WHERE challenge_id = ?")
        .get(requiredText(input.newChallengeId, "new challenge ID")) as Record<string, unknown> | undefined;
      if (!oldChallengeRow || !newChallengeRow) throw new StaffDeviceLifecycleError("CHALLENGE_INVALID", "Both key rotation challenges are required.");
      const oldChallenge = validateChallengeRow(oldChallengeRow);
      const newChallenge = validateChallengeRow(newChallengeRow);
      if (oldChallenge.operation !== "rotate_old" || newChallenge.operation !== "rotate_new"
        || oldChallenge.tenantId !== tenantId || newChallenge.tenantId !== tenantId
        || oldChallenge.deviceId !== deviceId || newChallenge.deviceId !== deviceId
        || oldChallenge.requestId !== requestId || newChallenge.requestId !== requestId
        || newChallenge.keyFingerprint !== newKey.fingerprint) {
        throw new StaffDeviceLifecycleError("PROOF_INVALID", "Both key rotation challenges must be bound to this tenant, device, request, and new key.");
      }
      const oldKeyRow = this.db.prepare("SELECT * FROM staff_device_keys WHERE tenant_id = ? AND device_id = ? AND key_fingerprint = ?")
        .get(tenantId, deviceId, oldChallenge.keyFingerprint) as Record<string, unknown> | undefined;
      if (!oldKeyRow) throw new StaffDeviceLifecycleError("KEY_NOT_ACTIVE", "The old device key is not registered.");
      const oldKey = mapKey(oldKeyRow);
      const oldDer = Buffer.from(oldKey.publicKeySpkiBase64, "base64");
      if (!verifyProof(input.oldProof, oldDer, oldChallenge, input.nowMs)
        || !verifyProof(input.newProof, newKey.der, newChallenge, input.nowMs)) {
        throw new StaffDeviceLifecycleError("PROOF_INVALID", "Both old-key and new-key signatures must be valid.");
      }

      const requestDigest = digest({ tenantId, deviceId, requestId, oldFingerprint: oldKey.fingerprint, newFingerprint: newKey.fingerprint });
      const existingRequest = this.db.prepare(`SELECT request_digest, result_json FROM staff_device_lifecycle_requests
        WHERE tenant_id = ? AND device_id = ? AND operation = 'rotate' AND request_id = ?`)
        .get(tenantId, deviceId, requestId) as { request_digest: string; result_json: string } | undefined;
      if (existingRequest) {
        if (existingRequest.request_digest !== requestDigest) throw new StaffDeviceLifecycleError("REQUEST_CONFLICT", "Rotation request ID was reused with different keys.");
        return JSON.parse(existingRequest.result_json) as StaffDeviceRecord;
      }
      if (oldKey.status !== "active" || oldKey.fingerprint !== (this.db.prepare("SELECT key_fingerprint FROM staff_device_keys WHERE tenant_id = ? AND device_id = ? AND status = 'active'")
        .get(tenantId, deviceId) as { key_fingerprint: string } | undefined)?.key_fingerprint) {
        throw new StaffDeviceLifecycleError("KEY_NOT_ACTIVE", "The old key is no longer the active device key.");
      }

      if (!this.consumeChallenge(oldChallenge, input.nowMs) || !this.consumeChallenge(newChallenge, input.nowMs)) {
        throw new StaffDeviceLifecycleError("CHALLENGE_INVALID", "A rotation challenge was expired or already consumed.");
      }

      this.db.prepare("UPDATE staff_device_keys SET status = 'revoked', revoked_at_ms = ? WHERE key_fingerprint = ? AND status = 'active'")
        .run(input.nowMs, oldKey.fingerprint);
      const nextVersion = oldKey.keyVersion + 1;
      this.db.prepare(`INSERT INTO staff_device_keys
        (key_fingerprint, tenant_id, device_id, key_version, public_key_spki_base64, status, created_at_ms, revoked_at_ms)
        VALUES (?, ?, ?, ?, ?, 'active', ?, NULL)`)
        .run(newKey.fingerprint, tenantId, deviceId, nextVersion, newKey.der.toString("base64"), input.nowMs);
      this.audit(tenantId, deviceId, "rotate", actor.staffId, actor.reason, oldKey.fingerprint, newKey.fingerprint, input.nowMs);
      const result: StaffDeviceRecord = {
        deviceId, tenantId, status: "active", createdAtMs: Number(device.created_at_ms),
        revokedAtMs: null, activeKeyFingerprint: newKey.fingerprint, activeKeyVersion: nextVersion,
      };
      this.saveRequest(oldChallenge, "rotate", requestDigest, result, input.nowMs);
      return result;
    });
  }

  revoke(input: {
    tenantId: string; deviceId: string; requestId: string; actor: StaffDeviceActor; nowMs: number;
  }): StaffDeviceRecord {
    const actor = validateActor(input.actor);
    const tenantId = requiredText(input.tenantId, "tenant ID");
    const deviceId = requiredText(input.deviceId, "device ID");
    const requestId = requiredText(input.requestId, "request ID");
    if (!Number.isSafeInteger(input.nowMs) || input.nowMs < 0) throw new StaffDeviceLifecycleError("INVALID_INPUT", "Current time is invalid.");

    return inTransaction(this.db, () => {
      const device = this.db.prepare("SELECT * FROM staff_devices WHERE tenant_id = ? AND device_id = ?")
        .get(tenantId, deviceId) as Record<string, unknown> | undefined;
      if (!device) throw new StaffDeviceLifecycleError("DEVICE_NOT_FOUND", "Device is not registered in this tenant.");
      const activeKey = this.db.prepare("SELECT * FROM staff_device_keys WHERE tenant_id = ? AND device_id = ? AND status = 'active'")
        .get(tenantId, deviceId) as Record<string, unknown> | undefined;
      const fingerprint = activeKey ? String(activeKey.key_fingerprint) : null;
      const requestDigest = digest({ tenantId, deviceId, requestId });
      const prior = this.db.prepare(`SELECT request_digest, result_json FROM staff_device_lifecycle_requests
        WHERE tenant_id = ? AND device_id = ? AND operation = 'revoke' AND request_id = ?`)
        .get(tenantId, deviceId, requestId) as { request_digest: string; result_json: string } | undefined;
      if (prior) {
        if (prior.request_digest !== requestDigest) throw new StaffDeviceLifecycleError("REQUEST_CONFLICT", "Revocation request ID was reused with different content.");
        return JSON.parse(prior.result_json) as StaffDeviceRecord;
      }
      if (device.status === "revoked") throw new StaffDeviceLifecycleError("DEVICE_REVOKED", "Device is already revoked.");
      if (activeKey) {
        this.db.prepare("UPDATE staff_device_keys SET status = 'revoked', revoked_at_ms = ? WHERE key_fingerprint = ? AND status = 'active'")
          .run(input.nowMs, fingerprint);
      }
      this.db.prepare("UPDATE staff_devices SET status = 'revoked', revoked_at_ms = ? WHERE tenant_id = ? AND device_id = ? AND status = 'active'")
        .run(input.nowMs, tenantId, deviceId);
      this.audit(tenantId, deviceId, "revoke", actor.staffId, actor.reason, fingerprint, null, input.nowMs);
      const result: StaffDeviceRecord = {
        deviceId, tenantId, status: "revoked", createdAtMs: Number(device.created_at_ms),
        revokedAtMs: input.nowMs, activeKeyFingerprint: fingerprint ?? "", activeKeyVersion: activeKey ? Number(activeKey.key_version) : 0,
      };
      this.saveRequest({ tenantId, deviceId, requestId } as StaffDeviceLifecycleChallenge, "revoke", requestDigest, result, input.nowMs);
      return result;
    });
  }

  getActiveKey(tenantIdInput: string, deviceIdInput: string): StaffDeviceKeyRecord | null {
    const tenantId = requiredText(tenantIdInput, "tenant ID");
    const deviceId = requiredText(deviceIdInput, "device ID");
    const row = this.db.prepare(`SELECT k.* FROM staff_device_keys k JOIN staff_devices d
      ON d.tenant_id = k.tenant_id AND d.device_id = k.device_id
      WHERE k.tenant_id = ? AND k.device_id = ? AND k.status = 'active' AND d.status = 'active'`)
      .get(tenantId, deviceId) as Record<string, unknown> | undefined;
    return row ? mapKey(row) : null;
  }

  private consumeChallenge(challenge: StaffDeviceLifecycleChallenge, nowMs: number): boolean {
    const result = this.db.prepare(`UPDATE staff_device_lifecycle_challenges
      SET consumed_at_ms = ?
      WHERE challenge_id = ? AND nonce = ? AND tenant_id = ? AND device_id = ?
        AND operation = ? AND request_id = ? AND key_fingerprint = ?
        AND issued_at_ms <= ? AND expires_at_ms > ? AND consumed_at_ms IS NULL`)
      .run(nowMs, challenge.challengeId, challenge.nonce, challenge.tenantId, challenge.deviceId,
        challenge.operation, challenge.requestId, challenge.keyFingerprint, nowMs, nowMs);
    return Number(result.changes) === 1;
  }

  private audit(tenantId: string, deviceId: string, operation: "register" | "rotate" | "revoke",
    actorStaffId: string, reason: string, oldFingerprint: string | null, newFingerprint: string | null, nowMs: number): void {
    this.db.prepare(`INSERT INTO staff_device_audit_events
      (event_id, tenant_id, device_id, operation, actor_staff_id, reason, old_key_fingerprint, new_key_fingerprint, created_at_ms)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(randomUUID(), tenantId, deviceId, operation, actorStaffId, reason, oldFingerprint, newFingerprint, nowMs);
  }

  private saveRequest(challenge: Pick<StaffDeviceLifecycleChallenge, "tenantId" | "deviceId" | "requestId">,
    operation: "register" | "rotate" | "revoke", requestDigest: string, result: StaffDeviceRecord, nowMs: number): void {
    this.db.prepare(`INSERT INTO staff_device_lifecycle_requests
      (tenant_id, device_id, operation, request_id, request_digest, result_json, created_at_ms)
      VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(challenge.tenantId, challenge.deviceId, operation, challenge.requestId, requestDigest, JSON.stringify(result), nowMs);
  }
}
