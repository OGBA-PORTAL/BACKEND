import type { AuthUser } from '../../src/types/auth.js';

/** A complete AuthUser for tests; override only what the test cares about. Accepts loose input from test tables. */
export function testUser(over: Record<string, unknown> = {}): AuthUser {
    return {
        id: 'user-1',
        raNumber: 'RA/OGBA/TST/2026/0001',
        firstName: 'Test',
        lastName: 'User',
        role: 'RA',
        status: 'ACTIVE',
        churchId: null,
        rankId: null,
        passwordChangedAt: null,
        ...over,
    } as AuthUser;
}
