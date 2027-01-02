import { releaseFee } from '../services/examFee.service.js';
import { logger } from '../lib/logger.js';
import { cleanAssessmentScore, computeResult, HIKING_MAX, LTC_MAX } from '../domain/grading.js';
import { toOptionViews } from '../utils/options.js';
import { presentForAdmin, presentForMember, resultOutcome } from '../domain/resultView.js';
import { Request, Response, NextFunction } from 'express';
import { supabase } from '../config/supabase.js';
import { catchAsync } from '../utils/catchAsync.js';
import { AppError } from '../utils/AppError.js';
import { logAudit } from '../utils/auditLogger.js';
import { canManageExam, examScopeFor } from '../domain/orgScope.js';
import { NotificationService } from '../services/notification.service.js';

// 1. Get All Results (Admin View - Filterable)
export const getAllResults = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
    const { examId, churchId } = req.query;
    const scope = examScopeFor(req.user, req.query.organisationId ? String(req.query.organisationId) : null);
    if (!scope) return next(new AppError('Choose which organisation to look at.', 400));

    // `!inner` on users lets us filter by the member's church while keeping every other filter and the ordering (D3).
    let query = supabase
        .from('exam_attempts')
        .select(
            `
            *,
            users:userId!inner (firstName, lastName, raNumber, churchId, rankId, churches:churchId(name)),
            exams:examId!inner (title, passMark, organisationId)
        `,
        )
        .eq('status', 'SUBMITTED')
        .order('submittedAt', { ascending: false });
    // association staff see association exams; an organisation's admins see only their organisation's
    query = scope.organisationId
        ? query.eq('exams.organisationId', scope.organisationId)
        : query.is('exams.organisationId', null);

    if (examId) query = query.eq('examId', examId);
    if (churchId) query = query.eq('users.churchId', churchId);

    // Run Query
    const { data: results, error } = await query;

    if (error) return next(new AppError(error.message, 500));

    res.status(200).json({
        status: 'success',
        results: results.length,
        data: { results: results.map(presentForAdmin) },
    });
});

// 1.5 Get Church Results (Church Admin View)
export const getChurchResults = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
    const { examId } = req.query;
    const churchId = req.user.churchId;

    if (!churchId) {
        return next(new AppError('You do not belong to a church.', 403));
    }

    let query = supabase
        .from('exam_attempts')
        .select(
            `
            *,
            users:userId!inner (firstName, lastName, raNumber, churchId, rankId, churches:churchId(name)),
            exams:examId!inner (title, passMark, resultsReleased)
        `,
        )
        .eq('users.churchId', churchId)
        .is('exams.organisationId', null) // an organisation's results are never the church's business
        .eq('exams.resultsReleased', true)
        .eq('isWithheld', false) // Hide withheld results from church admins
        .eq('status', 'SUBMITTED')
        .order('submittedAt', { ascending: false });

    if (examId) query = query.eq('examId', examId);

    const { data: results, error } = await query;

    if (error) return next(new AppError(error.message, 500));

    res.status(200).json({
        status: 'success',
        results: results.length,
        data: { results: results.map((r) => presentForMember(r, true)) },
    });
});

// 2. Get My Results (Student View)
export const getMyResults = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
    const userId = req.user.id;

    // Fetch attempts (both active and submitted)
    const { data: attempts, error } = await supabase
        .from('exam_attempts')
        .select(
            `
            *,
            exams:examId (title, passMark, resultsReleased)
        `,
        )
        .eq('userId', userId)
        .order('submittedAt', { ascending: false });

    if (error) return next(new AppError(error.message, 500));

    // Members only ever see scores once results are released, not withheld, and assessed (B1, A3)
    const sanitizedResults = attempts.map((attempt) => presentForMember(attempt, !!attempt.exams?.resultsReleased));

    res.status(200).json({
        status: 'success',
        results: sanitizedResults.length,
        data: { results: sanitizedResults },
    });
});

// 3. Release Results (Admin Action)
export const releaseResults = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
    const { examId } = req.body;
    const { release } = req.body; // true = release, false = hide

    const { data: exam, error } = await supabase
        .from('exams')
        .update({ resultsReleased: release })
        .eq('id', examId)
        .select()
        .single();

    if (error) return next(new AppError(error.message, 500));

    // Audit Log
    await logAudit({
        userId: req.user.id,
        action: release ? 'RELEASE_RESULTS' : 'HIDE_RESULTS',
        resource: 'exams',
        resourceId: examId,
        req,
    });

    res.status(200).json({
        status: 'success',
        data: { exam },
    });
});

