import { Bachs, BachsWebhookError, webhooks } from '@bachs/sdk';
import { env } from '../config/env.js';
import { AppError } from '../utils/AppError.js';

/** The only place that talks to Bachs, so tests can replace it and nothing else imports the SDK. */

let client: Bachs | null = null;
const bachs = (): Bachs => {
    if (!env.BACHS_API_KEY)
        throw new AppError('Online payment is not set up yet. Please pay the association directly.', 503);
    return (client ??= new Bachs({ apiKey: env.BACHS_API_KEY }));
};

export const onlinePaymentsEnabled = () => !!env.BACHS_API_KEY && !!env.BACHS_WEBHOOK_SECRET;

export interface CheckoutInput {
    reference: string;
    amount: string;
    currency: string;
    idempotencyKey: string;
    metadata: Record<string, string>;
    /** Limits the checkout page to one way of paying, so the charge the payer was quoted is the charge Bachs takes. */
    paymentMethod?: 'NGN_CARD' | 'NGN_BANK_TRANSFER';
}
export interface Checkout {
    checkout_id: string;
    checkout_url: string;
    status: string;
    reference?: string | null;
    amount: string;
    currency: string;
}

export async function createCheckout(i: CheckoutInput): Promise<Checkout> {
    // Bachs refuses localhost/private return addresses, so only send them when the app has a public address
    const returnUrls = env.PUBLIC_APP_URL
        ? {
              success_url: `${env.PUBLIC_APP_URL}/payment/return`,
              cancel_url: `${env.PUBLIC_APP_URL}/payment/return?cancelled=1`,
          }
        : {};
    return (await bachs().checkoutSessions.create(
        {
            pricing: { currency: i.currency, amount: i.amount },
            reference: i.reference,
            metadata: i.metadata,
            ...(i.paymentMethod ? { payment_method_types: [i.paymentMethod] } : {}),
            ...returnUrls,
        },
        { idempotencyKey: i.idempotencyKey },
    )) as unknown as Checkout;
}

export async function getCheckout(id: string): Promise<Checkout> {
    return (await bachs().checkoutSessions.get(id)) as unknown as Checkout;
}

export interface BachsEvent {
    id: string;
    type: string;
    created_at: string;
    data: {
        checkout_id?: string;
        reference?: string;
        charge_id?: string | null;
        /** checkout.completed carries the charge as an object instead of charge_id */
        charge?: { id?: string | null } | null;
        [k: string]: unknown;
    };
}

/** Verifies X-Bachs-Signature-V2 (timestamp, every v1 value) against the raw body. Throws a 400 when it does not match. */
export function verifyWebhook(rawBody: Buffer, headers: Record<string, string | string[] | undefined>): BachsEvent {
    if (!env.BACHS_WEBHOOK_SECRET) throw new AppError('Webhook secret is not configured.', 503);
    try {
        return webhooks.constructEvent(rawBody, headers, env.BACHS_WEBHOOK_SECRET) as unknown as BachsEvent;
    } catch (err) {
        if (err instanceof BachsWebhookError) throw new AppError('Invalid signature', 400);
        throw err;
    }
}
