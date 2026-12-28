import { describe, expect, it } from 'vitest';
import * as s from '../src/validation/schemas.js';

describe('validation schemas', () => {
    it('register: normalises empty ids to null and rejects short passwords', () => {
        const ok = s.registerBody.parse({
            firstName: ' Ada ',
            lastName: 'Obi',
            password: 'secret12',
            churchId: '',
            rankId: '',
        });
        expect(ok).toMatchObject({ firstName: 'Ada', churchId: null, rankId: null });
        expect(() => s.registerBody.parse({ firstName: 'A', lastName: 'B', password: '123' })).toThrow();
    });
    it('register: rejects unknown roles', () => {
        expect(() =>
            s.registerBody.parse({ firstName: 'A', lastName: 'B', password: 'secret12', role: 'GLOBAL_ADMIN' }),
        ).toThrow();
    });
    it('assessment: LTC and Hiking are capped at 10', () => {
        expect(s.assessmentBody.parse({ ltcScore: '10', hikingScore: 0 })).toEqual({ ltcScore: 10, hikingScore: 0 });
        expect(() => s.assessmentBody.parse({ ltcScore: 11, hikingScore: 0 })).toThrow();
        expect(() => s.assessmentBody.parse({ ltcScore: -1, hikingScore: 0 })).toThrow();
    });
    it('church code is upper-cased and constrained', () => {
        expect(s.createChurchBody.parse({ name: 'Grace B.C', code: 'grbc' }).code).toBe('GRBC');
        expect(() => s.createChurchBody.parse({ name: 'Grace B.C', code: 'G R' })).toThrow();
    });
    it('exam answers must be option indexes 0-3', () => {
        expect(s.submitAttemptBody.parse({ attemptId: 'x', answers: { q1: 2 } }).answers).toEqual({ q1: 2 });
        expect(() => s.submitAttemptBody.parse({ attemptId: 'x', answers: { q1: 9 } })).toThrow();
        expect(s.submitAttemptBody.parse({ attemptId: 'x' }).answers).toEqual({});
    });
    it('question batch needs 1-500 well-formed questions', () => {
        const q = { text: 'Q?', options: { A: 'a', B: 'b', C: 'c', D: 'd' }, correctAnswer: 'B' };
        expect(s.batchQuestionsBody.parse({ questions: [q] }).questions).toHaveLength(1);
        expect(() => s.batchQuestionsBody.parse({ questions: [] })).toThrow();
        expect(() => s.batchQuestionsBody.parse({ questions: [{ ...q, correctAnswer: 'E' }] })).toThrow();
    });
    it('a question may have three options, but then D cannot be the answer', () => {
        const three = { text: 'Q?', options: { A: 'a', B: 'b', C: 'c', D: '' }, correctAnswer: 'C' };
        expect(s.questionBody.parse(three).options.D).toBeUndefined();
        expect(s.questionBody.parse({ ...three, options: { A: 'a', B: 'b', C: 'c' } }).correctAnswer).toBe('C');
        expect(() => s.questionBody.parse({ ...three, correctAnswer: 'D' })).toThrow(/option D is empty/);
        expect(() => s.questionBody.parse({ ...three, options: { A: 'a', B: 'b', C: '', D: '' } })).toThrow();
    });
});
