#!/usr/bin/env node
/**
 * Khoi phuc source files tu eslint JSON report (truong `source`).
 * Dung de rollback khi codemod lam hong file.
 * Usage: node scripts/restore-from-report.mjs <report.json> [--apply]
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const reportPath = process.argv[2];
const APPLY = process.argv.includes('--apply');
if (!reportPath) {
  console.error('Usage: node scripts/restore-from-report.mjs <report.json> [--apply]');
  process.exit(1);
}
const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
let restored = 0;
for (const f of report) {
  if (!f.source) continue;
  const rel = path.relative(ROOT, f.filePath);
  if (rel.startsWith('..') || path.isAbsolute(rel)) continue;
  const target = path.join(ROOT, rel);
  if (!fs.existsSync(target)) continue;
  const current = fs.readFileSync(target, 'utf8');
  if (current !== f.source) {
    if (APPLY) fs.writeFileSync(target, f.source);
    restored++;
  }
}
console.log(`${APPLY ? 'restored' : 'would restore'} ${restored} files`);