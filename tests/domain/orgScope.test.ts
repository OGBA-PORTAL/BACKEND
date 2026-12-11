import { describe, expect, it } from 'vitest';
import { canManageExam, canSitExam, examScopeFor } from '../../src/domain/orgScope.js';

const officer = { role: 'ASSOCIATION_OFFICER' };
const sysadmin = { role: 'SYSTEM_ADMIN' };
const orgA = { role: 'ORG_ADMIN', orgAdminOf: ['A'] };
const ra = { role: 'RA' };
const outsider = { role: 'EXTERNAL', orgMemberOf: ['A'] };

describe('exam scope', () => {
    it('association officers work on association exams only', () => {
        expect(examScopeFor(officer)).toEqual({ organisationId: null });
        expect(examScopeFor(officer, 'A')).toEqual({ organisationId: null });
        expect(canManageExam(officer, { organisationId: null })).toBe(true);
        expect(canManageExam(officer, { organisationId: 'A' })).toBe(false);
    });
    it('the system admin sees association exams by default and an organisation only by naming it', () => {
        expect(examScopeFor(sysadmin)).toEqual({ organisationId: null });
        expect(examScopeFor(sysadmin, 'A')).toEqual({ organisationId: 'A' });
        expect(canManageExam(sysadmin, { organisationId: 'A' })).toBe(true);
    });
    it('an organisation admin is confined to their own organisation', () => {
        expect(examScopeFor(orgA)).toEqual({ organisationId: 'A' });
        expect(examScopeFor(orgA, 'B')).toBeNull();
        expect(canManageExam(orgA, { organisationId: 'A' })).toBe(true);
        expect(canManageExam(orgA, { organisationId: 'B' })).toBe(false);
        expect(canManageExam(orgA, { organisationId: null })).toBe(false);
    });
    it('an admin of several organisations must say which one', () => {
        expect(examScopeFor({ role: 'ORG_ADMIN', orgAdminOf: ['A', 'B'] })).toBeNull();
        expect(examScopeFor({ role: 'ORG_ADMIN', orgAdminOf: ['A', 'B'] }, 'B')).toEqual({ organisationId: 'B' });
    });
    it('nobody else has staff scope', () => {
        expect(examScopeFor(ra)).toBeNull();
        expect(examScopeFor(outsider)).toBeNull();
        expect(canManageExam(ra, { organisationId: null })).toBe(false);
        expect(canManageExam(outsider, { organisationId: 'A' })).toBe(false);
    });
});

describe('who may sit', () => {
    it('association exams are for association accounts, never outsiders or org admins', () => {
        expect(canSitExam(ra, { organisationId: null }, [])).toBe(true);
        expect(canSitExam(outsider, { organisationId: null }, ['A'])).toBe(false);
        expect(canSitExam(orgA, { organisationId: null }, ['A'])).toBe(false);
    });
    it('an organisation exam is for its members only, RAs included', () => {
        expect(canSitExam(outsider, { organisationId: 'A' }, ['A'])).toBe(true);
        expect(canSitExam(outsider, { organisationId: 'B' }, ['A'])).toBe(false);
        expect(canSitExam(ra, { organisationId: 'A' }, ['A'])).toBe(true);
        expect(canSitExam(ra, { organisationId: 'A' }, [])).toBe(false);
    });
});
