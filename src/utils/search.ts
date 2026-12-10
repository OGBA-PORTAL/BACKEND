/**
 * Turns user-typed text into a safe PostgREST `or` filter over the given columns, or null if there is nothing to search.
 * Characters that have meaning inside a PostgREST filter expression (, ( ) * % \ ") are removed so input can't
 * break out of the pattern or add extra conditions.
 */
export function buildSearchFilter(term: unknown, columns: string[]): string | null {
    if (typeof term !== 'string') return null;
    const clean = term
        .replace(/[,()*%\\"]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 60);
    if (!clean) return null;
    return columns.map((c) => `${c}.ilike.%${clean}%`).join(',');
}
