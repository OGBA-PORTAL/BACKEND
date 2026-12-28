import { z } from 'zod';
import dotenv from 'dotenv';

dotenv.config();

/** A blank value in .env means "not set". */
const optional = <T extends z.ZodTypeAny>(schema: T) =>
    z.preprocess((v) => (v === '' ? undefined : v), schema.optional());

const envSchema = z.object({
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    PORT: z
        .string()
        .transform((val) => parseInt(val, 10))
        .default(3000),
    SUPABASE_URL: z.string().url('SUPABASE_URL must be a valid URL'),
    SUPABASE_ANON_KEY: z.string().min(1, 'SUPABASE_ANON_KEY is required'),
    SUPABASE_SERVICE_ROLE_KEY: z.string().min(1, 'SUPABASE_SERVICE_ROLE_KEY is required'),
    JWT_SECRET: z.string().min(10, 'JWT_SECRET must be at least 10 characters'),
    /** How long a login stays valid. */
    JWT_EXPIRES_DAYS: z.coerce.number().int().min(1).max(365).default(30),
    /** A browser session ends this many days after login, or after a day without use. */
    SESSION_DAYS: z.coerce.number().int().min(1).max(90).default(7),
    /** While true, tokens issued before server-side sessions still work. Turn off once everyone has signed in again. */
    ALLOW_LEGACY_JWT: z
        .enum(['true', 'false'])
        .default('true')
        .transform((v) => v === 'true'),
    COOKIE_SECRET: z.string().min(10, 'COOKIE_SECRET must be at least 10 characters'),
    /** Bachs online payments. Without a key the "Pay online" buttons report that it is not set up. */
    BACHS_API_KEY: optional(z.string().min(10)),
    BACHS_WEBHOOK_SECRET: optional(z.string().min(10)),
    /** Exam fees and unpaid annual dues stop an exam starting. Off until the association is ready. */
    ENFORCE_EXAM_PAYMENTS: z
        .enum(['true', 'false'])
        .default('false')
        .transform((v) => v === 'true'),
    BACHS_CURRENCY: z.string().length(3).default('NGN'),
    /** Public address of the web app. Bachs sends people back here after paying; it must be reachable from the internet. */
    PUBLIC_APP_URL: optional(z.string().url()),
});

const parsedEnv = envSchema.safeParse(process.env);

if (!parsedEnv.success) {
    // eslint-disable-next-line no-console -- the logger itself needs a valid env, so this runs before it exists
    console.error('❌ Invalid environment variables:', JSON.stringify(parsedEnv.error.format(), null, 2));
    process.exit(1);
}

export const env = parsedEnv.data;
