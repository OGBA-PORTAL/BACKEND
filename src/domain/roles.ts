/**
 * Role hierarchy and "who may act on whom" rules (single source of truth).
 *
 * SYSTEM_ADMIN > ASSOCIATION_OFFICER > CHURCH_ADMIN > RA.
 * A user may only manage users of a strictly lower role; a CHURCH_ADMIN is further limited to their own church.
 */
export const ROLES = ['SYSTEM_ADMIN', 'ASSOCIATION_OFFICER', 'CHURCH_ADMIN', 'RA'] as const;
export type Role = (typeof ROLES)[number];

const ROLE_LEVEL: Record<Role, number> = {
    SYSTEM_ADMIN: 4,
    ASSOCIATION_OFFICER: 3,
    CHURCH_ADMIN: 2,
    RA: 1,
};

export interface Actor {
    id?: string;
    role: string;
    churchId?: string | null;
}

export interface Target {
    role: string;
    churchId?: string | null;
}

/** System Admin and Association Officers run association-wide matters (programmes, all churches). */
export const isAssociationLevel = (role: string): boolean => role === 'SYSTEM_ADMIN' || role === 'ASSOCIATION_OFFICER';

export const isRole = (value: unknown): value is Role => ROLES.includes(value as Role);

/** Unknown roles have level 0 so they can never outrank anyone. */
export const roleLevel = (role: string): number => (isRole(role) ? ROLE_LEVEL[role] : 0);

/** Roles strictly below the given role. */
export function rolesBelow(role: string): Role[] {
    return ROLES.filter((r) => ROLE_LEVEL[r] < roleLevel(role));
}

/** Change status or reset the password of `target`: strictly lower role, and church admins stay inside their church. */
export function canManageUser(actor: Actor, target: Target): boolean {
    if (roleLevel(actor.role) <= roleLevel(target.role)) return false;
    if (actor.role === 'CHURCH_ADMIN') return !!actor.churchId && actor.churchId === target.churchId;
    return true;
}

/** Delete, edit the profile of, or change the role of `target`: strictly lower role, association staff and above only. */
export function canAdministerUser(actor: Actor, target: Target): boolean {
    return roleLevel(actor.role) >= ROLE_LEVEL.ASSOCIATION_OFFICER && roleLevel(actor.role) > roleLevel(target.role);
}

/** Create an account with `newRole` (register, role change): only strictly lower roles may be assigned. */
export function canAssignRole(actor: Actor, newRole: string): boolean {
    return isRole(newRole) && roleLevel(actor.role) > ROLE_LEVEL[newRole];
}

/**
 * Accounts that belong to an outside organisation, not to the association. They sit outside the hierarchy above: level
 * 0 (see `roleLevel`), no church, no rank, and none of the association's routes accept them.
 *  ORG_ADMIN: runs one organisation's exams.  EXTERNAL: an outside candidate sitting an organisation's exams.
 */
export const ORG_ROLES = ['ORG_ADMIN', 'EXTERNAL'] as const;
export type OrgRole = (typeof ORG_ROLES)[number];
export const isOrgRole = (value: unknown): value is OrgRole => ORG_ROLES.includes(value as OrgRole);
