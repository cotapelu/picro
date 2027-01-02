// Diff - render diff có màu và tô sáng thay đổi trong dòng
// Bắt chước nguyên tắc pi-mono components/diff.ts:
//   - Dòng ngữ cảnh: mờ; dòng xóa: đỏ; dòng thêm: xanh
//   - Khi một dòng xóa đổi thành một dòng thêm, làm diff theo từ và tô
//     ngược phần thay đổi
//   - Tách phần thụt lề chung để chèn lùi không nuốt thụt lề
//   - Tab -> 3 khoảng trắng
// Port sang TSX riêng, khon copy code truc iep.


import { paint, paintStyle, type ThemeLike } from "../theme-like.js";

interface ParsedLine {
  prefix: string;
  lineNum: string;
  content: string;
}

/** Tách dòng diff dạng "+123 nội dung" / "-123 nội dung" / " 123 nội dung". */
function parseDiffLine(line: string): ParsedLine | null {
  const m = /^([+-\s])(\s*\d*)\s(.*)$/.exec(line);
  if (!m) return null;

  const prefix = m[1];
  const lineNum = m[2];
  const content = m[3];
  if (prefix === undefined || lineNum === undefined || content === undefined) return null;

  return { prefix, lineNum, content };
}

function replaceTabs(text: string): string {
  return text.replace(/\t/g, "   ");
}

/** Xây ma trận LCS (dp) cho hai mảng từ — DP ngược từ cuối. */
function buildLcsMatrix(oldWords: string[], newWords: string[]): number[][] {
  const n = oldWords.length;
  const m = newWords.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => Array.from({ length: m + 1 }, () => 0));
  for (let i = n - 1; i >= 0; i--) {
    const rowI = dp[i];
    const rowI1 = dp[i + 1];
    if (rowI === undefined || rowI1 === undefined) continue;
    for (let j = m - 1; j >= 0; j--) {
      const diag = rowI1[j + 1];
      const down = rowI1[j];
      const right = rowI[j + 1];
      if (diag === undefined || down === undefined || right === undefined) continue;
      rowI[j] = oldWords[i] === newWords[j] ? diag + 1 : Math.max(down, right);
    }
  }
  return dp;
}

/** Diff theo từ đơn giản (không cần thư viện ngoài). */
function wordDiff(oldText: string, newText: string): Array<{ value: string; removed?: boolean; added?: boolean }> {
  const oldWords = oldText.split(/(\s+)/).filter(Boolean);
  const newWords = newText.split(/(\s+)/).filter(Boolean);
  // Ma trận LCS cắt ngắn: chỉ cần chạy trên từ, đủ nhanh cho dòng diff.
  const dp = buildLcsMatrix(oldWords, newWords);
  const n = oldWords.length;
  const m = newWords.length;
  const parts: Array<{ value: string; removed?: boolean; added?: boolean }> = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    const oldWord = oldWords[i];
    const newWord = newWords[j];
    if (oldWord === undefined || newWord === undefined) break;
    if (oldWord === newWord) {
      parts.push({ value: oldWord });
      i++;
      j++;
      continue;
    }
    const down = dp[i + 1]?.[j];
    const right = dp[i]?.[j + 1];
    if (down !== undefined && right !== undefined && down >= right) {
      parts.push({ value: oldWord, removed: true });
      i++;
    } else {
      parts.push({ value: newWord, added: true });
      j++;
    }
  }
  while (i < n) {
    const oldWord = oldWords[i];
    if (oldWord === undefined) break;
    parts.push({ value: oldWord, removed: true });
    i++;
  }
  while (j < m) {
    const newWord = newWords[j];
    if (newWord === undefined) break;
    parts.push({ value: newWord, added: true });
    j++;
  }
  return parts;
}

interface IntraLineResult {
  removedLine: string;
  addedLine: string;
}

