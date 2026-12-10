import { Request, Response } from 'express';
import { supabase } from '../config/supabase.js';
import { getProgramme, ProgrammeRow } from '../services/programmeAccess.js';
import { applyPromotions, buildPromotionPlan } from '../services/promotion.service.js';
import { AppError } from '../utils/AppError.js';
import { catchAsync } from '../utils/catchAsync.js';
import { logAudit } from '../utils/auditLogger.js';

const raWeek = async (id: string): Promise<ProgrammeRow> => {
    const p = await getProgramme(id);
    if (p.type !== 'RA_WEEK') throw new AppError('Promotions are done at RA Week.', 400);
    if (p.status === 'DRAFT' || p.status === 'CANCELLED') throw new AppError('This RA Week is not open.', 400);
    return p;
};

/** Who would be promoted right now. Changes nothing. */
export const previewPromotions = catchAsync(async (req: Request, res: Response) => {
    await raWeek(String(req.params.id));
    const { lines, skipped } = await buildPromotionPlan();
    res.json({
        status: 'success',
        data: {
            promotions: lines,
            skipped: {
                alreadyPromoted: skipped.filter((s) => s.reason === 'NOT_NEXT_RANK').length,
                notFinal: skipped.filter((s) => s.reason === 'NOT_FINAL').length,
                withheldOrUnreleased: skipped.filter((s) => s.reason === 'WITHHELD' || s.reason === 'NOT_RELEASED')
                    .length,
            },
        },
    });
});

export const runPromotions = catchAsync(async (req: Request, res: Response) => {
    const p = await raWeek(String(req.params.id));
    const { lines } = await buildPromotionPlan();
    const done = await applyPromotions(lines, { programmeId: p.id, programmeTitle: p.title, actorId: req.user.id });
    await logAudit({
        userId: req.user.id,
        action: 'RANK_PROMOTIONS',
        resource: 'programmes',
        resourceId: p.id,
        details: { promoted: done.length, userIds: done.map((d) => d.userId) },
        req,
    });
    res.json({ status: 'success', data: { promoted: done.length } });
});

/** Who was promoted at this RA Week. */
export const listPromotions = catchAsync(async (req: Request, res: Response) => {
    const p = await getProgramme(String(req.params.id));
    const { data: rows } = await supabase
        .from('rank_promotions')
        .select('userId, fromRankId, toRankId, createdAt')
        .eq('programmeId', p.id)
        .order('createdAt', { ascending: true });
    const ids = [...new Set((rows ?? []).map((r) => r.userId))];
    const [{ data: users }, { data: ranks }] = await Promise.all([
        ids.length ? supabase.from('users').select('id, firstName, lastName, raNumber').in('id', ids) : { data: [] },
        supabase.from('ranks').select('id, name'),
    ]);
    const list = (rows ?? []).map((r) => {
        const u = (users ?? []).find((x) => x.id === r.userId);
        return {
            ...r,
            name: u ? `${u.firstName} ${u.lastName}` : '',
            raNumber: u?.raNumber ?? '',
            fromRank: (ranks ?? []).find((x) => x.id === r.fromRankId)?.name ?? 'No rank yet',
            toRank: (ranks ?? []).find((x) => x.id === r.toRankId)?.name ?? '',
        };
    });
    res.json({ status: 'success', results: list.length, data: { promotions: list } });
});
