/** Registration questions an admin defines per event, and validation of what members answer. Pure. */

export const FIELD_TYPES = ['TEXT', 'LONG_TEXT', 'NUMBER', 'YES_NO', 'CHOICE', 'DATE'] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export interface FormField {
    /** Stable key answers are stored under (so renaming the label never loses answers). */
    id: string;
    label: string;
    type: FieldType;
    required: boolean;
    help?: string | null;
    /** CHOICE only */
    options?: string[];
}

export type Responses = Record<string, string | number | boolean>;
export type FieldErrors = Record<string, string>;

const isBlank = (v: unknown) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '');

/**
 * Checks answers against the event's questions. Returns only answers to questions that exist (anything else is dropped),
 * trimmed and typed, or one message per problem field.
 */
export function validateResponses(
    fields: FormField[],
    input: Record<string, unknown>,
): { ok: true; clean: Responses } | { ok: false; errors: FieldErrors } {
    const clean: Responses = {};
    const errors: FieldErrors = {};

    for (const f of fields) {
        const v = input[f.id];
        if (isBlank(v) && f.type !== 'YES_NO') {
            if (f.required) errors[f.id] = `${f.label} is required.`;
            continue;
        }
        switch (f.type) {
            case 'TEXT':
            case 'LONG_TEXT': {
                const s = String(v).trim();
                const max = f.type === 'TEXT' ? 200 : 1000;
                if (s.length > max) errors[f.id] = `${f.label} must be at most ${max} characters.`;
                else clean[f.id] = s;
                break;
            }
            case 'NUMBER': {
                const n = typeof v === 'number' ? v : Number(String(v).trim());
                if (!Number.isFinite(n)) errors[f.id] = `${f.label} must be a number.`;
                else clean[f.id] = n;
                break;
            }
            case 'YES_NO': {
                if (typeof v === 'boolean') clean[f.id] = v;
                else if (v === 'yes' || v === 'no') clean[f.id] = v === 'yes';
                else if (f.required) errors[f.id] = `Answer yes or no for ${f.label}.`;
                break;
            }
            case 'CHOICE': {
                const s = String(v).trim();
                if (!(f.options ?? []).includes(s)) errors[f.id] = `Choose one of the options for ${f.label}.`;
                else clean[f.id] = s;
                break;
            }
            case 'DATE': {
                const s = String(v).trim();
                if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s)))
                    errors[f.id] = `${f.label} must be a date.`;
                else clean[f.id] = s;
                break;
            }
        }
    }
    return Object.keys(errors).length ? { ok: false, errors } : { ok: true, clean };
}
