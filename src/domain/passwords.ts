import { randomInt } from 'crypto';

// No 0/O, 1/l/I: temporary passwords get read off a printed slip by children.
const ALPHABET = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789';

/** A readable temporary password, e.g. "kTn4pQ7x". Cryptographically random. */
export function generateTempPassword(length = 8): string {
    let out = '';
    for (let i = 0; i < length; i++) out += ALPHABET[randomInt(ALPHABET.length)];
    return out;
}
