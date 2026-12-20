// Mermaid - thay khối mã mermaid bằng sơ đồ Unicode trong terminal
// Bắt chước nguyên tắc pi-mono components/mermaid.ts:
//   - Mỗi dòng sơ đồ bọc trong code span để giữ khoảng trắng và ký tự khung
//   - Chọn dấu backtick dài hơn mọi run backtick trong nội dung
//   - Dùng non-breaking space cho dòng trống để giữ chiều cao
//   - Chỉ render cho user/assistant/summary, không render khi đang stream
//     (trừ chế độ streaming) và khi chế độ off
//   - Sơ đồ quá rộng hoặc lỗi: giữ nguyên khối mã gốc
// Port sang TSX riêng, khon copy code truc iep.

import type { MarkdownTransformer } from "./markdown-transform.js";

export interface MermaidRenderResult {
  plain: string[];
  styled?: unknown[];
  width: number;
  warnings: string[];
}

export interface MermaidRenderer {
  render(source: string): MermaidRenderResult | undefined;
}

export interface CreateMermaidTransformerOptions {
  getMode: () => "off" | "on" | "streaming";
  /** Bộ render sơ đồ bên ngoài (lovely-mermaid hoặc tương đương). */
  renderer?: MermaidRenderer;
  /** Màu cho khung, chữ, cạnh, tiêu đề sơ đồ. */
  theme?: {
    border?: string;
    text?: string;
    edge?: string;
    title?: string;
  };
}

/** Bọc một dòng trong code span, chọn fence dài đủ. */
function codeSpan(line: string): string {
  const content = line || "\u00a0";
  const longestRun = Math.max(0, ...Array.from(content.matchAll(/`+/g), (m) => m[0].length));
  const fence = "`".repeat(longestRun + 1);
  const padding = content.startsWith("`") || content.endsWith("`") ? " " : "";
  return `${fence}${padding}${content}${padding}${fence}`;
}

function isMermaidBlock(firstLine: string): boolean {
  return firstLine.trim().split(/\s+/)[0]?.toLowerCase() === "mermaid";
}

function extractSource(block: string): string {
  const firstLine = block.split("\n", 1)[0] ?? "";
  return block.slice(firstLine.length).replace(/^\n/, "");
}

function renderMermaidBlock(
  block: string,
  context: { isStreaming: boolean; availableWidth: number },
  options: { renderer: NonNullable<CreateMermaidTransformerOptions["renderer"]> },
): string {
  const firstLine = block.split("\n", 1)[0] ?? "";
  if (!isMermaidBlock(firstLine)) {
    return `\`\`\`${block}\`\`\``;
  }
  const source = extractSource(block);
  const art = options.renderer!.render(source);
  if (!art || art.width > context.availableWidth) {
    return `\`\`\`${block}\`\`\``;
  }
  if (!context.isStreaming && art.warnings.length > 0) {
    const suffix = art.warnings.length > 1 ? ` (+${art.warnings.length - 1} more)` : "";
    const warning = `Sơ đồ không render: ${art.warnings[0]}${suffix}`;
    return `\`\`\`${block}\`\`\`\n${codeSpan(warning)}  \n`;
  }
  const lines = art.plain;
  return `${lines.map(codeSpan).join("  \n")}\n`;
}

function processNonMermaidBlock(block: string, out: string[]): void {
  out.push("```", block, "```");
}

function processMermaidBlock(block: string, context: { isStreaming: boolean; availableWidth: number }, options: { renderer: NonNullable<CreateMermaidTransformerOptions["renderer"]> }, out: string[]): void {
  if (!context.isStreaming && block.trim() === "") return;
  const result = renderMermaidBlock(block, context, options);
  out.push(result);
}

/** Tạo transformer thay khối mermaid bằng sơ đồ. */
export function createMermaidMarkdownTransformer(options: CreateMermaidTransformerOptions): MarkdownTransformer {
  return (markdown, context) => {
    const mode = options.getMode();
    if (mode === "off") return markdown;
    if (context.messageType !== "user" && context.messageType !== "assistant" && context.messageType !== "summary") {
      return markdown;
    }
    if (context.isStreaming && mode !== "streaming") return markdown;
    if (!options.renderer) return markdown;

    const blocks = markdown.split(/```/);
    const out: string[] = [];
    blocks.forEach((block, index) => {
      const insideFence = index % 2 === 1;
      if (!insideFence) {
        out.push(block);
        return;
      }
      if (!options.renderer) {
        processNonMermaidBlock(block, out);
        return;
      }
      const mermaidContext = { isStreaming: context.isStreaming, availableWidth: context.availableWidth };
      const renderOptions = { renderer: options.renderer };
      if (index % 2 === 1) {
        processMermaidBlock(block, mermaidContext, renderOptions, out);
      } else {
        processNonMermaidBlock(block, out);
      }
    });
    return out.join("");
  };
}