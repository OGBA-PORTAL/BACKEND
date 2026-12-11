import { NextFunction, Request, Response } from 'express';
import { supabase } from '../config/supabase.js';
import { canManageExam } from '../domain/orgScope.js';
import { AppError } from '../utils/AppError.js';
import { catchAsync } from '../utils/catchAsync.js';

/**
 * Put on staff routes that take an exam id in the URL: the exam must be one this person may manage (an association
 * exam for association staff, their own organisation's for an organisation admin). Anything else answers "not found",
 * so one organisation can never even learn that another's exam exists.
 */
export const requireExamScope = (param: 'id' | 'examId') =>
    catchAsync(async (req: Request, _res: Response, next: NextFunction) => {
        const examId = String(req.params[param]);
        const { data: exam } = await supabase.from('exams').select('id, organisationId').eq('id', examId).maybeSingle();
        if (!exam || !canManageExam(req.user, exam)) return next(new AppError('Exam not found', 404));
        next();
    });

/**
 * Put on routes that take an exam attempt id: staff may only reach attempts of exams they manage, and a church admin
 * never reaches an organisation's attempts (even of a church member who also sat one). Members and outside candidates
 * pass through here; the handler itself checks that the attempt is theirs.
 */
export const requireAttemptScope = (param: 'id' | 'attemptId') =>
    catchAsync(async (req: Request, _res: Response, next: NextFunction) => {
        const attemptId = String(req.params[param]);
        const { data: attempt } = await supabase
            .from('exam_attempts')
            .select('id, examId')
            .eq('id', attemptId)
            .maybeSingle();
        if (!attempt) return next(new AppError('Attempt not found', 404));
        const { data: exam } = await supabase
            .from('exams')
            .select('id, organisationId')
            .eq('id', attempt.examId)
            .maybeSingle();
        const org = exam?.organisationId ?? null;
        const role = req.user.role;
        if (role === 'CHURCH_ADMIN') {
            if (org !== null) return next(new AppError('Attempt not found', 404));
        } else if (role === 'SYSTEM_ADMIN' || role === 'ASSOCIATION_OFFICER' || role === 'ORG_ADMIN') {
            if (!exam || !canManageExam(req.user, exam)) return next(new AppError('Attempt not found', 404));
        }
        next();
    });

/** For `/organisations/:id/...` routes run by an organisation's own admins: that organisation, or the system admin. */
export const requireOrgAdmin = (param: 'id') =>
    catchAsync(async (req: Request, _res: Response, next: NextFunction) => {
        const orgId = String(req.params[param]);
        const ok = req.user.role === 'SYSTEM_ADMIN' || (req.user.orgAdminOf ?? []).includes(orgId);
        if (!ok) return next(new AppError('Organisation not found', 404));
        next();
    });