// 4. Delete Result / Exam Attempt (Admin Action)
export const deleteResult = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
    const { id } = req.params;

    // Verify it exists first
    const { data: existingAttempt, error: findError } = await supabase
        .from('exam_attempts')
        .select('id, userId, examId')
        .eq('id', id)
        .single();

    if (findError || !existingAttempt) {
        return next(new AppError('Attempt not found', 404));
    }

    // Delete the attempt
    const { error: deleteError } = await supabase.from('exam_attempts').delete().eq('id', id);

    if (deleteError) return next(new AppError(deleteError.message, 500));

    // The exam fee this sitting used up is given back, so the member can start again without paying twice.
    await releaseFee(id as string);

    // Audit Log
    await logAudit({
        userId: req.user.id,
        action: 'DELETE_RESULT',
        resource: 'exam_attempts',
        resourceId: id as string,
        req,
    });

    res.status(204).json({
        status: 'success',
        data: null,
    });
});

// 5. Get Detailed Result Breakdown (Admin Action)
export const getDetailedResult = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
    const { id } = req.params;

    // Fetch the attempt with related user and exam info
    const { data: attempt, error: attemptError } = await supabase
        .from('exam_attempts')
        .select(
            `
            *,
            users:userId (firstName, lastName, raNumber, churchId, ranks:rankId(name, level)),
            exams:examId (title, passMark, questionCount, duration, resultsReleased, ranks:rankId(name, level))
        `,
        )
        .eq('id', id)
        .single();

    if (attemptError || !attempt) {
        return next(new AppError('Attempt not found', 404));
    }

    // Role-based Access Control
    if (req.user.role === 'CHURCH_ADMIN') {
        if (attempt.users?.churchId !== req.user.churchId) {
            return next(new AppError('You are not authorized to view this result.', 403));
        }
        if (!attempt.exams?.resultsReleased || attempt.isWithheld) {
            return next(new AppError('This result is not available for viewing.', 403));
        }
    } else if (req.user.role === 'RA' || req.user.role === 'EXTERNAL') {
        if (attempt.userId !== req.user.id) {
            return next(new AppError('You are not authorized to view this result.', 403));
        }
        if (!attempt.exams?.resultsReleased || attempt.isWithheld) {
            return next(new AppError('This result is currently withheld or unreleased.', 403));
        }
    }
    if (req.user.role === 'CHURCH_ADMIN' || req.user.role === 'RA' || req.user.role === 'EXTERNAL') {
        const outcome = resultOutcome(attempt);
        if (outcome !== 'PASSED' && outcome !== 'FAILED') {
            return next(new AppError('This result is still being assessed.', 403));
        }
    }
    const visibleAttempt =
        req.user.role === 'RA' || req.user.role === 'CHURCH_ADMIN'
            ? presentForMember(attempt, true)
            : presentForAdmin(attempt);

    const questionIds = attempt.questions || [];
    const studentAnswers = attempt.answers || {};

    if (questionIds.length === 0) {
        return res.status(200).json({
            status: 'success',
            data: { attempt: visibleAttempt, questions: [] },
        });
    }

    // Fetch the actual questions to get text, options, and correctOption
    const { data: questions, error: qError } = await supabase
        .from('questions')
        .select('id, text, options, correctOption, points')
        .in('id', questionIds);

    if (qError || !questions) {
        return next(new AppError('Failed to fetch exam questions', 500));
    }

    // Format the questions to include what the student picked
    const detailedQuestions = questions.map((q) => {
        const optionsWithIndex = toOptionViews(q.options, q.id);

        const studentAnswerId = studentAnswers[q.id] !== undefined ? studentAnswers[q.id] : null;
        const isCorrect = studentAnswerId === q.correctOption;

        return {
            id: q.id,
            text: q.text,
            options: optionsWithIndex,
            correctOptionId: q.correctOption,
            studentAnswerId: studentAnswerId,
            isCorrect,
            pointsText: `${isCorrect ? q.points : 0}/${q.points}`,
            pointsAchieved: isCorrect ? q.points : 0,
            pointsMax: q.points,
        };
    });

    res.status(200).json({
        status: 'success',
        data: {
            attempt: visibleAttempt,
            questions: detailedQuestions,
        },
    });
});

// 6. Toggle Withhold Status (Admin Action)
export const toggleWithhold = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
    const { id } = req.params;
    const { isWithheld } = req.body;

    const { data: updated, error } = await supabase
        .from('exam_attempts')
        .update({ isWithheld })
        .eq('id', id)
        .select(`*, exams:examId(title), users:userId(id, firstName, lastName)`)
        .single();

    if (error) return next(new AppError(error.message, 500));

    // Audit Log
    await logAudit({
        userId: req.user.id,
        action: isWithheld ? 'WITHHOLD_RESULT' : 'UNWITHHOLD_RESULT',
        resource: 'exam_attempts',
        resourceId: id as string,
        req,
    });

    // Notify the student
    if (isWithheld) {
        NotificationService.notifyUsers(
            [updated.userId],
            'Result Withheld',
            `Your result for ${Array.isArray(updated.exams) ? updated.exams[0]?.title : updated.exams?.title} has been withheld for review by the administrators.`,
            'ALERT',
        );
    } else if (updated.exams?.resultsReleased) {
        // Only notify about availability if the results are generally released
        NotificationService.notifyUsers(
            [updated.userId],
            'Result Released',
            `Your result for ${Array.isArray(updated.exams) ? updated.exams[0]?.title : updated.exams?.title} is now available.`,
            'INFO',
        );
    }

    res.status(200).json({
        status: 'success',
        data: { attempt: updated },
    });
});

