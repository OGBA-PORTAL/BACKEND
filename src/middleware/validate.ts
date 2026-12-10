import { NextFunction, Request, Response } from 'express';
import { ZodType } from 'zod';

interface Schemas {
    body?: ZodType;
    params?: ZodType;
    query?: ZodType;
}

/**
 * Validates request input with zod. On success `req.body` is replaced by the parsed value
 * (unknown keys stripped, types coerced); on failure a ZodError reaches the central error handler (400).
 * `params` and `query` are validated but left untouched (Express 5 exposes `req.query` read-only).
 */
export const validate =
    (schemas: Schemas) =>
    (req: Request, _res: Response, next: NextFunction): void => {
        try {
            if (schemas.params) schemas.params.parse(req.params);
            if (schemas.query) schemas.query.parse(req.query);
            if (schemas.body) req.body = schemas.body.parse(req.body ?? {});
            next();
        } catch (err) {
            next(err);
        }
    };
