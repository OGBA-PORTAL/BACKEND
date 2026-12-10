import { rateLimit } from 'express-rate-limit';

const make = (windowMinutes: number, limit: number, message: string) =>
    rateLimit({
        windowMs: windowMinutes * 60 * 1000,
        limit,
        standardHeaders: 'draft-7',
        legacyHeaders: false,
        message: { status: 'fail', message },
    });

/** Brute-force protection: RA numbers are guessable, so cap login attempts per IP. */
export const loginLimiter = make(15, 20, 'Too many login attempts. Please try again in 15 minutes.');
/** General guard for the whole API. */
export const apiLimiter = make(1, 300, 'Too many requests. Please slow down.');
/** Public self-registration: a handful of sign-ups per IP per hour is plenty for a church. */
export const selfRegisterLimiter = make(60, 10, 'Too many registrations from this connection. Please try again later.');
