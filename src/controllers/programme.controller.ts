import { NextFunction, Request, Response } from 'express';
import { supabase } from '../config/supabase.js';
import {
    BLOCK_MESSAGES,
    initialPaymentStatus,
    isPaid,
    paymentStatusAfter,
    registrationBlock,
    tallyByChurch,
} from '../domain/programmes.js';
import { FormField, validateResponses } from '../domain/programmeForm.js';
import { isAssociationLevel } from '../domain/roles.js';
import { AppError } from '../utils/AppError.js';
import { catchAsync } from '../utils/catchAsync.js';
import { logAudit } from '../utils/auditLogger.js';

interface ProgrammeRow {
    id: string;
    title: string;
    status: 'DRAFT' | 'PUBLISHED' | 'CLOSED' | 'CANCELLED';
    capacity: number | null;
    fee: number | null;
    registrationDeadline: string | null;
    formFields: FormField[];
    [key: string]: unknown;
}
interface RegistrationRow {
    id: string;
    programmeId: string;
    userId: string;
    paymentStatus: 'NOT_REQUIRED' | 'PENDING' | 'PAID';
    amountPaid: number;
    checkedInAt: string | null;
    [key: string]: unknown;
}
interface MemberRow {
    id: string;
    firstName: string;
    lastName: string;
    raNumber: string;
    churchId: string | null;
    status?: string;
}

const getProgramme = async (id: string): Promise<ProgrammeRow> => {
    const { data } = await supabase.from('programmes').select('*').eq('id', id).single();
    if (!data) throw new AppError('Programme not found', 404);
    return data as ProgrammeRow;
};

/** Visible to members only once published (and after, for history). */
const canSee = (req: Request, p: ProgrammeRow) => isAssociationLevel(req.user.role) || p.status !== 'DRAFT';

const loadMembers = async (ids: string[]): Promise<MemberRow[]> => {
    if (ids.length === 0) return [];
    const { data } = await supabase
        .from('users')
        .select('id, firstName, lastName, raNumber, churchId, status')
        .in('id', ids);
    return (data ?? []) as MemberRow[];
};

/** A church admin may only act on members of their own church; association-level may act on anyone. */
const assertChurchScope = (req: Request, members: MemberRow[]) => {
    if (isAssociationLevel(req.user.role)) return;
    if (members.some((m) => m.churchId !== req.user.churchId)) {
        throw new AppError('You can only manage members of your own church.', 403);
    }
};

// ---------- programmes ----------

export const listProgrammes = catchAsync(async (req: Request, res: Response) => {
    let q = supabase.from('programmes').select('*').order('startsAt', { ascending: false });
    if (!isAssociationLevel(req.user.role)) q = q.neq('status', 'DRAFT');
    const { data: programmes, error } = await q;
    if (error) throw new AppError(error.message, 500);

    const ids = (programmes ?? []).map((p) => p.id);
    const [{ data: regs }, { data: guests }] = await Promise.all([
        ids.length
            ? supabase
                  .from('programme_registrations')
                  .select('programmeId, userId, paymentStatus, checkedInAt, responses')
                  .in('programmeId', ids)
            : { data: [] },
        ids.length ? supabase.from('programme_guests').select('programmeId').in('programmeId', ids) : { data: [] },
    ]);
    const list = (programmes ?? []).map((p) => {
        const mine = (regs ?? []).find((r) => r.programmeId === p.id && r.userId === req.user.id);
        return {
            ...p,
            registeredCount: (regs ?? []).filter((r) => r.programmeId === p.id).length,
            guestCount: (guests ?? []).filter((g) => g.programmeId === p.id).length,
            myRegistration: mine
                ? { paymentStatus: mine.paymentStatus, checkedIn: !!mine.checkedInAt, responses: mine.responses ?? {} }
                : null,
        };
    });
    res.json({ status: 'success', results: list.length, data: { programmes: list } });
});

export const getProgrammeHandler = catchAsync(async (req: Request, res: Response) => {
    const p = await getProgramme(String(req.params.id));
    if (!canSee(req, p)) throw new AppError('Programme not found', 404);
    res.json({ status: 'success', data: { programme: p } });
});

export const createProgramme = catchAsync(async (req: Request, res: Response) => {
    const { data, error } = await supabase
        .from('programmes')
        .insert({ ...req.body, createdBy: req.user.id })
        .select()
        .single();
    if (error) throw new AppError(error.message, 500);
    await logAudit({
        userId: req.user.id,
        action: 'CREATE_PROGRAMME',
        resource: 'programmes',
        resourceId: data.id,
        details: { title: data.title },
        req,
    });
    res.status(201).json({ status: 'success', data: { programme: data } });
});

