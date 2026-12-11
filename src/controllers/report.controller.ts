import { Request, Response, NextFunction } from 'express';
import { supabase } from '../config/supabase.js';
import { catchAsync } from '../utils/catchAsync.js';
import { AppError } from '../utils/AppError.js';
import { presentForAdmin, presentForMember } from '../domain/resultView.js';

interface Stats {
    total: number;
    passed: number;
    failed: number;
    /** Submitted but LTC/Hiking not yet assessed — counted in `total`, never as a failure. */
    pending: number;
    totalScore: number;
    avgScore: number;
}

interface Group {
    members: unknown[];
    stats: Stats;
}

const newGroup = (): Group => ({
    members: [],
    stats: { total: 0, passed: 0, failed: 0, pending: 0, avgScore: 0, totalScore: 0 },
});

/** Adds one (already presented) attempt to a report group. Averages cover assessed attempts only. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- dynamic shape from an untyped select
function addToGroup(group: Group, a: Record<string, any>) {
    const assessed = a.outcome === 'PASSED' || a.outcome === 'FAILED';
    group.members.push({
        attemptId: a.id,
        name: `${a.users.firstName} ${a.users.lastName}`,
        raNumber: a.users.raNumber,
        score: assessed ? a.score : null,
        passed: assessed ? a.outcome === 'PASSED' : null,
        outcome: a.outcome,
        date: a.submittedAt,
    });

    const s = group.stats;
    s.total++;
    if (a.outcome === 'PASSED') s.passed++;
    else if (a.outcome === 'FAILED') s.failed++;
    else s.pending++;
    if (assessed) s.totalScore += a.score || 0;
    const assessedCount = s.passed + s.failed;
    s.avgScore = assessedCount > 0 ? Math.round(s.totalScore / assessedCount) : 0;
}

const ensure = <T>(obj: Record<string, T>, key: string, make: () => T): T => (obj[key] ??= make());

export const getGlobalReport = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
    const { data: attempts, error } = await supabase
        .from('exam_attempts')
        .select(
            `
            *,
            users:userId!inner (firstName, lastName, raNumber, churchId, rankId, churches:churchId(name), ranks:rankId(name, level)),
            exams:examId!inner (title, passMark)
        `,
        )
        .is('exams.organisationId', null) // the association's report never includes an organisation's exams
        .eq('isWithheld', false)
        .eq('status', 'SUBMITTED');

    if (error) return next(new AppError(error.message, 500));

    const rawData = attempts.map(presentForAdmin);

    // Church -> Exam -> Rank
    const report: Record<string, Record<string, Record<string, Group>>> = {};
    for (const a of rawData) {
        const church = ensure(report, a.users?.churches?.name || 'Unknown Church', () => ({}));
        const exam = ensure(church, a.exams?.title || 'Unknown Exam', () => ({}));
        addToGroup(ensure(exam, a.users?.ranks?.name || 'Unknown Rank', newGroup), a);
    }

    res.status(200).json({ status: 'success', data: { report, rawData } });
});

export const getChurchReport = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
    const churchId = req.user.churchId;
    if (!churchId) return next(new AppError('No church associated with this admin.', 403));

    const { data: attempts, error } = await supabase
        .from('exam_attempts')
        .select(
            `
            *,
            users:userId!inner (firstName, lastName, raNumber, churchId, rankId, ranks:rankId(name, level)),
            exams:examId!inner (title, passMark, resultsReleased)
        `,
        )
        .eq('users.churchId', churchId)
        .is('exams.organisationId', null)
        .eq('exams.resultsReleased', true) // Church admins only see released reports
        .eq('isWithheld', false)
        .eq('status', 'SUBMITTED');

    if (error) return next(new AppError(error.message, 500));

    const rawData = attempts.map((a) => presentForMember(a, true));

    // Exam -> Rank
    const report: Record<string, Record<string, Group>> = {};
    for (const a of rawData) {
        const exam = ensure(report, a.exams?.title || 'Unknown Exam', () => ({}));
        addToGroup(ensure(exam, a.users?.ranks?.name || 'Unknown Rank', newGroup), a);
    }

    res.status(200).json({ status: 'success', data: { report, rawData } });
});
