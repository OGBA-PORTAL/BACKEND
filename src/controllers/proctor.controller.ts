import { Request, Response } from 'express';
import { supabase } from '../config/supabase.js';
import { isPastDeadline } from '../domain/attemptTiming.js';
import { cameraStatusFor, evaluateEvent, MAX_VIOLATIONS } from '../domain/proctoring.js';
import { isAssociationLevel } from '../domain/roles.js';
import { gradeAndSubmit } from '../services/attemptGrading.service.js';
import { saveSnapshot, signedUrls } from '../services/proctor.service.js';
import { AppError } from '../utils/AppError.js';
import { catchAsync } from '../utils/catchAsync.js';
import { logAudit } from '../utils/auditLogger.js';

/** POST /exams/attempts/:attemptId/proctor — the browser reports what its camera/tab checks saw. */
export const recordEvent = catchAsync(async (req: Request, res: Response) => {
    const attemptId = String(req.params.attemptId);
    const { type, detail, snapshot, answers } = req.body;

    const { data: attempt } = await supabase
        .from('exam_attempts')
        .select('id, userId, status, startedAt, questions, answers, violationCount, exams(duration)')
        .eq('id', attemptId)
        .eq('userId', req.user.id)
        .single();
    if (!attempt) throw new AppError('Attempt not found', 404);
    if (attempt.status !== 'STARTED') throw new AppError('This attempt is already submitted.', 409);
    const duration = (attempt.exams as unknown as { duration: number } | null)?.duration;
    if (isPastDeadline(attempt.startedAt, duration)) throw new AppError('The time for this attempt is over.', 409);

    // Camera status events only set how the attempt was monitored.
    const camera = cameraStatusFor(type);
    if (camera) await supabase.from('exam_attempts').update({ cameraStatus: camera }).eq('id', attemptId);

    const { data: last } = await supabase
        .from('proctor_events')
        .select('createdAt')
        .eq('attemptId', attemptId)
        .eq('counted', true)
        .order('createdAt', { ascending: false })
        .limit(1);
    const lastCountedAt = last?.[0]?.createdAt ? new Date(last[0].createdAt) : null;
    const result = evaluateEvent(type, Number(attempt.violationCount ?? 0), lastCountedAt);

    const snapshotPath = result.counted && snapshot ? await saveSnapshot(attemptId, type, snapshot) : null;
    await supabase.from('proctor_events').insert({
        attemptId,
        userId: req.user.id,
        type,
        counted: result.counted,
        detail: detail ?? null,
        snapshotPath,
        createdAt: new Date().toISOString(),
    });

    let autoSubmitted = false;
    if (result.counted) {
        await supabase.from('exam_attempts').update({ violationCount: result.violationCount }).eq('id', attemptId);
        if (result.autoSubmit) {
            // The client's latest answers (if sent) count; otherwise what was autosaved.
            await gradeAndSubmit({
                attemptId,
                questionIds: attempt.questions || [],
                answers: answers ?? attempt.answers ?? {},
                extra: { autoSubmitted: true },
            });
            autoSubmitted = true;
            await logAudit({
                userId: req.user.id,
                action: 'EXAM_AUTO_SUBMITTED',
                resource: 'exam_attempts',
                resourceId: attemptId,
                details: { type, violations: result.violationCount },
                req,
            });
        }
    }

    res.json({
        status: 'success',
        data: {
            counted: result.counted,
            violationCount: result.violationCount,
            remaining: result.remaining,
            max: MAX_VIOLATIONS,
            autoSubmitted,
        },
    });
});

/** GET /exams/attempts/:attemptId/proctor — timeline and snapshots for reviewers (church admins: own church only). */
export const reviewAttempt = catchAsync(async (req: Request, res: Response) => {
    const attemptId = String(req.params.attemptId);
    const { data: attempt } = await supabase
        .from('exam_attempts')
        .select('id, userId, status, violationCount, cameraStatus, autoSubmitted')
        .eq('id', attemptId)
        .single();
    if (!attempt) throw new AppError('Attempt not found', 404);
    const { data: member } = await supabase
        .from('users')
        .select('firstName, lastName, raNumber, churchId')
        .eq('id', attempt.userId)
        .single();
    if (!isAssociationLevel(req.user.role) && member?.churchId !== req.user.churchId)
        throw new AppError('Attempt not found', 404);

    const { data: events } = await supabase
        .from('proctor_events')
        .select('*')
        .eq('attemptId', attemptId)
        .order('createdAt', { ascending: true });
    const urls = await signedUrls((events ?? []).map((e) => e.snapshotPath).filter((p): p is string => !!p));
    res.json({
        status: 'success',
        data: {
            attempt: { ...attempt, member },
            events: (events ?? []).map((e) => ({
                ...e,
                snapshotUrl: e.snapshotPath ? (urls.get(e.snapshotPath) ?? null) : null,
            })),
        },
    });
});
