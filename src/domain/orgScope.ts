/**
 * Who may see and run which exams. Pure rules, no database.
 *
 * An exam belongs to the association (organisationId null) or to one outside organisation. The two never mix:
 * association staff work on association exams, an organisation's admins on that organisation's exams, and only the
 * system admin can reach into an organisation (by naming it). Candidates sit an organisation's exam only if they
 * belong to it, and outside accounts never see association exams.
 */
import { isOrgRole } from './roles.js';

export interface ScopeUser {
    role: string;
    orgAdminOf?: string[];
    orgMemberOf?: string[];
}
export interface ScopedExam {
    organisationId?: string | null;
}

/** Which exams a staff member's lists and new exams belong to: `{ organisationId }`, or null when they have no scope. */
export function examScopeFor(user: ScopeUser, requestedOrg?: string | null): { organisationId: string | null } | null {
    if (user.role === 'ASSOCIATION_OFFICER') return { organisationId: null };
    if (user.role === 'SYSTEM_ADMIN') return { organisationId: requestedOrg || null };
    if (user.role === 'ORG_ADMIN') {
        const mine = user.orgAdminOf ?? [];
        if (requestedOrg) return mine.includes(requestedOrg) ? { organisationId: requestedOrg } : null;
        return mine.length === 1 ? { organisationId: mine[0] } : null;
    }
    return null;
}

/** May this staff member open, change, or read the results of this exam? */
export function canManageExam(user: ScopeUser, exam: ScopedExam): boolean {
    const org = exam.organisationId ?? null;
    if (user.role === 'SYSTEM_ADMIN') return true;
    if (user.role === 'ASSOCIATION_OFFICER') return org === null;
    if (user.role === 'ORG_ADMIN') return org !== null && (user.orgAdminOf ?? []).includes(org);
    return false;
}

/** May this person see and sit this exam? (Rank and payment rules come on top of this.) */
export function canSitExam(user: ScopeUser, exam: ScopedExam, memberOrgs: string[]): boolean {
    const org = exam.organisationId ?? null;
    if (org === null) return !isOrgRole(user.role); // association exams: association accounts only
    return memberOrgs.includes(org);
}

/**
 * Why an exam cannot be published yet, or null. The association's exams draw from a pool of at least 50 questions;
 * an organisation sets its own size, so it only needs one question and enough to cover what each candidate is given.
 */
export function publishProblem(
    exam: { organisationId?: string | null; questionCount: number },
    poolSize: number,
): string | null {
    const minimum = exam.organisationId ? 1 : 50;
    if (poolSize < minimum)
        return exam.organisationId
            ? 'Add at least one question before publishing.'
            : `Cannot publish! The Question Pool only has ${poolSize} questions but requires a minimum of 50.`;
    if (poolSize < exam.questionCount)
        return `Cannot publish! The exam gives each candidate ${exam.questionCount} questions, but only ${poolSize} are written. Add more questions or lower the number of questions per candidate.`;
    return null;
}
