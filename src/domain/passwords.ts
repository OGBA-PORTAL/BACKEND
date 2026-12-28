import { randomInt } from 'crypto';

// No 0/O, 1/l/I: temporary passwords get read off a printed slip by children.
const ALPHABET = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789';

/** Children's passwords may be simple; anyone who administers others needs a stronger one. */
export const MIN_PASSWORD_RA = 8;
export const MIN_PASSWORD_EXECUTIVE = 10;
export const minPasswordLength = (role: string) => (role === 'RA' ? MIN_PASSWORD_RA : MIN_PASSWORD_EXECUTIVE);

/** A readable temporary password, e.g. "kTn4pQ7x". Cryptographically random. */
export function generateTempPassword(length = 10): string {
    let out = '';
    for (let i = 0; i < length; i++) out += ALPHABET[randomInt(ALPHABET.length)];
    return out;
}

/** The passwords people reach for first. Anyone can guess these, so they are refused for every account. */
const COMMON = new Set(
    (
        'password password1 password123 passw0rd p@ssword p@ssw0rd qwerty qwerty123 qwertyuiop asdfgh asdfghjkl zxcvbnm ' +
        '12345678 123456789 1234567890 11111111 00000000 87654321 abc12345 abcd1234 iloveyou welcome welcome1 welcome123 ' +
        'letmein admin admin123 administrator changeme default login monkey dragon football baseball superman ' +
        'ogbomoso ogbomosho goshen baptist baptist1 jesus jesus123 jesuschrist godisgood godislove blessing blessed ' +
        'emmanuel nigeria nigeria123 lagos123 ambassador royalambassador ra123456 ogba1234 ogba2026 ogba2025 ogba2024 ' +
        'raogba raogba123 church123 sunday123 prayer123 faith123 amen1234 hallelujah'
    ).split(' '),
);

/** Why a chosen password is refused, or null when it is acceptable. */
export function passwordProblem(
    role: string,
    password: string,
    who: { raNumber?: string | null; firstName?: string | null; lastName?: string | null } = {},
): string | null {
    const min = minPasswordLength(role);
    if (password.length < min) return `Choose a password of at least ${min} characters.`;
    const p = password.toLowerCase();
    if (COMMON.has(p) || /^(.)\1+$/.test(p) || /^(0123456789|1234567890|abcdefghij)/.test(p))
        return 'That password is too easy to guess. Choose something less common.';
    const parts = [who.raNumber, who.firstName, who.lastName]
        .map((x) => String(x ?? '').toLowerCase())
        .filter((x) => x.length >= 4);
    if (parts.some((x) => p === x || p.replace(/[^a-z0-9]/g, '') === x.replace(/[^a-z0-9]/g, '')))
        return 'Your password must not be your name or RA number.';
    return null;
}
