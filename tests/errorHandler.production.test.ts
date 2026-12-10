import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/config/env.js', () => ({ env: { NODE_ENV: 'production' } }));
vi.mock('../src/lib/logger.js', () => ({ logger: { error: vi.fn() } }));

const { errorHandler } = await import('../src/middleware/errorHandler.js');

describe('errorHandler() in production', () => {
    const app = express();
    app.get('/boom', () => {
        throw new Error('connection string postgres://user:hunter2@host');
    });
    app.use(errorHandler);

    it('never leaks internal error text or stack traces', async () => {
        const res = await request(app).get('/boom');
        expect(res.status).toBe(500);
        expect(JSON.stringify(res.body)).not.toContain('hunter2');
        expect(res.body.stack).toBeUndefined();
        expect(res.body.message).toBe('Something went wrong');
    });
});
