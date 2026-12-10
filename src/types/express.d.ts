declare global {
    namespace Express {
        interface Request {
            user?: any; // Replaced by a concrete AuthUser type in the foundation refactor (1B)
        }
    }
}

export {};
