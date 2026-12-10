import { describe, expect, it } from 'vitest';
import { teamProblem } from '../../src/domain/teams.js';

const base = { name: 'Lions', memberIds: ['a', 'b', 'c'], captainId: 'a', min: 2, max: 5 };

describe('teamProblem', () => {
    it('accepts a valid team', () => expect(teamProblem(base)).toBeNull());
    it('needs a name', () => expect(teamProblem({ ...base, name: ' ' })).toMatch(/name/));
    it('enforces size limits, with defaults when unset', () => {
        expect(teamProblem({ ...base, memberIds: ['a'], captainId: null })).toMatch(/at least 2/);
        expect(teamProblem({ ...base, memberIds: ['a', 'b', 'c', 'd', 'e', 'f'] })).toMatch(/at most 5/);
        expect(teamProblem({ ...base, min: null, max: null, memberIds: ['a'], captainId: null })).toMatch(/at least 2/);
    });
    it('rejects a duplicate member or a captain who is not in the team', () => {
        expect(teamProblem({ ...base, memberIds: ['a', 'a', 'b'] })).toMatch(/twice/);
        expect(teamProblem({ ...base, captainId: 'zzz' })).toMatch(/captain/);
    });
});
