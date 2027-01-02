/**
 * The payments report. Every payment, whichever screen recorded it, becomes one uniform line; summaries are sums over
 * lines. Pure: the service loads the rows. Money here is in naira with two decimals, rounded at the edges only.
 */

export type Stream = 'DUES' | 'EXAM_FEES' | 'PROGRAMME' | 'TEAM' | 'ORG_EXAM';
export type Method = 'ONLINE' | 'MANUAL';
/** Where a gateway figure came from. NOT_SET = online payment and no rate configured; NONE = no gateway involved. */
export type FeeSource = 'BACHS' | 'MANUAL' | 'ESTIMATE' | 'NOT_SET' | 'NONE';

export interface GatewayRule {
    percent: number | null;
    flat: number | null;
    cap: number | null;
}

export interface PaymentLine {
    id: string;
    paidAt: string;
    stream: Stream;
    method: Method;
    churchId: string | null;
    church: string;
    organisationId: string | null;
    organisation: string | null;
    payer: string;
    description: string;
    reference: string;
    /** What is credited to the dues / fee / programme (the price), without the charge the payer added. */
    gross: number;
    /** The gateway's charge the payer paid on top of the price; 0 on older payments and on hand-recorded ones. */
    payerFee: number;
    gatewayFee: number | null;
    gatewayFeeSource: FeeSource;
    /** Our per-head fee on an organisation's exam payment; 0 elsewhere. */
    portalFee: number;
    /** What an organisation is owed from this payment; 0 elsewhere. */
    owedToOrganisation: number;
    recordedBy: string | null;
}

/** The calendar day in Nigeria (UTC+1, no daylight saving), so a payment at 12:30 am belongs to that day, not the last. */
export const lagosDay = (iso: string): string =>
    new Date(new Date(iso).getTime() + 3_600_000).toISOString().slice(0, 10);

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export const ruleIsSet = (r: GatewayRule) => r.percent !== null || r.flat !== null;

/** The gateway's charge estimated from the rule; null when no rule has been set. */
export function estimateGatewayFee(amount: number, r: GatewayRule): number | null {
    if (!ruleIsSet(r)) return null;
    const raw = (amount * (r.percent ?? 0)) / 100 + (r.flat ?? 0);
    return round2(r.cap !== null ? Math.min(raw, r.cap) : raw);
}

/** Decides the gateway figure for one online payment: a stored figure wins, then the estimate, else not set. */
export function resolveGatewayFee(
    amount: number,
    stored: { fee: number | null; source: 'BACHS' | 'MANUAL' | null },
    rule: GatewayRule,
): { fee: number | null; source: FeeSource } {
    if (stored.fee !== null && stored.source) return { fee: round2(stored.fee), source: stored.source };
    const est = estimateGatewayFee(amount, rule);
    return est === null ? { fee: null, source: 'NOT_SET' } : { fee: est, source: 'ESTIMATE' };
}

/**
 * Where the money is: received through the gateway, less its per-payment charges, less what was withdrawn to the bank
 * and the withdrawal fees. `atGateway` should match the balance shown in the gateway's own dashboard.
 */
export function gatewayPosition(
    paid: { amount: number; fee: number | null }[],
    withdrawals: { amount: number; fee: number }[],
) {
    const received = round2(paid.reduce((s, p) => s + p.amount, 0));
    const charges = round2(paid.reduce((s, p) => s + (p.fee ?? 0), 0));
    const withdrawn = round2(withdrawals.reduce((s, w) => s + w.amount, 0));
    const withdrawalFees = round2(withdrawals.reduce((s, w) => s + w.fee, 0));
    return {
        received,
        charges,
        withdrawn,
        withdrawalFees,
        atGateway: round2(received - charges - withdrawn - withdrawalFees),
    };
}

/**
 * What the association keeps from one line: the price (or, for an organisation's exam, our fee), plus the charge the
 * payer added, less what the gateway actually took. When the payer covered the charge this is the price, to the kobo.
 */
