// Latex - render biểu thức toán học thành ký tự Unicode
// Bắt chước nguyên tắc pi-tui latex.ts (bản rút gọn, đúng phạm vi dùng):
//   - Bảng ký hiệu \command -> Unicode
//   - Chỉ số trên/dưới, phân số, căn thức, vector đơn vị
//   - Môi trường matrix/cases tạo bố cục nhiều dòng
//   - Lệnh không hỗ trợ -> trả về undefined để hiển thị markdown gốc
// Port sang TSX riêng, khong copy code truc iep.
/* eslint-disable complexity */

import { visibleWidth } from "../text/TerminalText.js";

import {
  Layout,
  LayoutNode,
  MARKER_END,
  MARKER_START,
  PROTECTED_SPACE,
} from "./latex-data.js";
import { LatexParser } from "./latex-parser.js";

function padLayoutLine(line: string, width: number, centered = false): string {
  const padding = Math.max(0, width - visibleWidth(line));
  const left = centered ? Math.floor(padding / 2) : 0;
  // Khoảng đệm dùng PROTECTED_SPACE để các bước normalize/trim ở sau không xóa
  // nó; renderLatex đổi trở lại thành space thường ở cuối.
  return `${PROTECTED_SPACE.repeat(left)}${line}${PROTECTED_SPACE.repeat(padding - left)}`;
}

function joinLayouts(layouts: readonly Layout[]): Layout {
  if (layouts.length === 0) return { lines: [""], width: 0, baseline: 0 };
  const baseline = Math.max(...layouts.map((l) => l.baseline));
  const below = Math.max(...layouts.map((l) => l.lines.length - l.baseline - 1));
  const lines: string[] = [];
  for (let row = 0; row <= baseline + below; row++) {
    let line = "";
    for (const layout of layouts) {
      const sourceRow = row - baseline + layout.baseline;
      line +=
        sourceRow >= 0 && sourceRow < layout.lines.length
          ? padLayoutLine(layout.lines[sourceRow] ?? "", layout.width)
          : PROTECTED_SPACE.repeat(layout.width);
    }
    lines.push(line.trimEnd());
  }
  return { lines, width: layouts.reduce((w, l) => w + l.width, 0), baseline };
}

function nodeToLayout(node: LayoutNode, nodes: readonly LayoutNode[]): Layout {
  if (node.type === "fraction") {
    const num = renderLayout(node.numerator ?? "", nodes);
    const den = renderLayout(node.denominator ?? "", nodes);
    const contentWidth = Math.max(num.width, den.width, 1);
    const width = contentWidth + 2;
    return {
      lines: [
        ...num.lines.map((l) => padLayoutLine(l, width, true)),
        ` ${"─".repeat(contentWidth)} `,
        ...den.lines.map((l) => padLayoutLine(l, width, true)),
      ],
      width,
      baseline: num.lines.length,
    };
  }
  if (node.type === "operator") {
    const contentWidth = Math.max(
      visibleWidth(node.operator ?? ""),
      node.lower === undefined ? 0 : visibleWidth(node.lower),
      node.upper === undefined ? 0 : visibleWidth(node.upper),
    );
    const lines: string[] = [];
    if (node.upper !== undefined) lines.push(`${padLayoutLine(node.upper, contentWidth, true)} `);
    lines.push(`${padLayoutLine(node.operator ?? "", contentWidth, true)} `);
    if (node.lower !== undefined) lines.push(`${padLayoutLine(node.lower, contentWidth, true)} `);
    return { lines, width: contentWidth + 1, baseline: node.upper === undefined ? 0 : 1 };
  }
  if (node.type === "script") {
    const upper = node.upper === undefined ? undefined : renderLayout(node.upper, nodes);
    const lower = node.lower === undefined ? undefined : renderLayout(node.lower, nodes);
    const width = Math.max(upper?.width ?? 0, lower?.width ?? 0);
    return {
      lines: [
        ...(upper?.lines.map((l) => padLayoutLine(l, width)) ?? []),
        PROTECTED_SPACE.repeat(width),
        ...(lower?.lines.map((l) => padLayoutLine(l, width)) ?? []),
      ],
      width,
      baseline: upper?.lines.length ?? 0,
    };
  }
  const width = Math.max(0, ...(node.lines ?? []).map((l) => visibleWidth(l)));
  return { lines: (node.lines ?? []).map((l) => padLayoutLine(l, width)), width, baseline: node.baseline ?? 0 };
}

function renderLayout(source: string, nodes: readonly LayoutNode[]): Layout {
  const rendered: string[] = [];
  let firstBaseline = 0;
  for (const sourceLine of source.split("\n")) {
    const layouts: Layout[] = [];
    let position = 0;
    let previous: LayoutNode | undefined;
    const markerRe = new RegExp(`${MARKER_START}(\\d+)${MARKER_END}`, "g");
    for (const match of sourceLine.matchAll(markerRe)) {
      const index = match.index ?? 0;
      const node = nodes[Number(match[1])];
      if (!node) continue;
      if (index > position) {
        const sliced = sourceLine.slice(position, index);
        const trimmed = (previous ? sliced.trimStart() : sliced).trimEnd();
        const text = trimmed ? trimmed : " ";
        layouts.push({ lines: [text], width: visibleWidth(text), baseline: 0 });
      }
      layouts.push(nodeToLayout(node, nodes));
      position = index + match[0].length;
      previous = node;
    }
    if (position < sourceLine.length) {
      const sliced = sourceLine.slice(position);
      const trimmed = previous ? sliced.trimStart() : sliced;
      layouts.push({ lines: [trimmed], width: visibleWidth(trimmed), baseline: 0 });
    }
    const layout = joinLayouts(layouts);
    if (rendered.length === 0) firstBaseline = layout.baseline;
    rendered.push(...layout.lines);
  }
  return {
    lines: rendered,
    width: Math.max(0, ...rendered.map((l) => visibleWidth(l))),
    baseline: firstBaseline,
  };
}

export interface RenderLatexOptions {
  /** Xếp phân số và giới hạn theo chiều dọc cho công thức display. */
  display?: boolean;
}

/** Render biểu thức LaTeX thành Unicode cho terminal; undefined nếu không hỗ trợ. */
export function renderLatex(source: string, options: RenderLatexOptions = {}): string | undefined {
  const nodes: LayoutNode[] = [];
  const rendered = new LatexParser(source, nodes, options.display === true).render();
  if (rendered === undefined) return undefined;
  if (nodes.length === 0) return rendered;
  const lines = renderLayout(rendered, nodes).lines;
  const indentation = Math.min(
    ...lines.filter((l) => l.trim()).map((l) => l.length - l.trimStart().length),
  );
  return lines
    .map((l) => l.slice(indentation).trimEnd())
    .join("\n")
    .trimEnd()
    // PROTECTED_SPACE chỉ là ký tự giữ chỗ trong lúc dựng bố cục.
    .replaceAll(PROTECTED_SPACE, " ");
}
