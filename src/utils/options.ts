import { logger } from '../lib/logger.js';

export interface OptionView {
    id: number;
    text: string;
}

/**
 * Question options are stored as JSONB but older rows are (double-)encoded strings. Always returns a string array.
 */
export function parseOptions(raw: unknown, questionId?: string): string[] {
    let value: unknown = raw;
    try {
        if (typeof value === 'string') value = JSON.parse(value);
        if (typeof value === 'string') value = JSON.parse(value); // double-encoded
    } catch (err) {
        logger.error({ err, questionId }, 'Could not parse question options');
        return [];
    }
    return Array.isArray(value) ? value.map(String) : [];
}

/** Options with their ORIGINAL index as id, so shuffling for display never changes what an answer means. */
export const toOptionViews = (raw: unknown, questionId?: string): OptionView[] =>
    parseOptions(raw, questionId).map((text, id) => ({ id, text }));