// 7. Update Assessment Scores (LTC/Hiking)
export const updateAssessment = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
    const { id } = req.params;
    const { ltcScore, hikingScore } = req.body;

    // Fetch attempt first to get examScore
    const { data: attempt, error: fetchError } = await supabase
        .from('exam_attempts')
        .select(`*, exams:examId(title, passMark)`)
        .eq('id', id)
        .single();

    if (fetchError || !attempt) return next(new AppError('Attempt not found', 404));

    const cleanLtc = cleanAssessmentScore(ltcScore, LTC_MAX);
    const cleanHiking = cleanAssessmentScore(hikingScore, HIKING_MAX);
    const examsObj = Array.isArray(attempt.exams) ? attempt.exams[0] : attempt.exams;
    const { score: finalScore, passed } = computeResult({
        examPercentage: attempt.examScore,
        ltcScore: cleanLtc,
        hikingScore: cleanHiking,
        passMark: examsObj?.passMark,
    });

    const { data: updated, error } = await supabase
        .from('exam_attempts')
        .update({
            ltcScore: cleanLtc,
            hikingScore: cleanHiking,
            score: finalScore,
            passed,
            assessedAt: new Date().toISOString(),
        })
        .eq('id', id)
        .select(`*, exams:examId(title)`)
        .single();

    if (error) {
        logger.error({ err: error }, 'Assessment update failed');
        return next(new AppError(error.message, 500));
    }

    if (!updated) return next(new AppError('Failed to retrieve updated record', 500));

    // Audit Log
    await logAudit({
        userId: req.user.id,
        action: 'UPDATE_ASSESSMENT',
        resource: 'exam_attempts',
        resourceId: id as string,
        req,
    });

    // Notify the student
    NotificationService.notifyUsers(
        [updated.userId],
        'Result Updated',
        `Your final grade for ${Array.isArray(updated.exams) ? updated.exams[0]?.title : updated.exams?.title} has been updated following assessment review.`,
        'INFO',
    );

    res.status(200).json({
        status: 'success',
        data: { attempt: updated },
    });
});

// 8. Bulk Update Assessments
export const bulkUpdateAssessments = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
    const { updates } = req.body; // Array of { id, ltcScore, hikingScore }

    if (!Array.isArray(updates)) {
        return next(new AppError('Invalid updates format', 400));
    }

    // LTC and hiking scores belong to association exams only: an organisation's attempt is never in scope here.
    const ids = updates.map((u) => String(u.id));
    const { data: scoped } = await supabase
        .from('exam_attempts')
        .select('id, exams:examId(organisationId)')
        .in('id', ids);
    const outside = (scoped ?? []).filter((a) => {
        const ex = Array.isArray(a.exams) ? a.exams[0] : a.exams;
        return !canManageExam(req.user, { organisationId: ex?.organisationId ?? null });
    });
    if (outside.length > 0) return next(new AppError('Attempt not found', 404));

    const results = await Promise.all(
        updates.map(async (u) => {
            const { id, ltcScore, hikingScore } = u;

            // Fetch examScore and passMark
            const { data: attempt } = await supabase
                .from('exam_attempts')
                .select(`examScore, exams:examId(passMark)`)
                .eq('id', id)
                .single();

            if (!attempt) return null;

            const cleanLtc = cleanAssessmentScore(ltcScore, LTC_MAX);
            const cleanHiking = cleanAssessmentScore(hikingScore, HIKING_MAX);
            const examsObj = Array.isArray(attempt.exams) ? attempt.exams[0] : attempt.exams;
            const { score: finalScore, passed } = computeResult({
                examPercentage: attempt.examScore,
                ltcScore: cleanLtc,
                hikingScore: cleanHiking,
                passMark: examsObj?.passMark,
            });

            const { data: updated } = await supabase
                .from('exam_attempts')
                .update({
                    ltcScore: cleanLtc,
                    hikingScore: cleanHiking,
                    score: finalScore,
                    passed,
                    assessedAt: new Date().toISOString(),
                })
                .eq('id', id)
                .select()
                .single();

            return updated;
        }),
    );

    // Filter out nulls and Audit Log
    const successful = results.filter((r) => r !== null);

    await logAudit({
        userId: req.user.id,
        action: 'BULK_UPDATE_ASSESSMENT',
        resource: 'exam_attempts',
        details: { count: successful.length },
        req,
    });

    res.status(200).json({
        status: 'success',
        data: { count: successful.length },
    });
});
