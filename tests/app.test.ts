import jwt from 'jsonwebtoken';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import app from '../src/app.js';

describe('API surface (no database needed)', () => {
    it('GET /health', async () => {
        const res = await request(app).get('/health');
        expect(res.status).toBe(200);
        expect(res.body.status).toBe('ok');
    });

    it('unknown routes return a JSON 404', async () => {
        const res = await request(app).get('/api/nope');
        expect(res.status).toBe(404);
        expect(res.body.status).toBe('fail');
    });

    it('login rejects an empty body before touching the database', async () => {
        const res = await request(app).post('/api/auth/login').send({});
        expect(res.status).toBe(400);
        expect(res.body.errors.map((e: { path: string }) => e.path)).toContain('raNumber');
    });

    it('protected routes require a token', async () => {
        for (const path of ['/api/users/me', '/api/exams', '/api/results/my']) {
            const res = await request(app).get(path);
            expect(res.status, path).toBe(401);
        }
    });

    it('a forged or garbage token is a 401, not a 500', async () => {
        const garbage = await request(app).get('/api/users/me').set('Authorization', 'Bearer not-a-jwt');
        expect(garbage.status).toBe(401);
        const forged = jwt.sign({ id: 'x' }, 'some-other-secret');
        const res = await request(app).get('/api/users/me').set('Authorization', `Bearer ${forged}`);
        expect(res.status).toBe(401);
    });

    it('registering requires authentication', async () => {
        const res = await request(app)
            .post('/api/auth/register')
            .send({ firstName: 'A', lastName: 'B', password: 'secret1' });
        expect(res.status).toBe(401);
    });
});