/* eslint-disable complexity */
function renderIntraLine(oldContent: string, newContent: string, theme?: ThemeLike): IntraLineResult {
  let commonIndent = 0;
  while (
    commonIndent < oldContent.length &&
    commonIndent < newContent.length &&
    oldContent[commonIndent] === newContent[commonIndent]
  ) {
    const ch = oldContent[commonIndent];
    if (ch === undefined || !/\s/.test(ch)) break;
    commonIndent++;
  }
  const indent = oldContent.slice(0, commonIndent);
  const parts = wordDiff(oldContent.slice(commonIndent), newContent.slice(commonIndent));

  const t = {
    fg: (token: string, text: string) => paint(theme, token, text),
    style: (text: string, style: { inverse?: boolean }) => paintStyle(theme, text, style),
  };
  let removedLine = indent;
  let addedLine = indent;
  let firstRemoved = true;
  let firstAdded = true;

  for (const part of parts) {
    if (part.removed) {
      let value = part.value;
      if (firstRemoved) {
        const leading = /^(\s*)/.exec(value)?.[1] ?? "";
        value = value.slice(leading.length);
        removedLine += leading;
        firstRemoved = false;
      }
      if (value) removedLine += t.style(value, { inverse: true });
    } else if (part.added) {
      let value = part.value;
      if (firstAdded) {
        const leading = /^(\s*)/.exec(value)?.[1] ?? "";
        value = value.slice(leading.length);
        addedLine += leading;
        firstAdded = false;
      }
      if (value) addedLine += t.style(value, { inverse: true });
    } else {
      removedLine += part.value;
      addedLine += part.value;
    }
  }
  return { removedLine, addedLine };
}

export interface RenderDiffOptions {
  /** Đường dẫn file (giữ để tương thích API). */
  filePath?: string;
}

/** Thu tất cả các dòng diff liên tiếp có cùng prefix ('-' hoặc '+'). */
function collectDiffBlocks(
  lines: string[],
  startIndex: number,
  prefix: string,
): { blocks: ParsedLine[]; nextIndex: number } {
  const blocks: ParsedLine[] = [];
  let i = startIndex;
  while (i < lines.length) {
    const line = lines[i];
    if (line === undefined) break;
    const p = parseDiffLine(line);
    if (!p || p.prefix !== prefix) break;
    blocks.push(p);
    i++;
  }
  return { blocks, nextIndex: i };
}

/** Render chuỗi diff thành văn bản có màu. */
export function renderDiff(diffText: string, _options: RenderDiffOptions = {}, theme?: ThemeLike): string {
  const t = {
    fg: (token: string, text: string) => paint(theme, token, text),
    style: (text: string, style: { inverse?: boolean }) => paintStyle(theme, text, style),
  };
  const lines = diffText.split("\n");
  const result: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (line === undefined) break;
    const parsed = parseDiffLine(line);
    if (!parsed) {
      result.push(t.fg("toolDiffContext", line));
      i++;
      continue;
    }

    if (parsed.prefix === "-") {
      const removedResult = collectDiffBlocks(lines, i, "-");
      i = removedResult.nextIndex;
      const addedResult = collectDiffBlocks(lines, i, "+");
      i = addedResult.nextIndex;

      const r = removedResult.blocks[0];
      const a = addedResult.blocks[0];
      if (r !== undefined && a !== undefined && removedResult.blocks.length === 1 && addedResult.blocks.length === 1) {
        const intra = renderIntraLine(replaceTabs(r.content), replaceTabs(a.content), theme);
        result.push(t.fg("toolDiffRemoved", `-${r.lineNum} ${intra.removedLine}`));
        result.push(t.fg("toolDiffAdded", `+${a.lineNum} ${intra.addedLine}`));
      } else {
        for (const r of removedResult.blocks)
          result.push(t.fg("toolDiffRemoved", `-${r.lineNum} ${replaceTabs(r.content)}`));
        for (const a of addedResult.blocks)
          result.push(t.fg("toolDiffAdded", `+${a.lineNum} ${replaceTabs(a.content)}`));
      }
    } else if (parsed.prefix === "+") {
      result.push(t.fg("toolDiffAdded", `+${parsed.lineNum} ${replaceTabs(parsed.content)}`));
      i++;
    } else {
      result.push(t.fg("toolDiffContext", ` ${parsed.lineNum} ${replaceTabs(parsed.content)}`));
      i++;
    }
  }
  return result.join("\n");
}