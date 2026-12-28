import { lockMinutes, minutesLeft } from '../domain/loginLock.js';
import { logAudit } from '../utils/auditLogger.js';
import bcrypt from 'bcrypt';
import { supabase } from '../config/supabase.js';
import { generateRaNumber } from '../utils/raGenerator.js';
import { AppError } from '../utils/AppError.js';

export interface SignupInput {
    firstName: string;
    lastName: string;
    password: string;
    churchId?: string | null;
    rankId?: string | null;
    role?: string | null;
}

export class AuthService {
    async signup(userData: SignupInput) {
        // Sanitize inputs: Convert empty strings to null/undefined
        if (userData.churchId === '') userData.churchId = null;
        if (userData.rankId === '') userData.rankId = null;
        if (userData.role === '') userData.role = null;

        // 1) Handle Special Roles (Assoc Officer / Sys Admin) that might not send churchId
        if (!userData.churchId) {
            if (userData.role === 'ASSOCIATION_OFFICER') {
                const { data: assocChurch } = await supabase.from('churches').select('id').eq('code', 'ASSOC').single();
                if (assocChurch) userData.churchId = assocChurch.id;
            } else if (userData.role === 'SYSTEM_ADMIN') {
                const { data: hqChurch } = await supabase.from('churches').select('id').eq('code', 'HQ').single();
                if (hqChurch) userData.churchId = hqChurch.id;
            }
        }

        // 2) Verify Church ID is present (required for RA Number)
        if (!userData.churchId) {
            throw new AppError('Church ID is required to generate RA Number', 400);
        }

        // 2) Generate RA Number
        const raNumber = await generateRaNumber(userData.churchId);

        // 3) Duplicate name guard — reject if same name (or reversed) already exists in this church
        const first = userData.firstName.trim();
        const last = userData.lastName.trim();

        // Check normal order: John Doe
        const { data: forwardMatch } = await supabase
            .from('users')
            .select('id, raNumber, firstName, lastName')
            .eq('churchId', userData.churchId)
            .ilike('firstName', first)
            .ilike('lastName', last)
            .limit(1);

        // Check reversed order: Doe John (in case they swap first/last)
        const { data: reverseMatch } = await supabase
            .from('users')
            .select('id, raNumber, firstName, lastName')
            .eq('churchId', userData.churchId)
            .ilike('firstName', last)
            .ilike('lastName', first)
            .limit(1);

        const existingDuplicate = forwardMatch?.[0] ?? reverseMatch?.[0] ?? null;

        if (existingDuplicate) {
            throw new AppError(
                `A member named "${existingDuplicate.firstName} ${existingDuplicate.lastName}" already exists in this church (RA No: ${existingDuplicate.raNumber}). If this is a different person, please contact a System Admin.`,
                409,
            );
        }

        // 4) Hash password
        const hashedPassword = await bcrypt.hash(userData.password, 12);

        // 4) Create user
        const { data: newUser, error } = await supabase
            .from('users')
            .insert({
                raNumber,
                password: hashedPassword,
                firstName: userData.firstName,
                lastName: userData.lastName,
                churchId: userData.churchId,
                rankId: userData.rankId,
                role: userData.role || 'RA',
            })
            .select()
            .single();

        if (error) {
            throw new AppError(error.message, 500);
        }

        return newUser;
    }

    async login(raNumber: string, password: string) {
        // 1) Check if email and password exist
        if (!raNumber || !password) {
            throw new AppError('Please provide RA Number and password', 400);
        }

        // 2) Check if user exists
        const { data: user, error } = await supabase
            .from('users')
            .select('*, ranks(id, name, level), churches(id, name, code)') // We need password to compare, plus relations for UI
            .eq('raNumber', raNumber)
            .single();

        if (error || !user) {
            // Spend the same time as a real check so response time does not reveal which RA numbers exist
            await bcrypt.compare(password, await dummyHash());
            throw new AppError('Incorrect RA Number or password', 401);
        }

        // 3) A locked account is not even checked, so guessing cannot continue while it is locked
        const wait = minutesLeft(user.lockedUntil);
        if (wait > 0) {
            throw new AppError(
                `Too many wrong attempts. Try again in ${wait} minute${wait === 1 ? '' : 's'}, or ask your church admin to reset your password.`,
                429,
            );
        }

        // 4) Check if password is correct
        const correct = await bcrypt.compare(password, user.password);

        if (!correct) {
            const { data: count } = await supabase.rpc('record_login_failure', { p_user: user.id });
            const minutes = lockMinutes(Number(count ?? 0));
            if (minutes > 0) {
                await supabase
                    .from('users')
                    .update({ lockedUntil: new Date(Date.now() + minutes * 60000).toISOString() })
                    .eq('id', user.id);
                await logAudit({
                    userId: user.id,
                    action: 'ACCOUNT_LOCKED',
                    resource: 'USER',
                    resourceId: user.id,
                    details: { minutes, failures: Number(count) },
                });
            }
            throw new AppError('Incorrect RA Number or password', 401);
        }
        if (user.failedLoginCount || user.lockedUntil)
            await supabase.from('users').update({ failedLoginCount: 0, lockedUntil: null }).eq('id', user.id);

        // 5) Check Status
        if (user.status === 'SUSPENDED') {
            throw new AppError('Your account has been suspended. Please contact support.', 403);
        }
        if (user.status === 'PENDING_ACTIVATION') {
            throw new AppError('Your account is pending activation. Please wait for administrator approval.', 403);
        }

        return user; // Controller will handle token generation
    }
}

let dummy: Promise<string> | null = null;
const dummyHash = () => (dummy ??= bcrypt.hash('not-a-real-password', 12));

export const authService = new AuthService();
