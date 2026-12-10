import pino from 'pino';
import { env } from '../config/env.js';

/** Structured JSON logs in production; silent under test. */
export const logger = pino({
    level: env.NODE_ENV === 'test' ? 'silent' : env.NODE_ENV === 'production' ? 'info' : 'debug',
    redact: ['req.headers.authorization', 'req.headers.cookie', '*.password', '*.newPassword', '*.currentPassword'],
});
