import { supabase } from '../config/supabase.js';
import { AppError } from './AppError.js';

/** Next RA number for a church, e.g. RA/OGBA/TBC/2026/0007. Allocated atomically in Postgres (see migration 0003). */
export const generateRaNumber = async (churchId: string): Promise<string> => {
    const { data, error } = await supabase.rpc('next_ra_number', { p_church: churchId });
    if (error || typeof data !== 'string') {
        if (error?.code === 'P0002') throw new AppError('Invalid Church ID provided for RA Number generation', 400);
        throw new AppError('Could not allocate an RA number. Please try again.', 503);
    }
    return data;
};