export function netToAssociation(l: PaymentLine): number {
    const fee = l.gatewayFee ?? 0;
    return round2((l.stream === 'ORG_EXAM' ? l.portalFee : l.gross) + l.payerFee - fee);
}

export interface Totals {
    count: number;
    gross: number;
    payerFee: number;
    gatewayFee: number;
    portalFee: number;
    owedToOrganisations: number;
    net: number;
}
const emptyTotals = (): Totals => ({
    count: 0,
    gross: 0,
    payerFee: 0,
    gatewayFee: 0,
    portalFee: 0,
    owedToOrganisations: 0,
    net: 0,
});
function add(t: Totals, l: PaymentLine) {
    t.count += 1;
    t.gross = round2(t.gross + l.gross);
    t.payerFee = round2(t.payerFee + l.payerFee);
    t.gatewayFee = round2(t.gatewayFee + (l.gatewayFee ?? 0));
    t.portalFee = round2(t.portalFee + l.portalFee);
    t.owedToOrganisations = round2(t.owedToOrganisations + l.owedToOrganisation);
    t.net = round2(t.net + netToAssociation(l));
}

export interface Summary {
    totals: Totals;
    gatewayFee: { actual: number; estimated: number; notSetCount: number };
    byStream: Record<string, Totals>;
    byMethod: Record<string, Totals>;
    byMonth: { month: string; totals: Totals }[];
    byChurch: { churchId: string | null; church: string; totals: Totals; byStream: Record<string, number> }[];
}

export function summarise(lines: PaymentLine[]): Summary {
    const totals = emptyTotals();
    const byStream: Record<string, Totals> = {};
    const byMethod: Record<string, Totals> = {};
    const months = new Map<string, Totals>();
    const churches = new Map<
        string,
        { churchId: string | null; church: string; totals: Totals; byStream: Record<string, number> }
    >();
    const gw = { actual: 0, estimated: 0, notSetCount: 0 };
    for (const l of lines) {
        add(totals, l);
        add((byStream[l.stream] ??= emptyTotals()), l);
        add((byMethod[l.method] ??= emptyTotals()), l);
        const month = lagosDay(l.paidAt).slice(0, 7);
        add(months.get(month) ?? months.set(month, emptyTotals()).get(month)!, l);
        if (l.stream !== 'ORG_EXAM') {
            const key = l.churchId ?? 'none';
            const c =
                churches.get(key) ??
                churches
                    .set(key, { churchId: l.churchId, church: l.church, totals: emptyTotals(), byStream: {} })
                    .get(key)!;
            add(c.totals, l);
            c.byStream[l.stream] = round2((c.byStream[l.stream] ?? 0) + l.gross);
        }
        if (l.method === 'ONLINE') {
            if (l.gatewayFeeSource === 'NOT_SET') gw.notSetCount += 1;
            else if (l.gatewayFeeSource === 'ESTIMATE') gw.estimated = round2(gw.estimated + (l.gatewayFee ?? 0));
            else gw.actual = round2(gw.actual + (l.gatewayFee ?? 0));
        }
    }
    return {
        totals,
        gatewayFee: gw,
        byStream,
        byMethod,
        byMonth: [...months.entries()]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([month, t]) => ({ month, totals: t })),
        byChurch: [...churches.values()].sort((a, b) => b.totals.gross - a.totals.gross),
    };
}

/** The tag settlement puts on the ledger rows it writes, so hand-recorded rows can be told apart from online ones. */
export const ONLINE_NOTE = 'Online payment ';
export const isOnlineNote = (note: unknown): boolean => typeof note === 'string' && note.startsWith(ONLINE_NOTE);
export const onlineNoteId = (note: unknown): string | null =>
    isOnlineNote(note) ? String(note).slice(ONLINE_NOTE.length).trim() : null;

/** True when `iso` falls within the inclusive date range (YYYY-MM-DD, either end optional). */
export function inRange(iso: string | null | undefined, from?: string, to?: string): boolean {
    if (!iso) return false;
    const day = lagosDay(iso);
    return (!from || day >= from) && (!to || day <= to);
}
