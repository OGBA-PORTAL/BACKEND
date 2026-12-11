import { parseOptions } from '../utils/options.js';
import type { QuestionInput } from '../validation/schemas.js';
import { Request, Response, NextFunction } from 'express';
import { supabase } from '../config/supabase.js';
import { catchAsync } from '../utils/catchAsync.js';
import { AppError } from '../utils/AppError.js';
import { logAudit } from '../utils/auditLogger.js';

// 1. Add Question to Exam
// Frontend sends: { text, options: {A,B,C,D}, correctAnswer: 'A'|'B'|'C'|'D', marks }
export const addQuestion = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
    const { examId } = req.params;
    const { text, options, correctAnswer, points } = req.body;

    if (!text || !options || !correctAnswer) {
        return next(new AppError('text, options, and correctAnswer are required', 400));
    }

    // Map 'A', 'B', 'C', 'D' to 0, 1, 2, 3
    const optionMap: { [key: string]: number } = { A: 0, B: 1, C: 2, D: 3 };
    const correctOptionIndex = optionMap[correctAnswer];

    if (correctOptionIndex === undefined) {
        return next(new AppError('Invalid correctAnswer. Must be A, B, C, or D', 400));
    }

    // Convert options object {A: "...", B: "..."} to array ["...", "..."]
    // Ensure order A, B, C, D
    const optionsArray = [options.A, options.B, options.C, options.D].filter(Boolean); // three or four options

    const { data: question, error } = await supabase
        .from('questions')
        .insert({
            examId,
            text,
            options: JSON.stringify(optionsArray), // stored as JSONB array
            correctOption: correctOptionIndex,
            points: points || 1,
        })
        .select()
        .single();

    if (error) return next(new AppError(error.message, 500));

    res.status(201).json({
        status: 'success',
        data: { question },
    });
});

export const batchAddQuestions = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
    const { examId } = req.params;
    const { questions } = req.body;

    if (!questions || !Array.isArray(questions) || questions.length === 0) {
        return next(new AppError('questions array is required', 400));
    }

    const optionMap: { [key: string]: number } = { A: 0, B: 1, C: 2, D: 3 };

    const toInsert = (questions as QuestionInput[]).map((q) => {
        const optionsArray = [q.options.A, q.options.B, q.options.C, q.options.D].filter(Boolean);
        const correctIndex = optionMap[q.correctAnswer];
        return {
            examId,
            text: q.text,
            options: JSON.stringify(optionsArray),
            correctOption: correctIndex !== undefined ? correctIndex : 0,
            points: q.points || 1,
        };
    });

    const { data, error } = await supabase.from('questions').insert(toInsert).select();

    if (error) return next(new AppError(error.message, 500));

    res.status(201).json({ status: 'success', count: data.length });
});

// 2. Get Questions for Exam (Admin View)
export const getExamQuestions = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
    const { examId } = req.params;

    const { data: questions, error } = await supabase
        .from('questions')
        .select('*')
        .eq('examId', examId)
        .order('createdAt', { ascending: true });

    if (error) return next(new AppError(error.message, 500));

    const parsedQuestions = questions.map((q) => ({ ...q, options: parseOptions(q.options, q.id) }));

    res.status(200).json({
        status: 'success',
        results: parsedQuestions.length,
        data: { questions: parsedQuestions },
    });
});

// 3. Delete Question
export const deleteQuestion = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
    const { id, examId } = req.params;

    // Only a question of the exam in the URL (that is the exam the caller was checked against)
    const { error } = await supabase.from('questions').delete().eq('id', id).eq('examId', examId);

    if (error) return next(new AppError(error.message, 500));

    res.status(204).json({ status: 'success', data: null });
});

// Remove every question of an exam so a new set can be uploaded. Refused once anyone has sat the exam: their
// answers point at these questions and their results would stop making sense.
export const clearQuestions = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
    const examId = String(req.params.examId);
    const { count: attempts } = await supabase
        .from('exam_attempts')
        .select('*', { count: 'exact', head: true })
        .eq('examId', examId);
    if (attempts && attempts > 0) {
        return next(
            new AppError(
                `${attempts} candidate${attempts === 1 ? ' has' : 's have'} already sat this exam, so its questions cannot be removed. Create a new exam for the new questions instead.`,
                409,
            ),
        );
    }
    const { data: removed, error } = await supabase.from('questions').delete().eq('examId', examId).select('id');
    if (error) return next(new AppError(error.message, 500));
    await logAudit({
        userId: req.user.id,
        action: 'CLEAR_QUESTIONS',
        resource: 'exams',
        resourceId: examId,
        details: { removed: removed?.length ?? 0 },
        req,
    });
    res.json({ status: 'success', data: { removed: removed?.length ?? 0 } });
});
