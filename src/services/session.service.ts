import { createHash, randomBytes } from 'crypto';
import type { Request } from 'express';
import { env } from '../config/env.js';
import { supabase } from '../config/supabase.js';

/** A session ends after this long without use, or SESSION_DAYS after login, whichever comes first. */
const IDLE_MS = 24 * 60 * 60 * 1000;
/** `lastUsedAt` is only rewritten this often, so a busy page does not write on every request. */
const TOUCH_MS = 5 * 60 * 1000;

const hash = (token: string) => createHash('sha256').update(token).digest('hex');

export async function createSession(userId: string, req?: Request) {
    const token = randomBytes(32).toString('base64url');
    const now = Date.now();
    const expiresAt = new Date(now + env.SESSION_DAYS * 24 * 60 * 60 * 1000);
    const { data, error } = await supabase
        .from('sessions')
        .insert({
            userId,
            tokenHash: hash(token),
            createdAt: new Date(now).toISOString(),
            lastUsedAt: new Date(now).toISOString(),
            expiresAt: expiresAt.toISOString(),
            ip: req?.ip ?? null,
            userAgent: String(req?.headers['user-agent'] ?? '').slice(0, 300) || null,
        })
        .select('id')
        .single();
    if (error || !data) throw new Error('Could not start a session.');
    return { token, expiresAt, id: data.id as string };
}

export interface LiveSession {
    id: string;
    userId: string;
    createdAt: string;
}

/** The session for a cookie value, or null when it is unknown, revoked, expired or idle too long. */
export async function resolveSession(token: string, now = Date.now()): Promise<LiveSession | null> {
    const { data } = await supabase.from('sessions').select('*').eq('tokenHash', hash(token)).maybeSingle();
    if (!data || data.revokedAt) return null;
    if (new Date(data.expiresAt).getTime() <= now) return null;
    const last = new Date(data.lastUsedAt).getTime();
    if (now - last > IDLE_MS) return null;
    if (now - last > TOUCH_MS)
        await supabase
            .from('sessions')
            .update({ lastUsedAt: new Date(now).toISOString() })
            .eq('id', data.id);
    return { id: data.id, userId: data.userId, createdAt: data.createdAt };
}

/** Signs out whoever holds this cookie value (logout is not behind `protect`, so it only has the cookie). */
export async function revokeByToken(token: string) {
    await supabase
        .from('sessions')
        .update({ revokedAt: new Date().toISOString() })
        .eq('tokenHash', hash(token))
        .is('revokedAt', null);
}

export async function revokeSession(id: string) {
    await supabase.from('sessions').update({ revokedAt: new Date().toISOString() }).eq('id', id).is('revokedAt', null);
}

/** Signs the person out everywhere (password change, reset). */
export async function revokeAllSessions(userId: string) {
    await supabase
        .from('sessions')
        .update({ revokedAt: new Date().toISOString() })
        .eq('userId', userId)
        .is('revokedAt', null);
}
