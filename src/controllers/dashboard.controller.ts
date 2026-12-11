import { Request, Response } from 'express';
import { supabase } from '../config/supabase.js';
import { catchAsync } from '../utils/catchAsync.js';

export const getDashboardStats = catchAsync(async (req: Request, res: Response) => {
    // Parallel fetching for performance
    const [
        { count: raCount },
        { count: churchAdminCount },
        { count: churchCount },
        { count: examCount },
        { count: attemptCount },
        { data: rankBreakdownData },
    ] = await Promise.all([
        supabase.from('users').select('*', { count: 'exact', head: true }).eq('role', 'RA'),
        supabase.from('users').select('*', { count: 'exact', head: true }).eq('role', 'CHURCH_ADMIN'),
        supabase.from('churches').select('*', { count: 'exact', head: true }),
        supabase
            .from('exams')
            .select('*', { count: 'exact', head: true })
            .eq('status', 'PUBLISHED')
            .is('organisationId', null),
        supabase
            .from('exam_attempts')
            .select('*, exams:examId!inner(organisationId)', { count: 'exact', head: true })
            .eq('status', 'SUBMITTED')
            .is('exams.organisationId', null),
        supabase.from('users').select('rankId, ranks:rankId(id, name, level)').in('role', ['RA', 'CHURCH_ADMIN']),
    ]);

    // Build rank breakdown: group RA users by rank
    const rankMap: Record<string, { id: string; name: string; level: number; count: number }> = {};
    ((rankBreakdownData || []) as unknown as { ranks: { id: string; name: string; level: number } | null }[]).forEach(
        (u) => {
            const id = u.ranks?.id || 'unranked';
            const name = u.ranks?.name || 'N/A (Candidate)';
            const level = u.ranks?.level ?? 0;

            if (!rankMap[id]) {
                rankMap[id] = { id, name, level, count: 0 };
            }
            rankMap[id].count++;
        },
    );
    const rankBreakdown = Object.values(rankMap).sort((a, b) => a.level - b.level);

    res.status(200).json({
        status: 'success',
        data: {
            totalRAs: raCount || 0,
            totalChurchAdmins: churchAdminCount || 0,
            totalMembers: (raCount || 0) + (churchAdminCount || 0),
            totalChurches: churchCount || 0,
            activeExams: examCount || 0,
            examsTaken: attemptCount || 0,
            rankBreakdown,
        },
    });
});
