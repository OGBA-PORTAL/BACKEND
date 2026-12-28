import jwt from 'jsonwebtoken';
import { Response } from 'express';
import { env } from '../config/env.js';

export const signToken = (id: string): string =>
    jwt.sign({ id }, env.JWT_SECRET, { algorithm: 'HS256', expiresIn: `${env.JWT_EXPIRES_DAYS}d` });

/** Signs a token for `userId`, sets it as the session cookie, and returns it. */
export function startSession(res: Response, userId: string): string {
    const token = signToken(userId);
    res.cookie('jwt', token, {
        expires: new Date(Date.now() + env.JWT_EXPIRES_DAYS * 24 * 60 * 60 * 1000),
        httpOnly: true,
        secure: env.NODE_ENV === 'production',
    });
    return token;
}
