import { isStaffSignInCheckDigitValid, normalizeStaffSignInId } from './staff-signin-id.ts';

export interface StaffLoginIdentityRecord {
  id: string;
  tenantId: string;
  email: string;
  active: boolean;
  passwordHash?: string;
}

export interface StaffSignInIdentityMapping {
  signInId: string;
  tenantId: string;
  staffId: string;
  status: 'active' | 'revoked';
}

export interface ResolveStaffLoginCandidatesInput {
  staff: readonly StaffLoginIdentityRecord[];
  mappings: readonly StaffSignInIdentityMapping[];
  identifier: string;
  tenantId?: string;
}

/**
 * Testable, non-mutating identity resolver.
 *
 * It only resolves a login identifier to existing StaffMember identities.
 * It does not verify passwords, create sessions/accounts, allocate IDs, or
 * alter staff records. Callers must keep password verification and session
 * subjects tied to the returned existing staff.id.
 */
export function resolveStaffLoginCandidates<T extends StaffLoginIdentityRecord>(
  input: Omit<ResolveStaffLoginCandidatesInput, 'staff'> & { staff: readonly T[] },
): T[] {
  const identifier = input.identifier.trim();
  if (!identifier) return [];

  const signInId = normalizeStaffSignInId(identifier);
  if (signInId) {
    if (!isStaffSignInCheckDigitValid(signInId)) return [];
    const mappings = input.mappings.filter((mapping) =>
      mapping.signInId === signInId
      && mapping.status === 'active'
      && (!input.tenantId || mapping.tenantId === input.tenantId)
    );

    // Ambiguous or duplicated mappings must never select an arbitrary staff row.
    if (mappings.length !== 1) return [];
    const mapping = mappings[0];
    const staffMatches = input.staff.filter((member) =>
      member.id === mapping.staffId
      && member.tenantId === mapping.tenantId
      && (!input.tenantId || member.tenantId === input.tenantId)
    );
    return staffMatches.length === 1 ? staffMatches : [];
  }

  // A malformed ID-like string must not fall through into email lookup.
  if (!identifier.includes('@')) return [];

  const normalizedEmail = identifier.toLowerCase();
  return input.staff.filter((member) =>
    member.email.trim().toLowerCase() === normalizedEmail
    && (!input.tenantId || member.tenantId === input.tenantId)
  );
}
