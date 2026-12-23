import eslint from '@eslint/js';
import html from 'eslint-plugin-html';
import { defineConfig, globalIgnores } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default defineConfig(
  globalIgnores(['atlas/', '.atlas/', '.claude/', 'dist/', 'dist-demo/', 'coverage/']),
  eslint.configs.recommended,
  {
    files: ['**/*.ts'],
    extends: [tseslint.configs.recommended],
    rules: {
      '@typescript-eslint/no-unsafe-function-type': 'warn',
      '@typescript-eslint/no-unused-vars': 'warn',
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/consistent-type-imports': [
        'error',
        {
          prefer: 'type-imports',
          fixStyle: 'separate-type-imports',
          disallowTypeAnnotations: true,
        },
      ],
    },
  },
  {
    files: ['src/**/*.js', '**/*.html'],
    languageOptions: { globals: globals.browser },
  },
  {
    files: ['test/**/*.js', 'tools/**/*.mjs'],
    languageOptions: { globals: globals.node },
  },
  {
    files: ['**/*.html'],
    plugins: { html },
  },
);
