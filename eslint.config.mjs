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
            // Existing code uses `any` heavily; tightened to "error" once the foundation refactor has removed it.
            '@typescript-eslint/no-explicit-any': 'warn',
            'no-console': 'warn',
            eqeqeq: ['error', 'always'],
        },
    },
    prettier,
);
