/** Rules for team entries. Pure. */

export const DEFAULT_TEAM_MIN = 2;
export const DEFAULT_TEAM_MAX = 30;

export interface TeamShape {
    name: string;
    memberIds: string[];
    captainId?: string | null;
    min: number | null;
    max: number | null;
}

/** A message describing the first problem with a proposed team, or null if it is fine. */
export function teamProblem(t: TeamShape): string | null {
    const min = t.min ?? DEFAULT_TEAM_MIN;
    const max = t.max ?? DEFAULT_TEAM_MAX;
    if (t.name.trim().length < 2) return 'Give the team a name.';
    if (new Set(t.memberIds).size !== t.memberIds.length) return 'A member is listed twice.';
    if (t.memberIds.length < min) return `A team needs at least ${min} members.`;
    if (t.memberIds.length > max) return `A team can have at most ${max} members.`;
    if (t.captainId && !t.memberIds.includes(t.captainId)) return 'The captain must be a member of the team.';
    return null;
}
