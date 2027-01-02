/**
 * What the payment gateway (Bachs) charges per naira payment, and the top-up the payer adds so the association or
 * organisation receives the full price. Pure. Source: https://docs.bachs.io/for-you/fees (read 2027-01-02).
 *
 * The fee is a percentage of the payment until it reaches the cap, then it stays at the cap (never cap + percentage).
 * Bachs has no "customer pays the fee" option for naira in its API, so we add the charge to the amount we ask for.
 */

export type PayMethod = 'CARD' | 'TRANSFER';
export const PAY_METHODS: readonly PayMethod[] = ['CARD', 'TRANSFER'];

export interface FeeRule {
    /** Percent of the amount the gateway takes, e.g. 1.5 */
    percent: number;
    /** The most it ever takes on one payment, in naira */
    cap: number;
    /** Bachs's name for this way of paying (checkout `payment_method_types`) */
    corridor: 'NGN_CARD' | 'NGN_BANK_TRANSFER';
    label: string;
}

export const FEE_RULES: Record<PayMethod, FeeRule> = {
    CARD: { percent: 2, cap: 2000, corridor: 'NGN_CARD', label: 'Card' },
    TRANSFER: { percent: 1.5, cap: 2000, corridor: 'NGN_BANK_TRANSFER', label: 'Bank transfer' },
};

export const isPayMethod = (m: unknown): m is PayMethod => m === 'CARD' || m === 'TRANSFER';

const cents = (n: number) => Math.round(n * 100);

/** What the gateway takes out of a payment of `total` naira. */
export function gatewayCharge(total: number, method: PayMethod): number {
    const r = FEE_RULES[method];
    const fee = Math.min(Math.ceil((cents(total) * r.percent) / 100), cents(r.cap));
    return fee / 100;
}

/**
 * The charge the payer adds on top of `price` so that, after the gateway takes its cut, exactly `price` is left.
 * Under the cap the total is price / (1 - rate); once that reaches the cap the payer adds the cap. Rounded up to the
 * kobo, so the association never ends up short by a fraction.
 */
export function payerFee(price: number, method: PayMethod): number {
    if (!(price > 0)) return 0;
    const r = FEE_RULES[method];
    const p = cents(price);
    const capKobo = cents(r.cap);
    const rate = r.percent / 100;
    const grossedUp = Math.ceil(p / (1 - rate)); // total that leaves `price` after a percentage-only fee
    const total = grossedUp - p > capKobo ? p + capKobo : grossedUp;
    let fee = total - p;
    // nudge up by a kobo if rounding left us short once the gateway's own (rounded-up) charge is taken
    while (p + fee - cents(gatewayCharge((p + fee) / 100, method)) < p) fee += 1;
    return fee / 100;
}

/** Everything the payer is told before paying. */
export function quote(price: number, method: PayMethod) {
    const fee = payerFee(price, method);
    return { method, price, fee, total: Math.round(cents(price) + cents(fee)) / 100 };
}
