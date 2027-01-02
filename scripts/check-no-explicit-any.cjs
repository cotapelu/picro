#!/usr/bin/env node
/**
 * Ratchet gate for `typescript/no-explicit-any` on non-test source files.
 *
 * Why a custom script instead of vite.config lint.rules:
 * `vp lint` does not apply typescript/*-prefixed rules through its config
 * pipeline (verified: rule passes validation but has no effect), while the
 * raw oxlint CLI applies them correctly and honors eslint-disable comments.
 *
 * Ratchet semantics:
 * - count > baseline  -> FAIL (new `any` introduced; use `unknown`, a real
 *   type, or an eslint-disable comment with justification).
 * - count == baseline -> PASS.
 * - count < baseline  -> PASS + hint to lower ANY_BASELINE below.
 */
'use strict';

const { execFileSync } = require('node:child_process');

const ANY_BASELINE = 287;

const IGNORE_PATTERNS = [
  '**/*.test.ts',
  '**/*.test.tsx',
  '**/__tests__/**',
  '**/tests/**',
  '**/test/**',
  '**/*.generated.ts',
  'src/llm/scripts/**',
];

function runOxlint() {
  const args = ['oxlint', 'src', '-A', 'all', '-D', 'typescript/no-explicit-any', '--format=json'];
  for (const pattern of IGNORE_PATTERNS) {
    args.push('--ignore-pattern', pattern);
  }
  try {
    return execFileSync('npx', args, {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    // oxlint exits 1 when violations exist; stdout still holds the JSON.
    const stdout = error.stdout;
    if (typeof stdout === 'string' && stdout.trimStart().startsWith('{')) {
      return stdout;
    }
    throw error;
  }
}

function countExplicitAny(stdout) {
  const parsed = JSON.parse(stdout);
  const diagnostics = parsed.diagnostics;
  if (!Array.isArray(diagnostics)) {
    throw new Error('Unexpected oxlint JSON output: missing diagnostics array');
  }
  return diagnostics.filter((d) => d.severity === 'error').length;
}

function main() {
  let count;
  try {
    count = countExplicitAny(runOxlint());
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[ERROR] audit:any oxlint run failed - ${message} - check that oxlint is installed`);
    process.exit(1);
  }

  if (count > ANY_BASELINE) {
    console.error(
      `[ERROR] audit:any no-explicit-any count ${count} exceeds baseline ${ANY_BASELINE} ` +
        `(+${count - ANY_BASELINE} new) - use \`unknown\` or a concrete type instead of \`any\`, ` +
        `or add an eslint-disable comment with justification`,
    );
    process.exit(1);
  }

  console.log(`[audit:any] no-explicit-any count: ${count} (baseline: ${ANY_BASELINE})`);
  if (count < ANY_BASELINE) {
    console.log(`[audit:any] count dropped by ${ANY_BASELINE - count} - lower ANY_BASELINE in this script to lock in the gain`);
  }
}

main();