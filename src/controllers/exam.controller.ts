import { startOrgExamPayment } from '../services/orgExam.service.js';
import { orgExamAccess, myEntries } from '../services/orgExam.service.js';
import { orgExamPriceProblem } from '../domain/onlinePayment.js';
import { logAudit } from '../utils/auditLogger.js';
import { checkExamEligibility } from '../domain/eligibility.js';
import { canSitExam, examScopeFor } from '../domain/orgScope.js';
import { membershipsOf } from '../services/orgMembership.service.js';
import { accessContext, accessFor } from '../services/examFee.service.js';
import { Request, Response, NextFunction } from 'express';
import { supabase } from '../config/supabase.js';
import { catchAsync } from '../utils/catchAsync.js';
import { AppError } from '../utils/AppError.js';
import { NotificationService } from '../services/notification.service.js';

// 1. Create Exam
export const createExam = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
    const { title, rankId, duration, passMark, questionCount, description, examDate, fee, organisationId } = req.body;

    const scope = examScopeFor(req.user, organisationId);
    if (!scope) return next(new AppError('Choose which organisation this exam is for.', 400));
    const org = scope.organisationId;
    if (org !== null) {
        const { data: o } = await supabase.from('organisations').select('feePerHead').eq('id', org).single();
        const problem = orgExamPriceProblem(fee, Number(o?.feePerHead ?? 0));
        if (problem) return next(new AppError(problem, 400));
    }

    if (org === null) {
        if (!rankId) return next(new AppError('Choose the rank this exam is for.', 400));
        // One live exam per rank. COMPLETED exams are archived (their results stay), so they don't block a new cycle (B6).
        const { data: liveExams } = await supabase
            .from('exams')
            .select('id, title')
            .eq('rankId', rankId)
            .is('organisationId', null)
            .neq('status', 'COMPLETED')
            .limit(1);

        const existingExam = liveExams?.[0];
        if (existingExam) {
            return next(
                new AppError(
                    `An exam for this rank already exists ("${existingExam.title}"). Mark it as Completed to archive it (its results are kept) before creating a new one for this rank.`,
                    400,
                ),
            );
        }
    }

    const { data: newExam, error } = await supabase
        .from('exams')
        .insert({
            title,
            // an organisation's exam sits outside the rank ladder: no rank, and it never promotes anyone
            rankId: org === null ? rankId : null,
            organisationId: org,
            fee: org === null ? null : (fee ?? null),
            duration,
            passMark,
            questionCount: questionCount || 50,
            description,
            examDate,
            createdBy: req.user.id,
            status: 'DRAFT',
        })
        .select('*, ranks(id, name, level)')
        .single();

    if (error) return next(new AppError(error.message, 500));

    res.status(201).json({
        status: 'success',
        data: { exam: newExam },
    });
});

// 2. Publish Exam (validate question count)
export const publishExam = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
    const { id } = req.params;

    const { count, error: countError } = await supabase
        .from('questions')
        .select('*', { count: 'exact', head: true })
        .eq('examId', id);

    if (countError) return next(new AppError(countError.message, 500));

    const { data: exam } = await supabase.from('exams').select('questionCount').eq('id', id).single();
    if (!exam) return next(new AppError('Exam not found', 404));

    // 2. Validate Question Quantity limits
    // The pool MUST have at least 50 questions
    // The pool MUST have AT LEAST as many questions as the exam intends to naturally disburse to students
    const actualCount = count || 0;
    if (actualCount < 50) {
        return next(
            new AppError(
                `Cannot publish! The Question Pool only has ${actualCount} questions but requires a minimum of 50.`,
                400,
            ),
        );
    }
    if (actualCount < exam.questionCount) {
        return next(
            new AppError(
                `Cannot publish! Exam is configured to disburse ${exam.questionCount} questions to students, but the pool only has ${actualCount} available.`,
                400,
            ),
        );
    }

    const { data: updated, error: updateError } = await supabase
        .from('exams')
        .update({ status: 'PUBLISHED' })
        .eq('id', id)
        .select('*, ranks(id, name, level)')
        .single();

    if (updateError) return next(new AppError(updateError.message, 500));

    res.status(200).json({ status: 'success', data: { exam: updated } });
});

