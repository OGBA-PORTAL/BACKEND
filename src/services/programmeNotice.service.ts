import { supabase } from '../config/supabase.js';
import { logger } from '../lib/logger.js';
import { NotificationService } from './notification.service.js';

interface Announced {
    title: string;
    startsAt?: unknown;
    venue?: unknown;
    registrationDeadline?: unknown;
    fee?: unknown;
    entryMode?: unknown;
}

const day = (v: unknown) =>
    typeof v === 'string' && v
        ? new Date(v).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })
        : null;

/** What the notification says: when, where, the fee, and the registration deadline. */
export function openingMessage(p: Announced): string {
    const parts = [day(p.startsAt), typeof p.venue === 'string' && p.venue ? p.venue : null].filter(Boolean);
    const fee =
        Number(p.fee) > 0
            ? ` Fee: ₦${Number(p.fee).toLocaleString('en-NG')}${p.entryMode === 'TEAM' ? ' per church' : ''}.`
            : '';
    const deadline = day(p.registrationDeadline) ? ` Register before ${day(p.registrationDeadline)}.` : '';
    const how = p.entryMode === 'TEAM' ? ' Church admins enter their church’s team.' : ' Open Programmes to register.';
    return `${parts.length ? parts.join(', ') + '.' : 'Details are on the Programmes page.'}${fee}${deadline}${how}`;
}

/**
 * Tell people a programme is open. Team events concern church admins only; otherwise every active member hears.
 * Never throws: a failed notice must not fail the publish.
 */
export async function announceProgramme(p: Announced): Promise<number> {
    try {
        const roles = p.entryMode === 'TEAM' ? ['CHURCH_ADMIN'] : ['RA', 'CHURCH_ADMIN'];
        const { data: users } = await supabase.from('users').select('id').eq('status', 'ACTIVE').in('role', roles);
        const ids = (users ?? []).map((u) => u.id);
        await NotificationService.notifyUsers(ids, `New event: ${p.title}`, openingMessage(p), 'INFO');
        return ids.length;
    } catch (err) {
        logger.error({ err }, 'Failed to announce programme');
        return 0;
    }
}
