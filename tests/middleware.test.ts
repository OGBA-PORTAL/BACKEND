import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { errorHandler } from '../src/middleware/errorHandler.js';
import { validate } from '../src/middleware/validate.js';
import { AppError } from '../src/utils/AppError.js';

const app = express();
app.use(express.json());
app.post(
    '/echo',
    validate({ body: z.object({ name: z.string().min(2), age: z.coerce.number().int().optional() }) }),
    (req, res) => {
        res.json(req.body);
    },
);
app.get('/app-error', () => {
    throw new AppError('nope', 403);
});
app.get('/boom', () => {
    throw new Error('database password is hunter2');
});
app.use(errorHandler);

describe('validate()', () => {
    it('passes valid input and strips unknown keys', async () => {
        const res = await request(app).post('/echo').send({ name: 'Ada', age: '12', isAdmin: true });
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ name: 'Ada', age: 12 });
    });
    it('rejects invalid input with field-level messages', async () => {
        const res = await request(app).post('/echo').send({ name: 'A' });
        expect(res.status).toBe(400);
        expect(res.body.status).toBe('fail');
        expect(res.body.errors[0].path).toBe('name');
    });
});

describe('errorHandler()', () => {
    it('returns AppError status and message', async () => {
        const res = await request(app).get('/app-error');
        expect(res.status).toBe(403);
        expect(res.body.message).toBe('nope');
    });
    it('answers 400 for malformed JSON', async () => {
        const res = await request(app).post('/echo').set('Content-Type', 'application/json').send('{bad');
        expect(res.status).toBe(400);
    });
    it('returns 500 for unexpected errors', async () => {
        const res = await request(app).get('/boom');
        expect(res.status).toBe(500);
        expect(res.body.status).toBe('error');
    });
});
