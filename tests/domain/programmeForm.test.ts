import { describe, expect, it } from 'vitest';
import { FormField, validateResponses } from '../../src/domain/programmeForm.js';

const fields: FormField[] = [
    { id: 'shirt', label: 'Shirt size', type: 'CHOICE', required: true, options: ['S', 'M', 'L'] },
    { id: 'team', label: 'Troop name', type: 'TEXT', required: true },
    { id: 'age', label: 'Age', type: 'NUMBER', required: false },
    { id: 'allergy', label: 'Allergies', type: 'LONG_TEXT', required: false },
    { id: 'bus', label: 'Needs transport', type: 'YES_NO', required: true },
    { id: 'dob', label: 'Date of birth', type: 'DATE', required: false },
];

describe('validateResponses', () => {
    it('accepts and cleans valid answers, dropping unknown keys', () => {
        const r = validateResponses(fields, {
            shirt: 'M',
            team: '  Lions ',
            age: '12',
            bus: 'yes',
            dob: '2014-05-01',
            hacker: 'x',
        });
        expect(r).toEqual({ ok: true, clean: { shirt: 'M', team: 'Lions', age: 12, bus: true, dob: '2014-05-01' } });
    });
    it('reports every missing required answer', () => {
        const r = validateResponses(fields, {});
        expect(r.ok).toBe(false);
        if (!r.ok) expect(Object.keys(r.errors).sort()).toEqual(['bus', 'shirt', 'team']);
    });
    it('rejects values that do not fit the question', () => {
        const r = validateResponses(fields, { shirt: 'XXL', team: 'A', bus: false, age: 'twelve', dob: '01/05/2014' });
        expect(r.ok).toBe(false);
        if (!r.ok) expect(Object.keys(r.errors).sort()).toEqual(['age', 'dob', 'shirt']);
    });
    it('treats an optional blank as unanswered, and false as a real yes/no answer', () => {
        const r = validateResponses(fields, { shirt: 'S', team: 'A', bus: false, age: '', allergy: '' });
        expect(r).toEqual({ ok: true, clean: { shirt: 'S', team: 'A', bus: false } });
    });
    it('an event with no questions accepts anything and keeps nothing', () => {
        expect(validateResponses([], { a: 1 })).toEqual({ ok: true, clean: {} });
    });
});
