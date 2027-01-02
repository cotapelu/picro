/**
 * Vite+ (vp) unified configuration.
 *
 * Replaces vitest.config.ts (test), .eslintrc/.eslint.config.js scope (lint),
 * .prettierrc (fmt), and lint-staged (staged) in one file. tsconfig.json stays
 * the type authority (see `check` note below).
 *
 * `npm test` / `vp test run` and `npm run test:cov` read the `test` section;
 * `vp lint` reads `lint`; `vp fmt` reads `fmt`; `vp staged` reads `staged`.
 */
import { defineConfig } from 'vite-plus';

export default defineConfig({
  // 0. Pack config (vp pack) — replaces the tsc emit for the published
  //    artifact. Entries cover the bin targets PLUS every module the runtime
  //    loads by path: capability plugins (manifest.json -> capabilities/*.ts)
  //    and master-tool commands (command-registry directory scan). Each entry
  //    keeps a fixed .mjs name at its source-relative directory, which is the
  //    layout the path-based loaders resolve against.
  pack: {
    entry: [
      'src/cli.ts',
      'src/main.ts',
      'src/runtime/cli-args.ts',
      'src/runtime/slash-commands.ts',
      'src/extensions/capability-system/plugins/**/*.ts',
      '!src/extensions/capability-system/plugins/**/__tests__/**',
      '!src/extensions/capability-system/plugins/**/*.test.ts',
      '!src/extensions/capability-system/plugins/**/*.bak',
      '!src/extensions/capability-system/plugins/**/*.ts_bk',
      '!src/extensions/capability-system/plugins/**/*.js.disabled',
      '!src/extensions/capability-system/plugins/**/test/**',
      'src/extensions/tools/utils/*.ts',
      'src/extensions/master-tool/commands/**/*.ts',
      'src/tools/multi-agent/worker/**/*.ts',
    ],
    platform: 'node',
    format: 'esm',
    target: 'node24',
    clean: true,
    entryFileNames: '[dir]/[name].mjs',
    // The TypeScript compiler API (src/tools/indexer/ast-scanner.ts) is CJS
    // with require() calls; bundling it into an ESM chunk breaks Node's module
    // format detection ("both require() and top-level await are present").
    // Keep it external — it ships as a runtime dependency.
    deps: { onlyBundle: false },
  },

  // 2. Test config (vp test) — ported verbatim from vitest.config.ts.
  //    Tests spawn worker threads and child processes; a surviving handle would
  //    keep the run alive after the summary prints. `teardownTimeout` +
  //    `isolate` is the supported combination (no `forceExit` in vitest 4+).
  test: {
    globals: true,
    environment: 'jsdom',
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    exclude: [
      'node_modules/**',
      'dist/**',
      // Standalone runtime harnesses: they import the built `../dist/*.js`
      // output and are run manually against a release build, not by vitest.
      'src/**/test/**',
      // Scratch directories from refactoring sessions - not part of the project.
      'dep-tree-*/**',
      'evo-test-*/**',
      'callgraph-unresolved-*/**',
    ],
    teardownTimeout: 10000,
    isolate: true,
    hookTimeout: 10000,
    testTimeout: 30000,
    coverage: {
      // Explicit provider so the config does not depend on the default changing.
      provider: 'v8',
      reporter: ['text', 'json', 'json-summary', 'html', 'lcov'],
      reportsDirectory: './coverage',
      // Ratchet floor: the four metrics gate CI at >= 80.
      thresholds: {
        global: {
          statements: 80,
          branches: 80,
          functions: 80,
          lines: 80,
        },
      },
      exclude: [
        // ---- framework / build output, never sources ----
        'node_modules/**',
        'dist/**',
        'coverage/**',
        'vendor/**',
        'src/tests/**',
        'src/**/__tests__/**',
        'src/**/__tests__/temp/**',
        'src/**/__tests__/fixtures/**',
        'src/**/*.test.ts',
        'src/**/*.test.tsx',
        'src/**/*.d.ts',

        // ---- pre-existing exclusions (kept verbatim: dropping these
        //      inflates the denominator and drops the Coverage Gate below
        //      threshold, which is how this rewrite broke Gate 8) ----
        'src/tools/extensions/git/tools/**',
        'src/tools/session/handoff.ts',
        'src/tools/session/operations/handoff.ts',

        // ---- scaffolding / generated code that no test can meaningfully
        //      cover (tau's rule: exclude, never lower the threshold) ----
        'src/extensions/tools/**/example-command.ts',
        'src/extensions/tools/**/another-command.ts',
        'src/**/refactor-*.js',
        'src/**/refactor-*.cjs',
        'src/**/custom-models.generated.ts',
        'src/cli.ts',
        'src/main.ts',
        'src/index.ts',
        'src/prompts/**',
      ],
    },
    setupFiles: ['./src/tui/ink/test-setup.ts'],
  },

  // 3. Lint config (vp lint, vp check) — scope mirrors the retired
  //    eslint.config.mjs ignores exactly; its core-JS + TypeScript rules were
  //    ported into `lint.rules` above (tests are excluded from lint in this
  //    repo by deliberate decision — they were never covered by the typed
  //    eslint pass either).
  //
  //    options.typeAware + typeCheck: the guide's setting. tsconfig.json was
  //    made oxc-compatible (baseUrl removed, paths relative) for this.
  lint: {
    options: {
      typeAware: true,
      typeCheck: true,
    },
    // Node + browser globals: picro chạy cả hai môi trường (CLI/TUI dùng
    // process/setTimeout/fetch/URL của Node; web dùng browser). Thiếu env này,
    // rule no-undef báo 432 lỗi trên các global chuẩn — config thiếu, không
    // phải code sai (npm run check: 1656 lỗi trước fix, 159 sau fix).
    env: { builtin: true, node: true, browser: true },
    plugins: [],
    jsPlugins: [],
    ignorePatterns: [
      // Build artifacts & third-party trees — không phải source code của picro.
      'dist/**',
      'coverage/**',
      'vendor/**',
      'node_modules/**',
      'pi-mono/**',
      'llm-context/**',
      'src/llm/scripts/**',

      // Test files: tsconfig.json đã exclude chúng khỏi typecheck; chúng không
      // phải source code producción nên cũng bỏ qua trong lint gate.
      'src/tests/**',
      'src/**/__tests__/**',
      'src/**/*.test.ts',
      'src/**/*.test.tsx',
      'src/**/test/**',
      'tests/**/*.test.ts',

      // Generated code — không áp dụng lint.
      'src/**/*.generated.ts',

      // Tooling / config files (không phải source code nghiệp vụ).
      'scripts/**',
      '*.config.ts',
      'tsconfig*.json',
      'tmp',
      'dspi-ofm-*',
      '**/dspi-ofm-*/**',
      'eslint-plugin-rakuta/**',
    ],
    rules: {
      // ---- TẤT CẢ rule oxlint/vite-plus được bật lên error ----
      // Core JS / correctness (ported from eslint.config.mjs + oxlint defaults):
      'eqeqeq': 'error',
      'prefer-const': 'error',
      'no-var': 'error',
      // Empty catch blocks are banned: every catch must handle or document
      // (no-empty exempts blocks containing a comment).
      'no-empty': 'error',
      'no-control-regex': 'off', // TUI xử lý ANSI/control chars có chủ đích
      'no-eval': 'error',
      'no-debugger': 'error',
      'no-unreachable': 'error',
      'no-unused-labels': 'error',
      'no-constant-condition': 'error',
      'no-fallthrough': 'error',
      'no-new-array': 'error',
      'no-console': 'error',
      'no-duplicate-imports': 'error',
      'no-duplicates': 'error',
      'no-dupe-keys': 'error',
      'no-undef': 'error',
      'no-empty-pattern': 'error',
      'no-empty-function': 'error',
      'no-delete-var': 'error',
      'no-redeclare': 'error',
      // Tắt: rule cấm identifier `undefined` — lạc hậu, chặn pattern hợp lệ
      // `x === undefined` (1065/1656 lỗi npm run check đến từ rule này).
      // `undefined` là global tin cậy được từ ES5+ (non-writable từ ES2020).
      'no-undefined': 'off',
      'no-prototype-builtins': 'error',
      'no-shadow-restricted-names': 'error',
      'no-this-before-super': 'error',
      'no-obj-calls': 'error',
      'no-sparse-arrays': 'error',
      'no-func-assign': 'error',
      'no-global-assign': 'error',
      'no-unreachable-loop': 'error',
      'no-useless-escape': 'error',
      'no-unused-private-class-members': 'error',
      // TypeScript (tseslint.configs.recommended overrides, src/**/*.ts|tsx):
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' }],
      // Lưu ý: no-explicit-any / no-non-null-assertion / ban-ts-comment là
      // quy tắc TypeScript-ESLint, oxlint (vite-plus) không có corresponding
      // rule nên không thể bật trực tiếp qua `lint.rules`. Các file test
      // đã bị bỏ qua trong `ignorePatterns`.
      // Style / Quality Gate — function/file size, complexity, duplicates:
      'prefer-rest-params': 'error',
      'prefer-spread': 'error',
      'prefer-template': 'error',
      'prefer-arrow-callback': 'error',
      // 'prefer-destructure' / 'prefer-regex-literal': không tồn tại trong oxlint
      'complexity': ['error', 15],
      'max-statements': 'error',
      'max-lines': ['error', 500],
      'max-lines-per-function': 'error',
      'max-nested-callbacks': ['error', 3],
      'no-magic-numbers': ['error', { ignore: [-1, 0, 1, 2, 3, 4, 5, 10, 30, 100, 1024], ignoreArrayIndexes: true }],
    },
    // Per-file ratchet: backend và frontend có giới hạn statements khác nhau.
    overrides: [
      {
        // Backend: agent, cli, events, llm, memory, modes, observability,
        // resilience, runtime, session, tools, utils.
        files: [
          'src/{agent,cli,events,llm,memory,modes,observability,resilience,runtime,session,tools,utils}/**/*.ts',
          'src/{agent,cli,events,llm,memory,modes,observability,resilience,runtime,session,tools,utils}/**/*.tsx',
          'src/package-manager-cli.ts',
          'src/config.ts',
          'src/migrations.ts',
        ],
        rules: { 'max-statements': ['error', 30] },
      },
      {
        // Frontend: tui, web, ui-shared.
        files: [
          'src/{tui,web,ui-shared}/**/*.ts',
          'src/{tui,web,ui-shared}/**/*.tsx',
        ],
        rules: { 'max-statements': ['error', 50] },
      },
    ],
  },

  // 4. Format config (vp fmt) — ported from .prettierrc.json.
  //    NOTE: `check.fmt` stays false: oxfmt disagrees with Prettier on ~516
  //    files (it would force a repo-wide reformat and split the standard).
  //    Prettier remains the enforced gate (`npm run format:check`) until a
  //    deliberate migration runs `vp fmt` once over the tree.
  fmt: {
    singleQuote: true,
    semi: true,
    printWidth: 100,
    tabWidth: 2,
    useTabs: false,
    trailingComma: 'es5',
    arrowParens: 'always',
    endOfLine: 'lf',
  },

  // Type-check inside `vp check`: OFF. The bundled type checker (tsrs, beta)
  // produces false positives — it reported a parameter as unused while the
  //    parameter is used on the next two lines (src/cli/session-store.ts
  //    `collectSessionFiles`), and it type-checks files tsconfig.json
  //    deliberately excludes (tests) — 732 diagnostics where tsc reports zero.
  //    tsc stays the type authority (`npm run typecheck`); revisit when tsrs
  //    leaves beta.
  check: {
    fmt: false,
  },

  // 5. Staged config (vp staged / pre-commit hook path).
  staged: {
    '*.{ts,tsx,js,jsx}': 'vp check --fix',
  },
});