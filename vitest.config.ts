import { defineConfig } from 'vitest/config';

export default defineConfig({
    test: {
        environment: 'node',
        include: ['tests/**/*.test.ts'],
        // Safe defaults so importing src/config/env.ts never needs real credentials in unit tests.
        env: {
            NODE_ENV: 'test',
            SUPABASE_URL: 'http://localhost:54321',
            SUPABASE_ANON_KEY: 'test-anon-key',
            SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key',
            JWT_SECRET: 'test-jwt-secret-for-unit-tests',
            COOKIE_SECRET: 'test-cookie-secret-for-unit-tests',
        },
    },
});
