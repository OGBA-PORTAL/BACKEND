import bcrypt from 'bcrypt';
import { supabase } from '../config/supabase.js';
import { nextExamLevel, rateFor } from '../domain/examFees.js';
import { generateTempPassword } from '../domain/passwords.js';
import { loadRates } from './examFee.service.js';
import { generateRaNumber } from '../utils/raGenerator.js';
import { AppError } from '../utils/AppError.js';

export interface MemberInput {
    firstName: string;
    lastName: string;
    /** Current rank: a rank id or its name (case-insensitive). Empty = no rank yet (next exam is level 1). */
    rank?: string | null;
    /** Chosen by the church admin (min 6 characters). Omitted = a temporary password is generated. */
    password?: string;
}

export type RowStatus = 'valid' | 'created' | 'duplicate' | 'invalid';

export interface RowResult {
    row: number;
    firstName: string;
    lastName: string;
    rankName: string | null;
    status: RowStatus;
    error?: string;
    raNumber?: string;
    /** The new member's id, so the church admin can go straight on to pay their exam fee. */
    userId?: string;
    /** What their next exam will cost (naira), from the exam fee rates. Null: no exam to pay for. */
    examFee?: number | null;
    /** Shown ONCE, in the response that creates the account. Only the hash is stored. */
    tempPassword?: string;
    /** True when the church admin chose the password (the member is not forced to change it). */
    chosenPassword?: boolean;
}

/** Same person regardless of name order: "Ada Obi" == "Obi Ada". */
export const nameKey = (a: string, b: string) =>
    [a, b]
        .map((x) => x.trim().toLowerCase().replace(/\s+/g, ' '))
        .sort()
        .join('|');

const BCRYPT_COST = 10; // temporary passwords are random and forced to change at first login
const HASH_PARALLEL = 10;

/**
 * Registers (or, with dryRun, only checks) a batch of members for one church.
 * Members registered by an executive are ACTIVE immediately. With a system-made temporary password they must change it at
 * first login; if the church admin chose the password, it stays (they can change it any time).
 */
export async function registerMembers(opts: {
    churchId: string;
    members: MemberInput[];
    dryRun: boolean;
    registeredBy: string;
}): Promise<{ summary: { total: number; ok: number; problems: number }; rows: RowResult[] }> {
    const { churchId, members, dryRun, registeredBy } = opts;

    const { data: church } = await supabase.from('churches').select('id').eq('id', churchId).single();
    if (!church) throw new AppError('Church not found', 404);

    const { data: ranks } = await supabase.from('ranks').select('id, name, level');
    const rankList = (ranks ?? []) as { id: string; name: string; level: number }[];
    const rankById = new Map(rankList.map((r) => [r.id, r]));
    const rankByName = new Map(rankList.map((r) => [r.name.trim().toLowerCase(), r]));
    const rates = await loadRates();
    const topLevel = Math.max(0, ...rankList.map((r) => r.level));
    const feeFor = (level: number | undefined) => {
        const next = nextExamLevel(level ?? null, topLevel);
        return (next ? rateFor(next, rates)?.amount : null) ?? null;
    };

    const { data: existing } = await supabase.from('users').select('firstName, lastName').eq('churchId', churchId);
    const taken = new Set((existing ?? []).map((u) => nameKey(u.firstName, u.lastName)));

    const rows: RowResult[] = [];
    const toCreate: { index: number; rankId: string | null; password?: string }[] = [];

    members.forEach((m, i) => {
        const first = m.firstName.trim();
        const last = m.lastName.trim();
        const rawRank = (m.rank ?? '').trim();
        const rank = rawRank ? (rankById.get(rawRank) ?? rankByName.get(rawRank.toLowerCase())) : undefined;
        const base = {
            row: i + 1,
            firstName: first,
            lastName: last,
            rankName: rank?.name ?? null,
            examFee: feeFor(rank?.level),
        };

        if (rawRank && !rank) {
            rows.push({ ...base, status: 'invalid', error: `Unknown rank "${rawRank}"` });
            return;
        }
        const key = nameKey(first, last);
        if (taken.has(key)) {
            rows.push({
                ...base,
                status: 'duplicate',
                error: 'A member with this name already exists in this church (or appears twice in this list)',
            });
            return;
        }
        taken.add(key);
        rows.push({ ...base, status: 'valid' });
        toCreate.push({ index: rows.length - 1, rankId: rank?.id ?? null, password: m.password?.trim() || undefined });
    });

    if (!dryRun && toCreate.length > 0) {
        // Allocate numbers one by one (atomic in Postgres), hash passwords in small parallel batches, insert once.
        const prepared: {
            index: number;
            record: Record<string, unknown>;
            raNumber: string;
            tempPassword: string;
            chosen: boolean;
        }[] = [];
        for (const item of toCreate) {
            const raNumber = await generateRaNumber(churchId);
            prepared.push({
                index: item.index,
                raNumber,
                tempPassword: item.password ?? generateTempPassword(),
                chosen: !!item.password,
                record: { rankId: item.rankId, mustChangePassword: !item.password },
            });
        }
        for (let i = 0; i < prepared.length; i += HASH_PARALLEL) {
            await Promise.all(
                prepared.slice(i, i + HASH_PARALLEL).map(async (p) => {
                    p.record.password = await bcrypt.hash(p.tempPassword, BCRYPT_COST);
                }),
            );
        }

        const { data: saved, error } = await supabase
            .from('users')
            .insert(
                prepared.map((p) => ({
                    ...p.record,
                    raNumber: p.raNumber,
                    firstName: rows[p.index].firstName,
                    lastName: rows[p.index].lastName,
                    churchId,
                    role: 'RA',
                    status: 'ACTIVE',
                    status_updated_by: registeredBy,
                })),
            )
            .select('id, raNumber');
        if (error) throw new AppError('Could not save the members. Nothing was registered; please try again.', 500);

        for (const p of prepared) {
            Object.assign(rows[p.index], {
                userId: (saved ?? []).find((u) => u.raNumber === p.raNumber)?.id,
                status: 'created',
                raNumber: p.raNumber,
                tempPassword: p.tempPassword,
                chosenPassword: p.chosen,
            });
        }
    }

    const problems = rows.filter((r) => r.status === 'duplicate' || r.status === 'invalid').length;
    return { summary: { total: rows.length, ok: rows.length - problems, problems }, rows };
}
