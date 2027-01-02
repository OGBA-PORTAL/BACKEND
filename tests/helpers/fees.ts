import { quote } from '../../src/domain/gatewayFees.js';

/** What a checkout for `price` comes to when paid by card (the default): the price plus the charge the payer adds. */
export const total = (price: number): string => quote(price, 'CARD').total.toFixed(2);
