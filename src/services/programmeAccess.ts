import { Request } from 'express';
import { supabase } from '../config/supabase.js';
import { FormField } from '../domain/programmeForm.js';
import { isAssociationLevel } from '../domain/roles.js';
import { AppError } from '../utils/AppError.js';

export interface ProgrammeRow {
    id: string;
    title: string;
    status: 'DRAFT' | 'PUBLISHED' | 'CLOSED' | 'CANCELLED';
    capacity: number | null;
    fee: number | null;
    registrationDeadline: string | null;
    formFields: FormField[];
    entryMode: 'INDIVIDUAL' | 'TEAM';
    teamMin: number | null;
    teamMax: number | null;
    isJoint?: boolean;
    [key: string]: unknown;
}
export interface RegistrationRow {
    id: string;
    programmeId: string;
    userId: string;
    paymentStatus: 'NOT_REQUIRED' | 'PENDING' | 'PAID';
    amountPaid: number;
    checkedInAt: string | null;
    [key: string]: unknown;
}
export interface MemberRow {
    id: string;
    firstName: string;
    lastName: string;
    raNumber: string;
    churchId: string | null;
    status?: string;
}

export const getProgramme = async (id: string): Promise<ProgrammeRow> => {
    const { data } = await supabase.from('programmes').select('*').eq('id', id).single();
    if (!data) throw new AppError('Programme not found', 404);
    return data as ProgrammeRow;
};

/** Visible to members only once published (and after, for history). */
export const canSee = (req: Request, p: ProgrammeRow) => isAssociationLevel(req.user.role) || p.status !== 'DRAFT';

export const loadMembers = async (ids: string[]): Promise<MemberRow[]> => {
    if (ids.length === 0) return [];
    const { data } = await supabase
        .from('users')
        .select('id, firstName, lastName, raNumber, churchId, status')
        .in('id', ids);
    return (data ?? []) as MemberRow[];
};

/** A church admin may only act on members of their own church; association-level may act on anyone. */
export const assertChurchScope = (req: Request, members: MemberRow[]) => {
    if (isAssociationLevel(req.user.role)) return;
    if (members.some((m) => m.churchId !== req.user.churchId)) {
        throw new AppError('You can only manage members of your own church.', 403);
    }
};
