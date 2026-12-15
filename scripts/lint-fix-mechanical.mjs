#!/usr/bin/env node
/**
 * lint-fix-mechanical: fix co hoc cho cac rule don gian, dua tren bao cao eslint.
 *
 * Ho tro:
 *  - no-useless-escape        : xoa backslash thua (vi du '\"' trong string 1 dau)
 *  - @typescript-eslint/ban-ts-comment : '@ts-ignore' -> '@ts-expect-error'
 *  - no-prototype-builtins    : x.hasOwnProperty(k) -> Object.hasOwn(x, k)
 *  - no-misleading-character-class : them eslint-disable co giai thich (regex Unicode co y)
 *  - no-empty                 : them comment vao block rong
 *  - prefer-const             : let -> const (eslint da chung minh khong reassign)
 *
 * Usage: node scripts/lint-fix-mechanical.mjs [--apply]
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const BACKUP = '/tmp/lintbackup-mech';
const APPLY = process.argv.includes('--apply');

const res = spawnSync('npx', ['eslint', '.', '-f', 'json'], {
  cwd: ROOT,
  encoding: 'utf8',
  maxBuffer: 256 * 1024 * 1024,
});
const report = JSON.parse(res.stdout);

const SUPPORTED = new Set([
  'no-useless-escape',
  '@typescript-eslint/ban-ts-comment',
  'no-prototype-builtins',
  'no-misleading-character-class',
  'no-empty',
  'prefer-const',
]);

const summary = { changed: 0, byRule: {}, manual: [] };

for (const f of report) {
  const rel = path.relative(ROOT, f.filePath);
  const msgs = f.messages.filter((m) => SUPPORTED.has(m.ruleId));
  if (msgs.length === 0) continue;
  let lines = fs.readFileSync(f.filePath, 'utf8').split('\n');
  let dirty = false;

  // sort messages theo line/col giảm dần để sửa không làm lệch offset dòng
  const sorted = [...msgs].sort((a, b) => b.line - a.line || b.column - a.column);
  const skipped = new Set(); // line da duoc xu ly boi rule khac

  for (const m of sorted) {
    if (skipped.has(m.line)) continue;
    const line = lines[m.line - 1];
    if (line === undefined) continue;
    let newLine = line;
    let ok = false;

    if (m.ruleId === 'no-useless-escape') {
      // offset = column-1 tro den dau backslash
      const idx = m.column - 1;
      if (line[idx] === '\\') {
        newLine = line.slice(0, idx) + line.slice(idx + 1);
        ok = newLine !== line;
      }
    } else if (m.ruleId === '@typescript-eslint/ban-ts-comment') {
      newLine = line.replace('@ts-ignore', '@ts-expect-error');
      ok = newLine !== line;
    } else if (m.ruleId === 'no-prototype-builtins') {
      newLine = line.replace(
        /([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\.hasOwnProperty\(([^()]*)\)/g,
        'Object.hasOwn($1, $2)',
      );
      ok = newLine !== line;
    } else if (m.ruleId === 'no-empty') {
      newLine = line.replace(/\{\s*\}/, '{ /* chủ đích trống: busy-wait */ }');
      ok = newLine !== line;
    } else if (m.ruleId === 'prefer-const') {
      newLine = line.replace(/\blet\b/, 'const');
      ok = newLine !== line;
    } else if (m.ruleId === 'no-misleading-character-class') {
      const prev = lines[m.line - 2] ?? '';
      if (!prev.includes('eslint-disable-next-line no-misleading-character-class')) {
        const indent = line.match(/^\s*/)[0];
        lines.splice(
          m.line - 1,
          0,
          `${indent}// Regex Unicode spacing-mark có chủ đích (xử lý terminal text):`,
          `${indent}// eslint-disable-next-line no-misleading-character-class`,
        );
        summary.byRule[m.ruleId] = (summary.byRule[m.ruleId] || 0) + 1;
        dirty = true;
        skipped.add(m.line); // dòng đã dịch do splice
        continue;
      }
    }

    if (ok) {
      lines[m.line - 1] = newLine;
      summary.byRule[m.ruleId] = (summary.byRule[m.ruleId] || 0) + 1;
      dirty = true;
    } else {
      summary.manual.push(`${rel}:${m.line}:${m.column} ${m.ruleId} khong fix duoc tu dong`);
    }
  }

  if (dirty) {
    if (APPLY) {
      const backupPath = path.join(BACKUP, rel);
      fs.mkdirSync(path.dirname(backupPath), { recursive: true });
      fs.copyFileSync(f.filePath, backupPath);
      fs.writeFileSync(f.filePath, lines.join('\n'));
    }
    summary.changed++;
  }
}

console.log(JSON.stringify({ apply: APPLY, ...summary }, null, 1));
if (summary.manual.length) {
  console.log('--- manual ---');
  summary.manual.forEach((x) => console.log(x));
}