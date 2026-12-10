import { describe, expect, it } from 'vitest';
import { canAssignRole, canAdministerUser, canManageUser, rolesBelow, roleLevel } from '../../src/domain/roles.js';

const sys = { role: 'SYSTEM_ADMIN' };
const officer = { role: 'ASSOCIATION_OFFICER' };
const adminA = { role: 'CHURCH_ADMIN', churchId: 'A' };

describe('roles', () => {
    it('orders the hierarchy and ranks unknown roles lowest', () => {
        expect(roleLevel('SYSTEM_ADMIN')).toBeGreaterThan(roleLevel('ASSOCIATION_OFFICER'));
        expect(roleLevel('GLOBAL_ADMIN')).toBe(0);
    });
    it('rolesBelow excludes the caller role and above', () => {
        expect(rolesBelow('CHURCH_ADMIN')).toEqual(['RA']);
        expect(rolesBelow('RA')).toEqual([]);
        expect(rolesBelow('SYSTEM_ADMIN')).toEqual(['ASSOCIATION_OFFICER', 'CHURCH_ADMIN', 'RA']);
    });
});

describe('canManageUser', () => {
    it('lets higher roles manage lower ones but never peers or superiors', () => {
        expect(canManageUser(sys, officer)).toBe(true);
        expect(canManageUser(sys, sys)).toBe(false);
        expect(canManageUser(officer, sys)).toBe(false);
        expect(canManageUser(officer, { role: 'CHURCH_ADMIN', churchId: 'B' })).toBe(true);
    });
    it('keeps church admins inside their own church', () => {
        expect(canManageUser(adminA, { role: 'RA', churchId: 'A' })).toBe(true);
        expect(canManageUser(adminA, { role: 'RA', churchId: 'B' })).toBe(false);
        expect(canManageUser(adminA, { role: 'CHURCH_ADMIN', churchId: 'A' })).toBe(false);
        expect(canManageUser({ role: 'CHURCH_ADMIN', churchId: null }, { role: 'RA', churchId: null })).toBe(false);
    });
    it('never lets an RA manage anyone', () => {
        expect(canManageUser({ role: 'RA', churchId: 'A' }, { role: 'RA', churchId: 'A' })).toBe(false);
    });
});

describe('canAdministerUser', () => {
    it('is allowed for association staff and above, on lower roles only', () => {
        expect(canAdministerUser(sys, officer)).toBe(true);
        expect(canAdministerUser(officer, { role: 'CHURCH_ADMIN' })).toBe(true);
        expect(canAdministerUser(officer, sys)).toBe(false);
        expect(canAdministerUser(officer, officer)).toBe(false);
    });
    it('is never allowed for church admins', () => {
        expect(canAdministerUser(adminA, { role: 'RA', churchId: 'A' })).toBe(false);
    });
});

describe('canAssignRole', () => {
    it('only allows strictly lower, known roles', () => {
        expect(canAssignRole(sys, 'ASSOCIATION_OFFICER')).toBe(true);
        expect(canAssignRole(sys, 'SYSTEM_ADMIN')).toBe(false);
        expect(canAssignRole(officer, 'ASSOCIATION_OFFICER')).toBe(false);
        expect(canAssignRole(adminA, 'RA')).toBe(true);
        expect(canAssignRole(adminA, 'CHURCH_ADMIN')).toBe(false);
        expect(canAssignRole(sys, 'GLOBAL_ADMIN')).toBe(false);
    });
});
