import type { AuthUser } from './auth.js';

declare global {
    namespace Express {
        interface Request {
            /** Set by `protect`. Handlers behind `protect` can rely on it. */
            user: AuthUser;
            /** The server-side session behind this request, when it was made with one. */
            sessionId?: string;
        }
    }
}

export {};