// 3. Update Exam Status (PATCH /exams/:id/status)
export const updateExamStatus = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
    const { id } = req.params;
    const { status } = req.body;

    if (!['DRAFT', 'PUBLISHED', 'COMPLETED', 'PAUSED'].includes(status)) {
        return next(new AppError('Invalid status', 400));
    }

    // If publishing, validate question count
    if (status === 'PUBLISHED') {
        const { count } = await supabase.from('questions').select('*', { count: 'exact', head: true }).eq('examId', id);

        const { data: exam } = await supabase.from('exams').select('questionCount').eq('id', id).single();
        if (!exam) return next(new AppError('Exam metadata missing', 404));

        const actualCount = count || 0;
        if (actualCount < 50) {
            return next(
                new AppError(
                    `Cannot publish! The Question Pool only has ${actualCount} questions but requires a minimum of 50.`,
                    400,
                ),
            );
        }
        if (actualCount < exam.questionCount) {
            return next(
                new AppError(
                    `Cannot publish! Exam is configured to disburse ${exam.questionCount} questions to students, but the pool only has ${actualCount} available.`,
                    400,
                ),
            );
        }
    }

    const { data: updated, error } = await supabase
        .from('exams')
        .update({ status })
        .eq('id', id)
        .select('*, ranks(id, name, level)')
        .single();

    if (error) return next(new AppError(error.message, 500));

    res.status(200).json({ status: 'success', data: { exam: updated } });
});

// 4. Release Results for a specific exam (PATCH /exams/:id/release)
export const releaseExamResults = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
    const { id } = req.params;

    const { data: updated, error } = await supabase
        .from('exams')
        .update({ resultsReleased: true })
        .eq('id', id)
        .select('*, ranks(id, name, level)')
        .single();

    if (error) return next(new AppError(error.message, 500));

    await logAudit({
        userId: req.user.id,
        action: 'RELEASE_RESULTS',
        resource: 'exams',
        resourceId: id as string,
        req,
    });

    // Notify all participants
    const { data: participants } = await supabase.from('exam_attempts').select('userId').eq('examId', id);

    if (participants && participants.length > 0) {
        const userIds = [...new Set(participants.map((p) => p.userId))];
        NotificationService.notifyUsers(
            userIds,
            'Exam Results Released',
            `The results for ${updated.title} have been published. Check your Dashboard.`,
            'INFO',
        );
    }

    res.status(200).json({ status: 'success', data: { exam: updated } });
});

// 4b. Retract Results for a specific exam (PATCH /exams/:id/retract)
export const retractExamResults = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
    const { id } = req.params;

    const { data: updated, error } = await supabase
        .from('exams')
        .update({ resultsReleased: false })
        .eq('id', id)
        .select('*, ranks(id, name, level)')
        .single();

    if (error) return next(new AppError(error.message, 500));

    await logAudit({
        userId: req.user.id,
        action: 'RETRACT_RESULTS',
        resource: 'exams',
        resourceId: id as string,
        req,
    });

    res.status(200).json({ status: 'success', data: { exam: updated } });
});

// 4c. Get Exam Status specifically (GET /exams/:id/status)
export const getExamStatus = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
    const { id } = req.params;

    const { data: exam, error } = await supabase.from('exams').select('status, resultsReleased').eq('id', id).single();

    if (error) return next(new AppError(error.message, 500));

    res.status(200).json({ status: 'success', data: { exam } });
});

// 5. Get All Exams (Admin View)
export const getAllExams = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
    const scope = examScopeFor(req.user, req.query.organisationId ? String(req.query.organisationId) : null);
    if (!scope) return next(new AppError('Choose which organisation to look at.', 400));
    let query = supabase.from('exams').select('*, ranks(id, name, level)').order('createdAt', { ascending: false });
    query = scope.organisationId ? query.eq('organisationId', scope.organisationId) : query.is('organisationId', null);
    const { data: exams, error } = await query;

    if (error) return next(new AppError(error.message, 500));

    res.status(200).json({
        status: 'success',
        results: exams.length,
        data: { exams },
    });
});

// 5b. Candidate pays for an organisation exam (POST /exams/:examId/pay)
export const payForExam = catchAsync(async (req: Request, res: Response) => {
    const result = await startOrgExamPayment(req, String(req.params.examId));
    res.status(201).json({ status: 'success', data: result });
});

// 6. Get Published Exams (Student View)
/** An exam row as returned by the published-exams query (rank joined, attempt count aggregated). */
interface ExamRow {
    organisationId?: string | null;
    ranks?: { level?: number } | null;
    exam_attempts?: { count: number }[];
    [key: string]: unknown;
}

