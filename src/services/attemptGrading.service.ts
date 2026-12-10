import { supabase } from '../config/supabase.js';
import { gradeAnswers, provisionalScore } from '../domain/grading.js';
import { AppError } from '../utils/AppError.js';

/**
 * Grades the answers against the attempt's questions and marks it SUBMITTED.
 * Shared by the member's own submit and by monitoring auto-submit so both grade identically.
 * The status guard makes a double submit (or submit racing an auto-submit) a no-op for the loser.
 */
export async function gradeAndSubmit(opts: {
    attemptId: string;
    questionIds: string[];
    answers: Record<string, number>;
    extra?: Record<string, unknown>;
}): Promise<void> {
    const { data: questions } = await supabase
        .from('questions')
        .select('id, correctOption, points')
        .in('id', opts.questionIds);
    if (!questions) throw new AppError('Questions not found', 500);

    const { maxScore, percentage } = gradeAnswers(questions, opts.answers);
    const { error } = await supabase
        .from('exam_attempts')
        .update({
            examScore: percentage,
            score: provisionalScore(percentage),
            totalPoints: maxScore,
            status: 'SUBMITTED',
            submittedAt: new Date().toISOString(),
            answers: opts.answers,
            ...opts.extra,
        })
        .eq('id', opts.attemptId)
        .eq('status', 'STARTED')
        .select()
        .single();
    if (error) throw new AppError(error.message, 500);
}
