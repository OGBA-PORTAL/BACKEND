/**
 * Exam grading rules (single source of truth).
 *
 * Final score (0-100) = exam percentage x 80%  +  LTC score (0-10)  +  Hiking score (0-10)
 */
export const EXAM_WEIGHT = 0.8;
export const LTC_MAX = 10;
export const HIKING_MAX = 10;
export const DEFAULT_PASS_MARK = 50;

export interface GradableQuestion {
    id: string;
    correctOption: number;
    points: number;
}

export interface ExamTally {
    rawScore: number;
    maxScore: number;
    /** Whole-number percentage of the exam answered correctly (0-100). */
    percentage: number;
}

/** Marks submitted answers ({ questionId: selectedOption }) against the questions assigned to the attempt. */
export function gradeAnswers(questions: GradableQuestion[], answers: Record<string, unknown>): ExamTally {
    const byId = new Map(questions.map((q) => [q.id, q]));
    let rawScore = 0;
    for (const [questionId, selected] of Object.entries(answers)) {
        const question = byId.get(questionId);
        if (question && question.correctOption === selected) rawScore += question.points;
    }
    const maxScore = questions.reduce((sum, q) => sum + q.points, 0);
    const percentage = maxScore > 0 ? Math.round((rawScore / maxScore) * 100) : 0;
    return { rawScore, maxScore, percentage };
}

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

/** Coerces user input to a finite number inside [0, max]; anything unusable becomes 0. */
export function cleanAssessmentScore(value: unknown, max: number): number {
    const n = Number(value);
    return Number.isFinite(n) ? clamp(n, 0, max) : 0;
}

export interface FinalResult {
    score: number;
    passed: boolean;
}

export function computeResult(input: {
    examPercentage: number | null | undefined;
    ltcScore: unknown;
    hikingScore: unknown;
    passMark: number | null | undefined;
}): FinalResult {
    const exam = clamp(Number(input.examPercentage) || 0, 0, 100) * EXAM_WEIGHT;
    const ltc = cleanAssessmentScore(input.ltcScore, LTC_MAX);
    const hiking = cleanAssessmentScore(input.hikingScore, HIKING_MAX);
    const score = Math.round(exam + ltc + hiking);
    return { score, passed: score >= (input.passMark || DEFAULT_PASS_MARK) };
}

/** Score recorded the moment an exam is submitted, before LTC/Hiking are assessed. */
export function provisionalScore(examPercentage: number): number {
    return Math.round(clamp(examPercentage, 0, 100) * EXAM_WEIGHT);
}
