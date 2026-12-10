import { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import { env } from '../config/env.js';
import { logger } from '../lib/logger.js';
import { AppError } from '../utils/AppError.js';

interface ErrorBody {
    status: 'fail' | 'error';
    message: string;
    errors?: { path: string; message: string }[];
    stack?: string;
}

/** Translates any thrown value into a safe JSON response. Unexpected errors never leak details in production. */
export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction): void {
    let statusCode = 500;
    const body: ErrorBody = { status: 'error', message: 'Something went wrong' };

    if (err instanceof AppError) {
        statusCode = err.statusCode;
        body.status = err.status === 'fail' ? 'fail' : 'error';
        body.message = err.message;
    } else if (err instanceof ZodError) {
        statusCode = 400;
        body.status = 'fail';
        body.message = 'Invalid input';
        body.errors = err.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
    } else if (err instanceof Error && (err.name === 'JsonWebTokenError' || err.name === 'TokenExpiredError')) {
        statusCode = 401;
        body.status = 'fail';
        body.message = 'Your session is invalid or has expired. Please log in again.';
    } else if (err instanceof Error && (err as { type?: string }).type === 'entity.parse.failed') {
        statusCode = 400;
        body.status = 'fail';
        body.message = 'Malformed JSON body';
    } else {
        logger.error({ err, method: req.method, url: req.originalUrl }, 'Unhandled error');
        if (env.NODE_ENV !== 'production' && err instanceof Error) body.message = err.message;
    }

    if (env.NODE_ENV === 'development' && err instanceof Error) body.stack = err.stack;
    res.status(statusCode).json(body);
}
