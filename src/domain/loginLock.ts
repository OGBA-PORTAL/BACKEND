/** Wrong passwords lock the account for longer each round. Pure so the policy is testable. */
export const FAILS_PER_ROUND = 5;
const LOCK_MINUTES = [15, 60, 360];

/** Minutes the account is locked after its `failures`-th wrong password, or 0 when it is not locked yet. */
export function lockMinutes(failures: number): number {
    if (failures < FAILS_PER_ROUND || failures % FAILS_PER_ROUND !== 0) return 0;
    const round = failures / FAILS_PER_ROUND - 1;
    return LOCK_MINUTES[Math.min(round, LOCK_MINUTES.length - 1)];
}

export const minutesLeft = (lockedUntil: string | null, now = Date.now()): number =>
    lockedUntil ? Math.max(0, Math.ceil((new Date(lockedUntil).getTime() - now) / 60000)) : 0;
