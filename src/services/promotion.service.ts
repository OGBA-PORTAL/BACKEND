import { supabase } from '../config/supabase.js';
import { Candidate, Plan, planPromotions } from '../domain/promotion.js';

interface RankRow {
    id: string;
    name: string;
    level: number;
}
interface UserRow {
    id: string;
    firstName: string;
    lastName: string;
    raNumber: string;
    rankId: string | null;
    churchId: string | null;
    role?: string;
}

export interface PromotionLine {
    userId: string;
    attemptId: string;
    name: string;
    raNumber: string;
    churchId: string | null;
    fromRankId: string | null;
    fromRank: string;
    toRankId: string;
    toRank: string;
}

/** Everyone who qualifies right now, with names and ranks for the preview, and a count of passes that do not apply. */
export async function buildPromotionPlan(
    organisationId: string | null = null,
): Promise<{ lines: PromotionLine[]; skipped: Plan['skipped'] }> {
    const { data: attempts } = await supabase
        .from('exam_attempts')
        .select('id, userId, examId, status, passed, assessedAt, isWithheld')
        .eq('status', 'SUBMITTED')
        .eq('passed', true);
    const list = attempts ?? [];
    if (list.length === 0) return { lines: [], skipped: [] };

    const userIds = [...new Set(list.map((a) => a.userId))];
    const examIds = [...new Set(list.map((a) => a.examId))];
    const [{ data: users }, { data: exams }, { data: ranks }] = await Promise.all([
        supabase.from('users').select('id, firstName, lastName, raNumber, rankId, churchId, role').in('id', userIds),
        supabase.from('exams').select('id, rankId, resultsReleased, organisationId').in('id', examIds),
        supabase.from('ranks').select('id, name, level'),
    ]);
    const rankById = new Map(((ranks ?? []) as RankRow[]).map((r) => [r.id, r]));
    const userById = new Map(((users ?? []) as UserRow[]).map((u) => [u.id, u]));
    const examById = new Map((exams ?? []).map((e) => [e.id, e]));

    const candidates: Candidate[] = [];
    for (const a of list) {
        const u = userById.get(a.userId);
        const e = examById.get(a.examId);
        const examRank = e?.rankId ? rankById.get(e.rankId) : undefined;
        if (!u || !e || !examRank) continue;
        // the association promotes its own members on its own exams; an organisation promotes only its outside candidates
        if ((e.organisationId ?? null) !== organisationId) continue;
        if (organisationId ? u.role !== 'EXTERNAL' : u.role === 'EXTERNAL') continue;
        candidates.push({
            attemptId: a.id,
            userId: a.userId,
            memberLevel: u.rankId ? (rankById.get(u.rankId)?.level ?? null) : null,
            examLevel: examRank.level,
            examRankId: examRank.id,
            status: a.status,
            passed: a.passed,
            assessedAt: a.assessedAt,
            isWithheld: a.isWithheld,
            resultsReleased: e.resultsReleased,
        });
    }
    const plan = planPromotions(candidates);
    const lines = plan.promotions.map((p) => {
        const u = userById.get(p.userId)!;
        return {
            userId: p.userId,
            attemptId: p.attemptId,
            name: `${u.firstName} ${u.lastName}`,
            raNumber: u.raNumber,
            churchId: u.churchId,
            fromRankId: u.rankId,
            fromRank: u.rankId ? (rankById.get(u.rankId)?.name ?? '') : 'No rank yet',
            toRankId: p.toRankId,
            toRank: rankById.get(p.toRankId)?.name ?? '',
        };
    });
    return { lines: lines.sort((a, b) => a.name.localeCompare(b.name)), skipped: plan.skipped };
}

/**
 * Applies the plan. Each member's rank is changed only if it is still the rank the plan saw, so running twice
 * (or two admins at once) can never promote anyone twice.
 */
export async function applyPromotions(
    lines: PromotionLine[],
    ctx: { programmeId: string | null; programmeTitle: string; actorId: string },
): Promise<PromotionLine[]> {
    const done: PromotionLine[] = [];
    for (const l of lines) {
        let q = supabase.from('users').update({ rankId: l.toRankId }).eq('id', l.userId);
        q = l.fromRankId ? q.eq('rankId', l.fromRankId) : q.is('rankId', null);
        const { data: changed } = await q.select('id');
        if (!changed || changed.length === 0) continue; // someone else got there first
        const { error } = await supabase.from('rank_promotions').insert({
            programmeId: ctx.programmeId,
            userId: l.userId,
            attemptId: l.attemptId,
            fromRankId: l.fromRankId,
            toRankId: l.toRankId,
            promotedBy: ctx.actorId,
            createdAt: new Date().toISOString(),
        });
        if (error) {
            // History failed: put the rank back rather than promote without a record
            await supabase.from('users').update({ rankId: l.fromRankId }).eq('id', l.userId);
            continue;
        }
        done.push(l);
    }
    if (done.length > 0) {
        await supabase.from('notifications').insert(
            done.map((l) => ({
                userId: l.userId,
                title: `Promoted to ${l.toRank}`,
                message: `Congratulations! After ${ctx.programmeTitle} you are now ${l.toRank}. Your next exam is for the next rank.`,
                type: 'SUCCESS',
            })),
        );
    }
    return done;
}