export const updateProgramme = catchAsync(async (req: Request, res: Response) => {
    const current = await getProgramme(String(req.params.id));
    // Raising the fee after people registered would silently change what they owe; lowering capacity below headcount is a mistake.
    if (req.body.capacity !== undefined && req.body.capacity !== null) {
        const { data: regs } = await supabase
            .from('programme_registrations')
            .select('id')
            .eq('programmeId', current.id);
        if ((regs ?? []).length > req.body.capacity)
            throw new AppError('Capacity cannot be lower than the number already registered.', 409);
    }
    const { data, error } = await supabase
        .from('programmes')
        .update({ ...req.body, updatedAt: new Date().toISOString() })
        .eq('id', current.id)
        .select()
        .single();
    if (error) throw new AppError(error.message, 500);
    await logAudit({
        userId: req.user.id,
        action: 'UPDATE_PROGRAMME',
        resource: 'programmes',
        resourceId: current.id,
        details: req.body,
        req,
    });
    res.json({ status: 'success', data: { programme: data } });
});

export const deleteProgramme = catchAsync(async (req: Request, res: Response) => {
    const p = await getProgramme(String(req.params.id));
    const { data: regs } = await supabase.from('programme_registrations').select('id').eq('programmeId', p.id).limit(1);
    if ((regs ?? []).length > 0)
        throw new AppError('This programme already has registrations. Cancel it instead of deleting it.', 409);
    await supabase.from('programme_guests').delete().eq('programmeId', p.id);
    await supabase.from('programmes').delete().eq('id', p.id);
    await logAudit({
        userId: req.user.id,
        action: 'DELETE_PROGRAMME',
        resource: 'programmes',
        resourceId: p.id,
        details: { title: p.title },
        req,
    });
    res.status(204).end();
});

// ---------- registrations ----------

export const registerForProgramme = catchAsync(async (req: Request, res: Response) => {
    const p = await getProgramme(String(req.params.id));
    if (!canSee(req, p)) throw new AppError('Programme not found', 404);

    // Normalise the three request shapes to one list of { userId, responses }
    const entries: { userId: string; responses: Record<string, unknown> }[] = req.body.entries
        ? req.body.entries
        : (req.body.userIds ?? [req.user.id]).map((userId: string) => ({
              userId,
              responses: req.body.responses ?? {},
          }));
    const unique = new Map(entries.map((e) => [e.userId, e]));
    const userIds = [...unique.keys()];
    const others = userIds.filter((id) => id !== req.user.id);
    if (others.length > 0 && req.user.role === 'RA') throw new AppError('You can only register yourself.', 403);

    const members = await loadMembers(userIds);
    if (members.length !== userIds.length) throw new AppError('Some members were not found.', 404);
    assertChurchScope(req, members);
    const inactive = members.find((m) => m.status !== 'ACTIVE');
    if (inactive) throw new AppError(`${inactive.firstName} ${inactive.lastName} is not an active member.`, 400);

    const { data: existing } = await supabase.from('programme_registrations').select('userId').eq('programmeId', p.id);
    const already = new Set((existing ?? []).map((r) => r.userId));
    const fresh = userIds.filter((id) => !already.has(id));

    if (fresh.length > 0) {
        const block = registrationBlock(p, already.size, new Date(), fresh.length);
        if (block) throw new AppError(BLOCK_MESSAGES[block], block === 'FULL' ? 409 : 400);
        const answers = new Map<string, Record<string, unknown>>();
        for (const userId of fresh) {
            const checked = validateResponses(p.formFields ?? [], unique.get(userId)!.responses);
            if (!checked.ok) {
                const m = members.find((x) => x.id === userId)!;
                const who = userIds.length > 1 ? `${m.firstName} ${m.lastName}: ` : '';
                throw new AppError(`${who}${Object.values(checked.errors)[0]}`, 400);
            }
            answers.set(userId, checked.clean);
        }
        const { error } = await supabase.from('programme_registrations').insert(
            fresh.map((userId) => ({
                responses: answers.get(userId),
                programmeId: p.id,
                userId,
                registeredBy: req.user.id,
                paymentStatus: initialPaymentStatus(p),
                amountPaid: 0,
            })),
        );
        if (error) throw new AppError('Could not register. Please try again.', 500);
        await logAudit({
            userId: req.user.id,
            action: 'PROGRAMME_REGISTER',
            resource: 'programmes',
            resourceId: p.id,
            details: { count: fresh.length },
            req,
        });
    }
    res.status(fresh.length ? 201 : 200).json({
        status: 'success',
        data: {
            registered: fresh.length,
            alreadyRegistered: userIds.length - fresh.length,
            feeDue: isPaid(p) ? p.fee : 0,
        },
    });
});

