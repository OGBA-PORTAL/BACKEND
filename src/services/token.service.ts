import jwt from 'jsonwebtoken';
import type { Request, Response } from 'express';
import { env } from '../config/env.js';
import { createSession } from './session.service.js';

export const SESSION_COOKIE = 'sid';

/** Old-style token, kept only while ALLOW_LEGACY_JWT is on so people signed in before the change are not logged out. */
export const signToken = (id: string): string =>
    jwt.sign({ id }, env.JWT_SECRET, { algorithm: 'HS256', expiresIn: `${env.JWT_EXPIRES_DAYS}d` });

const cookieOptions = (expires?: Date) => ({
    expires,
    httpOnly: true, // scripts on the page can never read it, so an injected script cannot steal the login
    secure: env.NODE_ENV === 'production',
    sameSite: 'lax' as const, // other sites cannot make the browser send it with a form post
    path: '/',
});

/** Starts a server-side session, sets its cookie, and returns the legacy token only while that is still allowed. */
export async function startSession(req: Request, res: Response, userId: string): Promise<string | undefined> {
    const { token, expiresAt } = await createSession(userId, req);
    res.cookie(SESSION_COOKIE, token, cookieOptions(expiresAt));
    return env.ALLOW_LEGACY_JWT ? signToken(userId) : undefined;
}

export function endSessionCookie(res: Response) {
    res.clearCookie(SESSION_COOKIE, cookieOptions());
    res.clearCookie('jwt', { httpOnly: true, secure: env.NODE_ENV === 'production', path: '/' });
}