export const getPublishedExams = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
    const { data: allExams, error } = await supabase
        .from('exams')
        .select('*, ranks(id, name, level), exam_attempts(count)')
        .in('status', ['PUBLISHED', 'PAUSED'])
        .order('createdAt', { ascending: false });

    if (error) return next(new AppError(error.message, 500));

    // Association exams are for association accounts; an organisation's exam only for that organisation's members.
    const memberOrgs = (await membershipsOf(req.user.id)).member;
    const orgEntries = await myEntries(req.user.id);
    const exams = ((allExams ?? []) as unknown as { organisationId?: string | null }[]).filter((e) =>
        canSitExam(req.user, e, memberOrgs),
    );

    // The server owns the eligibility rule so the UI never has to re-implement it (A4)
    const memberRankLevel: number = req.user.ranks?.level ?? 0;

    const payCtx = await accessContext(req.user);

    // Flatten the attempt count into a plain number
    const examsWithCount = ((exams ?? []) as unknown as ExamRow[]).map((exam) => ({
        ...exam,
        // an organisation's exam sits outside the rank ladder and the association's dues and exam-fee rules
        access: exam.organisationId
            ? orgExamAccess(
                  { id: String(exam.id), fee: (exam.fee as number | null) ?? null },
                  orgEntries.get(String(exam.id)),
              )
            : accessFor(payCtx, { title: String(exam.title ?? ''), rankLevel: exam.ranks?.level ?? null }),
        eligibility: exam.organisationId
            ? { eligible: true }
            : checkExamEligibility(memberRankLevel, exam.ranks?.level ?? 1),
        attemptCount: Array.isArray(exam.exam_attempts) ? (exam.exam_attempts[0]?.count ?? 0) : 0,
        exam_attempts: undefined,
    }));

    res.status(200).json({
        status: 'success',
        results: examsWithCount.length,
        data: { exams: examsWithCount },
    });
});

// 7. Get Single Exam
export const getExam = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
    const { id } = req.params;
    const { data: exam, error } = await supabase
        .from('exams')
        .select('*, ranks(id, name, level)')
        .eq('id', id)
        .single();

    if (error) return next(new AppError('Exam not found', 404));

    res.status(200).json({ status: 'success', data: { exam } });
});

// 8. Delete Exam (cascades questions + attempts)
export const deleteExam = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
    const { id } = req.params;

    // Verify exam exists first
    const { data: exam, error: findError } = await supabase.from('exams').select('id, title').eq('id', id).single();

    if (findError || !exam) return next(new AppError('Exam not found', 404));

    // An exam with attempts holds members' result history: archive it (status COMPLETED) instead of deleting (B6)
    const { count: attemptCount } = await supabase
        .from('exam_attempts')
        .select('*', { count: 'exact', head: true })
        .eq('examId', id);
    if (attemptCount && attemptCount > 0) {
        return next(
            new AppError(
                `This exam has ${attemptCount} attempt(s) and cannot be deleted because that would erase their results. Mark it as Completed to archive it instead.`,
                409,
            ),
        );
    }

    await supabase.from('questions').delete().eq('examId', id);
    const { error: deleteError } = await supabase.from('exams').delete().eq('id', id);
    if (deleteError) return next(new AppError(deleteError.message, 500));

    await logAudit({
        userId: req.user.id,
        action: 'DELETE_EXAM',
        resource: 'exams',
        resourceId: id as string,
        details: { title: exam.title },
        req,
    });

    res.status(200).json({ status: 'success', message: `Exam "${exam.title}" has been deleted.` });
});

// 9. Update Exam Details
export const updateExam = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
    const { id } = req.params;
    const { title, duration, passMark, questionCount, description, examDate, rankId, fee } = req.body;

    const updatePayload: Record<string, unknown> = {};
    if (title !== undefined) updatePayload.title = title;
    if (duration !== undefined) updatePayload.duration = duration;
    if (passMark !== undefined) updatePayload.passMark = passMark;
    if (questionCount !== undefined) updatePayload.questionCount = questionCount;
    if (description !== undefined) updatePayload.description = description;
    if (examDate !== undefined) updatePayload.examDate = examDate;
    const { data: current } = await supabase.from('exams').select('organisationId').eq('id', id).maybeSingle();
    const isOrgExam = !!current?.organisationId;
    if (rankId !== undefined && !isOrgExam) updatePayload.rankId = rankId; // an organisation's exam has no rank
    if (fee !== undefined && isOrgExam) {
        const { data: o } = await supabase
            .from('organisations')
            .select('feePerHead')
            .eq('id', current!.organisationId)
            .single();
        const problem = orgExamPriceProblem(fee, Number(o?.feePerHead ?? 0));
        if (problem) return next(new AppError(problem, 400));
        updatePayload.fee = fee;
    }

    const { data: updated, error } = await supabase
        .from('exams')
        .update(updatePayload)
        .eq('id', id)
        .select('*, ranks(id, name, level)')
        .single();

    if (error) return next(new AppError(error.message, 500));
    if (!updated) return next(new AppError('Exam not found', 404));

    res.status(200).json({ status: 'success', data: { exam: updated } });
});