/** A member (or their church admin) corrects the answers they gave at registration. */
export const updateResponses = catchAsync(async (req: Request, res: Response) => {
    const p = await getProgramme(String(req.params.id));
    const userId = String(req.params.userId);
    if (userId !== req.user.id) {
        if (req.user.role === 'RA') throw new AppError('You can only edit your own registration.', 403);
        assertChurchScope(req, await loadMembers([userId]));
    }
    if (p.status === 'CANCELLED') throw new AppError('This programme has been cancelled.', 400);
    const { data: reg } = await supabase
        .from('programme_registrations')
        .select('id')
        .eq('programmeId', p.id)
        .eq('userId', userId)
        .single();
    if (!reg) throw new AppError('Registration not found', 404);
    const checked = validateResponses(p.formFields ?? [], req.body.responses);
    if (!checked.ok) throw new AppError(Object.values(checked.errors)[0], 400);
    await supabase.from('programme_registrations').update({ responses: checked.clean }).eq('id', reg.id);
    res.json({ status: 'success', data: { responses: checked.clean } });
});

export const unregister = catchAsync(async (req: Request, res: Response) => {
    const p = await getProgramme(String(req.params.id));
    const userId = String(req.params.userId);
    if (userId !== req.user.id) {
        if (req.user.role === 'RA') throw new AppError('You can only cancel your own registration.', 403);
        assertChurchScope(req, await loadMembers([userId]));
    }
    const { data: reg } = await supabase
        .from('programme_registrations')
        .select('*')
        .eq('programmeId', p.id)
        .eq('userId', userId)
        .single();
    if (!reg) throw new AppError('Registration not found', 404);
    if (reg.checkedInAt || Number(reg.amountPaid) > 0) {
        throw new AppError('This registration has a payment or attendance recorded and cannot be cancelled.', 409);
    }
    await supabase.from('programme_registrations').delete().eq('id', reg.id);
    await logAudit({
        userId: req.user.id,
        action: 'PROGRAMME_UNREGISTER',
        resource: 'programmes',
        resourceId: p.id,
        details: { userId },
        req,
    });
    res.status(204).end();
});

/** Registrations with member details. Church admins always see only their own church. */
const loadRegister = async (req: Request, programmeId: string) => {
    const { data: regs } = await supabase.from('programme_registrations').select('*').eq('programmeId', programmeId);
    const registrations = (regs ?? []) as RegistrationRow[];
    const members = await loadMembers(registrations.map((r) => r.userId));
    const { data: churches } = await supabase.from('churches').select('id, name');
    const churchName = new Map((churches ?? []).map((c) => [c.id as string, c.name as string]));
    const scope = isAssociationLevel(req.user.role)
        ? ((req.query.churchId as string | undefined) ?? null)
        : req.user.churchId;
    return registrations
        .map((r) => {
            const m = members.find((x) => x.id === r.userId);
            return { ...r, member: m ?? null, churchName: m?.churchId ? (churchName.get(m.churchId) ?? '') : '' };
        })
        .filter((r) => !scope || r.member?.churchId === scope);
};

export const listRegistrations = catchAsync(async (req: Request, res: Response) => {
    const p = await getProgramme(String(req.params.id));
    const rows = await loadRegister(req, p.id);
    res.json({ status: 'success', results: rows.length, data: { registrations: rows } });
});

export const programmeReport = catchAsync(async (req: Request, res: Response) => {
    const p = await getProgramme(String(req.params.id));
    const rows = await loadRegister(req, p.id);
    const byChurch = tallyByChurch(
        rows.map((r) => ({
            churchId: r.member?.churchId ?? null,
            churchName: r.churchName || 'Unknown',
            checkedIn: !!r.checkedInAt,
            paymentStatus: r.paymentStatus,
            amountPaid: Number(r.amountPaid),
        })),
    );
    const { data: guests } = await supabase.from('programme_guests').select('id').eq('programmeId', p.id);
    const totals = byChurch.reduce(
        (a, c) => ({
            registered: a.registered + c.registered,
            attended: a.attended + c.attended,
            paid: a.paid + c.paid,
            collected: a.collected + c.collected,
        }),
        { registered: 0, attended: 0, paid: 0, collected: 0 },
    );
    res.json({
        status: 'success',
        data: { programme: p, totals: { ...totals, guests: (guests ?? []).length }, byChurch },
    });
});

// ---------- payment & check-in ----------

