#!/usr/bin/env node
/**
 * fix-type-errors.js — Tự động fix các lỗi TypeScript phổ biến:
 * - TS4111: .prop → ['prop'] (index signature access)
 * - TS2345/TS18048/TS2532: undefined checks
 * - TS6133: unused vars (chỉ xóa biến private không dùng)
 *
 * Cách chạy: node scripts/fix-type-errors.js
 * Lưu ý: Script này chỉ fix các lỗi đơn giản, không sửa logic.
 */

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

function getErrorFile() {
  try {
    const output = execSync('npx tsc --noEmit 2>&1', { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 });
    const lines = output.split('\n').filter(l => l.includes('error TS'));
    return lines;
  } catch (e) {
    return (e.stdout || '').split('\n').filter(l => l.includes('error TS'));
  }
}

function parseError(line) {
  const match = line.match(/^([^(]+)\((\d+),(\d+)\): error (TS\d+): (.+?)(?:\s|$)/);
  if (!match) return null;
  return {
    file: match[1],
    line: parseInt(match[2]),
    col: parseInt(match[3]),
    code: match[4],
    message: match[5]
  };
}

function fixFile(filePath, errors) {
  if (!fs.existsSync(filePath)) return 0;
  let content = fs.readFileSync(filePath, 'utf8');
  const lines = content.split('\n');
  let fixed = 0;

  // Nhóm lỗi theo line
  const errorsByLine = {};
  for (const err of errors) {
    if (!errorsByLine[err.line]) errorsByLine[err.line] = [];
    errorsByLine[err.line].push(err);
  }

  for (const [lineNumStr, lineErrors] of Object.entries(errorsByLine)) {
    const lineIdx = parseInt(lineNumStr) - 1;
    if (lineIdx < 0 || lineIdx >= lines.length) continue;

    for (const err of lineErrors) {
      const line = lines[lineIdx];

      // TS4111: .prop → ['prop']
      if (err.code === 'TS4111') {
        const match = line.match(/\.([a-zA-Z_][a-zA-Z0-9_]*)/);
        if (match) {
          const prop = match[1];
          lines[lineIdx] = line.replace(`.${prop}`, `['${prop}']`);
          fixed++;
        }
      }

      // TS2345/TS18048/TS2532: undefined checks
      if (err.code === 'TS2345' || err.code === 'TS18048' || err.code === 'TS2532') {
        // Thêm ! sau biến có thể undefined
        const varMatch = line.match(/\b([a-zA-Z_][a-zA-Z0-9_]*)\b/);
        if (varMatch && !line.includes('!') && !line.includes('??')) {
          // Không sửa tự động, cần review
        }
      }

      // TS6133: unused vars - xóa biến private không dùng
      if (err.code === 'TS6133') {
        const varMatch = line.match(/private\s+([a-zA-Z_][a-zA-Z0-9_]*)/);
        if (varMatch) {
          const varName = varMatch[1];
          // Kiểm tra biến có được dùng trong file không
          const uses = (content.match(new RegExp(`\\b${varName}\\b`, 'g')) || []).length;
          if (uses <= 2) { // declaration + 1 reference có thể là comment
            // Comment out dòng khai báo
            lines[lineIdx] = `// ${line}`;
            fixed++;
          }
        }
      }
    }
  }

  if (fixed > 0) {
    fs.writeFileSync(filePath, lines.join('\n'));
  }
  return fixed;
}

// Main
const errors = getErrorFile();
console.log(`Tổng lỗi: ${errors.length}`);

const errorsByFile = {};
for (const line of errors) {
  const err = parseError(line);
  if (err) {
    if (!errorsByFile[err.file]) errorsByFile[err.file] = [];
    errorsByFile[err.file].push(err);
  }
}

let totalFixed = 0;
for (const [file, fileErrors] of Object.entries(errorsByFile)) {
  const fixed = fixFile(file, fileErrors);
  if (fixed > 0) {
    console.log(`${file}: đã fix ${fixed} lỗi`);
    totalFixed += fixed;
  }
}

console.log(`Tổng đã fix: ${totalFixed}/${errors.length}`);
