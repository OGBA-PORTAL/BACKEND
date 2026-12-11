import type { OrgRole, Role } from '../domain/roles.js';

export type AccountStatus = 'PENDING_ACTIVATION' | 'ACTIVE' | 'SUSPENDED';

/** The signed-in user as loaded by `protect` (users row + church and rank joins). Never includes secrets to the client. */
export interface AuthUser {
    id: string;
    raNumber: string;
    firstName: string;
    lastName: string;
    role: Role | OrgRole;
    status: AccountStatus;
    churchId: string | null;
    rankId: string | null;
    passwordChangedAt: string | null;
    /** True until the member replaces the temporary password they were given at registration. */
    mustChangePassword: boolean;
    /** Organisations this account administers (ORG_ADMIN) or belongs to (EXTERNAL). Loaded by `protect` for those roles only. */
    orgAdminOf?: string[];
    orgMemberOf?: string[];
    churches?: { name: string; code: string } | null;
    ranks?: { name: string; level: number } | null;
}
