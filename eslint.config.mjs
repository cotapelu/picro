// @ts-check
import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

/**
 * Flat config cho picro CLI (TypeScript + React/ink).
 * Quality gate theo AGENTS.md: complexity <= 10, khong dead code, khong `any` ngam.
 */
export default tseslint.config(
  // 1. Ignore build artifacts & third-party trees
  {
    ignores: [
      'dist/**',
      'coverage/**',
      'node_modules/**',
      'pi-mono/**',
      'llm-context/**',
      'src/llm/scripts/**',
    ],
  },

  // 2. Base JS rules (moi file)
  js.configs.recommended,

  // 3. TypeScript source
  ...tseslint.configs.recommended,
  {
    files: ['src/**/*.ts', 'src/**/*.tsx'],
    languageOptions: {
      globals: { ...globals.node },
      parserOptions: { ecmaVersion: 2022, sourceType: 'module' },
    },
    rules: {
      eqeqeq: ['error', 'always'],
      'prefer-const': 'error',
      'no-var': 'error',
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-console': 'off',
      // TUI xử lý ANSI escape codes (\\x1b) và control chars có chủ đích
      'no-control-regex': 'off',
      complexity: ['warn', 10],
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' },
      ],
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-non-null-assertion': 'warn',
    },
  },

  // 4. Tests (vitest globals, luat hoi long hoa)
  {
    files: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    languageOptions: {
      globals: { ...globals.node, ...globals.vitest },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-non-null-assertion': 'off',
      // Test co chu tam pass sai kieu de kiem tra runtime behavior
      '@typescript-eslint/ban-ts-comment': 'off',
    },
  },

  // 5. Build/tooling scripts (Node CJS + ESM)
  {
    files: ['scripts/**/*.cjs'],
    languageOptions: { globals: { ...globals.node }, sourceType: 'commonjs' },
    rules: {
      // CommonJS script hop le dung require()
      '@typescript-eslint/no-require-imports': 'off',
    },
  },

  // 6. Lưu ý: no-control-regex được tắt toàn cục ở dưới vì project này
  // xử lý terminal ANSI/control chars có chủ đích (sanitize output, strip ANSI).
  // Xem ghi chú trong rules block chính.
  {
    files: ['scripts/**/*.mjs', '*.config.ts', '*.config.mjs'],
    languageOptions: { globals: { ...globals.node }, sourceType: 'module' },
  },
);