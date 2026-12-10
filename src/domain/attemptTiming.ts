/** Server-side exam clock. The client timer is only a convenience; these rules are what count. */
export const SUBMIT_GRACE_SECONDS = 30;

export function secondsRemaining(
    startedAt: string | Date,
    durationMinutes: number | null | undefined,
    now: Date = new Date(),
): number {
    const durationSecs = (durationMinutes || 60) * 60;
    const elapsed = Math.floor((now.getTime() - new Date(startedAt).getTime()) / 1000);
    return Math.max(0, durationSecs - elapsed);
}

/** True once the exam time plus a short grace (network latency, auto-submit at 0:00) has passed. */
export function isPastDeadline(
    startedAt: string | Date,
    durationMinutes: number | null | undefined,
    now: Date = new Date(),
    graceSeconds: number = SUBMIT_GRACE_SECONDS,
): boolean {
    const durationSecs = (durationMinutes || 60) * 60;
    const elapsed = (now.getTime() - new Date(startedAt).getTime()) / 1000;
    return elapsed > durationSecs + graceSeconds;
}