export const recordPayment = catchAsync(async (req: Request, res: Response) => {
    const p = await getProgramme(String(req.params.id));
    if (!isPaid(p)) throw new AppError('This programme is free.', 400);
    const userId = String(req.params.userId);
    assertChurchScope(req, await loadMembers([userId]));
    const { data: reg } = await supabase
        .from('programme_registrations')
        .select('*')
        .eq('programmeId', p.id)
        .eq('userId', userId)
        .single();
    if (!reg) throw new AppError('Registration not found', 404);

    const total = Number(reg.amountPaid) + req.body.amount;
    const status = paymentStatusAfter(Number(p.fee), total);
    const { data, error } = await supabase
        .from('programme_registrations')
        .update({
            amountPaid: total,
            paymentStatus: status,
            paidAt: status === 'PAID' ? new Date().toISOString() : null,
            paymentNote: req.body.note ?? reg.paymentNote ?? null,
            paymentRecordedBy: req.user.id,
        })
        .eq('id', reg.id)
        .select()
        .single();
    if (error) throw new AppError('Could not record the payment.', 500);
    await logAudit({
        userId: req.user.id,
        action: 'RECORD_PAYMENT',
        resource: 'programmes',
        resourceId: p.id,
        details: { userId, amount: req.body.amount, total, status },
        req,
    });
    res.json({ status: 'success', data: { registration: data } });
});

/** Idempotent: scanning the same card twice reports "already checked in" instead of failing. */
export const checkIn = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
    const p = await getProgramme(String(req.params.id));
    if (p.status === 'CANCELLED' || p.status === 'DRAFT')
        return next(new AppError('Check-in is not available for this programme.', 400));
    const { data: member } = await supabase
        .from('users')
        .select('id, firstName, lastName, raNumber, churchId')
        .eq('raNumber', req.body.raNumber)
        .single();
    if (!member) return next(new AppError('No member found with that RA number.', 404));
    assertChurchScope(req, [member as MemberRow]);

    const { data: reg } = await supabase
        .from('programme_registrations')
        .select('*')
        .eq('programmeId', p.id)
        .eq('userId', member.id)
        .single();
    if (!reg)
        return next(new AppError(`${member.firstName} ${member.lastName} is not registered for this programme.`, 404));

    const alreadyCheckedIn = !!reg.checkedInAt;
    if (!alreadyCheckedIn) {
        await supabase
            .from('programme_registrations')
            .update({ checkedInAt: new Date().toISOString(), checkedInBy: req.user.id })
            .eq('id', reg.id);
    }
    res.json({
        status: 'success',
        data: {
            alreadyCheckedIn,
            paymentOutstanding: isPaid(p) && reg.paymentStatus !== 'PAID',
            member: { firstName: member.firstName, lastName: member.lastName, raNumber: member.raNumber },
        },
    });
});

// ---------- guests (Lydia Ambassadors etc.) ----------

export const listGuests = catchAsync(async (req: Request, res: Response) => {
    const { data } = await supabase
        .from('programme_guests')
        .select('*')
        .eq('programmeId', String(req.params.id))
        .order('createdAt', { ascending: true });
    res.json({ status: 'success', results: (data ?? []).length, data: { guests: data ?? [] } });
});

export const addGuests = catchAsync(async (req: Request, res: Response) => {
    const p = await getProgramme(String(req.params.id));
    if (!p.isJoint) throw new AppError('Guests can only be added to joint programmes.', 400);
    const rows = (req.body.names as string[]).map((name) => ({
        programmeId: p.id,
        name,
        addedBy: req.user.id,
        ...(req.body.organisation ? { organisation: req.body.organisation } : {}),
    }));
    const { error } = await supabase.from('programme_guests').insert(rows);
    if (error) throw new AppError('Could not add guests.', 500);
    res.status(201).json({ status: 'success', data: { added: rows.length } });
});

export const removeGuest = catchAsync(async (req: Request, res: Response) => {
    await supabase
        .from('programme_guests')
        .delete()
        .eq('id', String(req.params.userId))
        .eq('programmeId', String(req.params.id));
    res.status(204).end();
});

// ---------- poster image ----------

const IMAGE_TYPES: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const BUCKET = 'programme-images';

export const uploadImage = catchAsync(async (req: Request, res: Response) => {
    const p = await getProgramme(String(req.params.id));
    const ext = IMAGE_TYPES[(req.headers['content-type'] ?? '').split(';')[0]];
    if (!ext || !Buffer.isBuffer(req.body) || req.body.length === 0) {
        throw new AppError('Send a JPEG, PNG or WebP image (max 3 MB).', 400);
    }
    // Idempotent: creating an existing bucket just errors, which we ignore.
    await supabase.storage.createBucket(BUCKET, { public: true, fileSizeLimit: 3 * 1024 * 1024 });
    const path = `${p.id}/${Date.now()}.${ext}`;
    const { error } = await supabase.storage
        .from(BUCKET)
        .upload(path, req.body, { contentType: `image/${ext === 'jpg' ? 'jpeg' : ext}` });
    if (error) throw new AppError('Could not store the image.', 502);
    const imageUrl = supabase.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
    await supabase.from('programmes').update({ imageUrl, updatedAt: new Date().toISOString() }).eq('id', p.id);
    await logAudit({ userId: req.user.id, action: 'PROGRAMME_IMAGE', resource: 'programmes', resourceId: p.id, req });
    res.json({ status: 'success', data: { imageUrl } });
});
