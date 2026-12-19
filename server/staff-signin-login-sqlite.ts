import type { AuthUser, OperatorRole } from "../src/types/pos.ts";
import { StaffSignInIdentitySqliteRepository } from "./staff-signin-identity-sqlite.ts";

export type StaffSignInLoginFailure =
  | "INVALID_CREDENTIALS"
  | "STAFF_INACTIVE"
  | "IDENTITY_NOT_FOUND";

export type StaffSignInLoginResult =
  | { ok: true; user: AuthUser }
  | { ok: false; reason: StaffSignInLoginFailure };

export interface StaffSignInLoginInput {
  repository: StaffSignInIdentitySqliteRepository;
  signInId: string;
  password: string;
  tenantId?: string;
  verifyPassword: (password: string, passwordHash: string) => boolean;
}

const STAFF_ROLES = new Set<OperatorRole>(["store_owner", "manager", "cashier"]);

/**
 * Testable SQLite-only staff credential adapter.
 *
 * This deliberately does not create a JWT/session, mutate staff rows, or
 * fall back to email. The caller must keep session subject = user.id.
 * It is not wired into the production HTTP login route.
 */
export function authenticateStaffBySignInId(
  input: StaffSignInLoginInput,
): StaffSignInLoginResult {
  if (typeof input.signInId !== "string" || !input.signInId.trim()
    || typeof input.password !== "string" || !input.password) {
    return { ok: false, reason: "INVALID_CREDENTIALS" };
  }

  const matches = input.repository.resolveBySignInId(input.signInId, input.tenantId);
  if (matches.length !== 1) return { ok: false, reason: "IDENTITY_NOT_FOUND" };

  const staff = matches[0]!;
  if (!staff.active || staff.identity?.status !== "active") {
    return { ok: false, reason: "STAFF_INACTIVE" };
  }
  if (!staff.passwordHash || !STAFF_ROLES.has(staff.role as OperatorRole)) {
    return { ok: false, reason: "INVALID_CREDENTIALS" };
  }

  let passwordMatches = false;
  try {
    passwordMatches = input.verifyPassword(input.password, staff.passwordHash);
  } catch {
    passwordMatches = false;
  }
  if (!passwordMatches) return { ok: false, reason: "INVALID_CREDENTIALS" };

  // Preserve the immutable StaffMember.id as AuthUser.id / eventual JWT sub.
  // Never expose the stored password hash in the authentication result.
  const user: AuthUser = {
    id: staff.id,
    role: staff.role as OperatorRole,
    tenantId: staff.tenantId,
    name: staff.name,
    email: staff.email,
    permissions: staff.permissions,
  };
  return { ok: true, user };
}
