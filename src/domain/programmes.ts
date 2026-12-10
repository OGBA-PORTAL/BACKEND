/** Pure rules for programmes; controllers/services only fetch and store. */

export type ProgrammeStatus = 'DRAFT' | 'PUBLISHED' | 'CLOSED' | 'CANCELLED';
export type PaymentStatus = 'NOT_REQUIRED' | 'PENDING' | 'PAID';

export interface ProgrammeRules {
    status: ProgrammeStatus;
    capacity: number | null;
    fee: number | null;
    registrationDeadline: string | null;
}

export type RegistrationBlock = 'NOT_OPEN' | 'CLOSED' | 'CANCELLED' | 'DEADLINE_PASSED' | 'FULL';

export const isPaid = (p: { fee: number | null }) => (p.fee ?? 0) > 0;

/** Why a registration cannot be accepted right now, or null if it can. `slotsNeeded` lets a church admin add several members. */
export function registrationBlock(
    p: ProgrammeRules,
    registeredCount: number,
    now: Date = new Date(),
    slotsNeeded = 1,
): RegistrationBlock | null {
    if (p.status === 'DRAFT') return 'NOT_OPEN';
    if (p.status === 'CANCELLED') return 'CANCELLED';
    if (p.status === 'CLOSED') return 'CLOSED';
    if (p.registrationDeadline && now.getTime() > new Date(p.registrationDeadline).getTime()) return 'DEADLINE_PASSED';
    if (p.capacity !== null && registeredCount + slotsNeeded > p.capacity) return 'FULL';
    return null;
}

export const BLOCK_MESSAGES: Record<RegistrationBlock, string> = {
    NOT_OPEN: 'Registration for this programme is not open yet.',
    CLOSED: 'Registration for this programme is closed.',
    CANCELLED: 'This programme has been cancelled.',
    DEADLINE_PASSED: 'The registration deadline has passed.',
    FULL: 'This programme is full.',
};

/** Initial payment state of a new registration. */
export const initialPaymentStatus = (p: { fee: number | null }): PaymentStatus =>
    isPaid(p) ? 'PENDING' : 'NOT_REQUIRED';

/** A recorded payment settles the registration once it covers the fee (part-payments stay PENDING). */
export function paymentStatusAfter(fee: number, totalPaid: number): PaymentStatus {
    return totalPaid >= fee ? 'PAID' : 'PENDING';
}

export interface ChurchTally {
    churchId: string | null;
    churchName: string;
    registered: number;
    attended: number;
    paid: number;
    collected: number;
}

/** Per-church register for a programme (registered / attended / paid / money collected). */
export function tallyByChurch(
    rows: {
        churchId: string | null;
        churchName: string;
        checkedIn: boolean;
        paymentStatus: PaymentStatus;
        amountPaid: number;
    }[],
): ChurchTally[] {
    const map = new Map<string, ChurchTally>();
    for (const r of rows) {
        const key = r.churchId ?? 'none';
        const t = map.get(key) ?? {
            churchId: r.churchId,
            churchName: r.churchName,
            registered: 0,
            attended: 0,
            paid: 0,
            collected: 0,
        };
        t.registered += 1;
        if (r.checkedIn) t.attended += 1;
        if (r.paymentStatus === 'PAID') t.paid += 1;
        t.collected += r.amountPaid;
        map.set(key, t);
    }
    return [...map.values()].sort((a, b) => a.churchName.localeCompare(b.churchName));
}
