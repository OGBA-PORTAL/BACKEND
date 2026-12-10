import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import prettier from 'eslint-config-prettier';

export default tseslint.config(
    { ignores: ['dist/**', 'node_modules/**', 'coverage/**', 'scripts/**', '*.js', 'seed-user.ts'] },
    js.configs.recommended,
    ...tseslint.configs.recommended,
    {
        languageOptions: { globals: globals.node },
        rules: {
            '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
            // No implicit escape hatches: the few justified uses carry an eslint-disable with a reason.
            '@typescript-eslint/no-explicit-any': 'error',
            'no-console': 'warn',
            eqeqeq: ['error', 'always'],
        },
    },
    prettier,
);
