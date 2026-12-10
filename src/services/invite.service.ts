import { randomBytes } from 'crypto';
import bcrypt from 'bcrypt';
import { supabase } from '../config/supabase.js';
import { AppError } from '../utils/AppError.js';
import { generateRaNumber } from '../utils/raGenerator.js';
import { nameKey } from './member.service.js';

const newToken = () => randomBytes(24).toString('base64url');

export async function getActiveInvite(churchId: string) {
    const { data } = await supabase
        .from('church_invites')
        .select('token, createdAt')
        .eq('churchId', churchId)
        .is('revokedAt', null)
        .maybeSingle();
    return data;
}

/** Creates the church's invite link; any previous link stops working. */
export async function rotateInvite(churchId: string, userId: string) {
    await revokeInvite(churchId);
    const token = newToken();
    const { error } = await supabase.from('church_invites').insert({ churchId, token, createdBy: userId });
    if (error) throw new AppError('Could not create the invite link.', 500);
    return token;
}

export async function revokeInvite(churchId: string) {
    await supabase
        .from('church_invites')
        .update({ revokedAt: new Date().toISOString() })
        .eq('churchId', churchId)
        .is('revokedAt', null);
}

/** The church behind an active token, or 404 (revoked and unknown links look identical). */
export async function resolveInvite(token: string) {
    const { data } = await supabase
        .from('church_invites')
        .select('churchId')
        .eq('token', token)
        .is('revokedAt', null)
        .maybeSingle();
    if (!data) throw new AppError('This invite link is no longer valid. Ask your church admin for a new one.', 404);
    const { data: church } = await supabase.from('churches').select('name').eq('id', data.churchId).single();
    return { churchId: data.churchId as string, churchName: church?.name ?? '' };
}

/** Adult self-registration: creates a PENDING account that a church admin must approve. */
export async function selfRegister(token: string, input: { firstName: string; lastName: string; password: string }) {
    const { churchId } = await resolveInvite(token);
    const { data: existing } = await supabase.from('users').select('firstName, lastName').eq('churchId', churchId);
    const key = nameKey(input.firstName, input.lastName);
    if ((existing ?? []).some((u) => nameKey(u.firstName, u.lastName) === key)) {
        throw new AppError(
            'A member with this name is already registered in this church. Ask your church admin for your RA number.',
            409,
        );
    }
    const raNumber = await generateRaNumber(churchId);
    const { error } = await supabase.from('users').insert({
        raNumber,
        password: await bcrypt.hash(input.password, 12),
        firstName: input.firstName.trim(),
        lastName: input.lastName.trim(),
        churchId,
        role: 'RA',
        status: 'PENDING_ACTIVATION',
    });
    if (error) throw new AppError('Could not complete registration. Please try again.', 500);
    return raNumber;
}
