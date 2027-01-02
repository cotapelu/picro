// latex-parser - parser LaTeX → marker-annotated string (tách từ Latex.ts —
// Iteration 106). Dùng bảng ký hiệu + formatter từ latex-data.ts.
/* eslint-disable complexity */

import { visibleWidth } from "../text/TerminalText.js";
import {
  BLACKBOARD,
  COMMAND_PUNCT,
  FONT_SWITCHES,
  IGNORED,
  MARKER_END,
  MARKER_START,
  NAMED_OPERATORS,
  NEGATED,
  PLAIN_WRAPPERS,
  PROTECTED_SPACE,
  SPACING,
  SYMBOLS,
  formatFraction,
  formatRoot,
  formatScript,
  normalizeOutput,
  type LayoutNode,
} from "./latex-data.js";

export class LatexParser {
  private readonly source: string;
  private readonly nodes: LayoutNode[];
  private readonly display: boolean;
  private position = 0;
  private supported = true;

  constructor(source: string, nodes: LayoutNode[], display: boolean) {
    this.source = source;
    this.nodes = nodes;
    this.display = display;
  }

  render(): string | undefined {
    const rendered = this.parseSequence();
    if (!this.supported || this.position !== this.source.length) return undefined;
    return normalizeOutput(rendered);
  }

  private parseSequence(end?: string): string {
    let result = "";
    while (this.position < this.source.length) {
      const ch = this.source[this.position];
      if (end && ch === end) {
        this.position++;
        return result;
      }
      if (ch === "}") {
        this.supported = false;
        return result;
      }
      if (ch === "{") {
        this.position++;
        result += this.parseSequence("}");
        continue;
      }
      if (ch === "\\") {
        result += this.parseCommand();
        continue;
      }
      if (ch === "^" || ch === "_") {
        this.position++;
        result = result.trimEnd();
        result += this.parseScripts(ch);
        continue;
      }
      if (ch !== undefined && /\s/.test(ch)) {
        result += " ";
        this.position++;
        continue;
      }
      if (ch === "=" || ch === "<" || ch === ">") {
        result = `${result.trimEnd()} ${ch} `;
        this.position++;
        continue;
      }
      if (ch === "&" || ch === "~") {
        result += " ";
        this.position++;
        continue;
      }
      result += ch;
      this.position++;
    }
    if (end) this.supported = false;
    return result;
  }

  private parseScripts(marker: "^" | "_"): string {
    const sub = marker === "_" ? this.parseArgument() : undefined;
    const sup = marker === "^" ? this.parseArgument() : undefined;
    if (!this.display) {
      return (sub !== undefined ? formatScript(sub, "sub") : "") + (sup !== undefined ? formatScript(sup, "sup") : "");
    }
    const index =
      this.nodes.push({
        type: "script",
        lower: sub === undefined ? undefined : normalizeOutput(sub),
        upper: sup === undefined ? undefined : normalizeOutput(sup),
      }) - 1;
    return `${MARKER_START}${index}${MARKER_END}`;
  }

  private parseCommand(): string {
    this.position++;
    if (this.position >= this.source.length) {
      this.supported = false;
      return "";
    }
    let command: string;
    const first = this.source[this.position];
    if (first === undefined) {
      this.supported = false;
      return "";
    }
    if (first === "\n" || first === "\r") {
      this.position++;
      return " ";
    }
    if (/[A-Za-z]/.test(first)) {
      const start = this.position;
      while (this.position < this.source.length) {
        const ch = this.source[this.position];
        if (ch === undefined || !/[A-Za-z]/.test(ch)) break;
        this.position++;
      }
      command = this.source.slice(start, this.position);
    } else {
      command = first;
      this.position++;
    }
    return this.resolveCommandToken(command);
  }

  /**
   * Resolve a single LaTeX command token to its rendered string.
   * Simple tokens (\\, spacing, font switches, punct, |, left/right/middle)
   * are handled first; complex commands are delegated to dedicated parsers.
   */
  private resolveCommandToken(command: string): string {
    const simple = this.resolveSimpleCommandToken(command);
    if (simple !== undefined) return simple;

    if (command === "not") return this.parseNotCommand();
    if (command === "frac" || command === "dfrac" || command === "tfrac") return this.parseFractionCommand(command);
    if (command === "sqrt") return this.parseRootCommand();
    if (command === "binom" || command === "dbinom" || command === "tbinom") return this.parseBinomCommand();
    if (command === "mathbb") return this.parseMathbbCommand();
    if (command === "overset" || command === "stackrel") return this.parseOversetCommand();
    if (command === "underset") return this.parseUndersetCommand();
    if (NAMED_OPERATORS.has(command)) return ` ${command} `;
    if (PLAIN_WRAPPERS.has(command)) return this.parsePlainWrapperCommand(command);
    if (command === "begin") return this.parseEnvironment();
    if (command === "end") {
      this.supported = false;
      return "";
    }
    const symbol = SYMBOLS[command];
    if (symbol !== undefined) return symbol;
    this.supported = false;
    return `\\${command}`;
  }

  /**
   * Resolve tokens with no arguments; returns undefined when the token
   * needs a dedicated parser (not/frac/sqrt/binom/mathbb/overset/underset,
   * plain wrappers/begin/end or unknown symbols).
   */
  private resolveSimpleCommandToken(command: string): string | undefined {
    if (command === "\\") return "\n";
    if (SPACING.has(command)) return " ";
    if (FONT_SWITCHES.has(command) || IGNORED.has(command)) return "";
    if (COMMAND_PUNCT.has(command)) return command;
    if (command === "|") return "‖";
    if (command === "left" || command === "middle" || command === "right") {
      if (this.source[this.position] === ".") this.position++;
      return "";
    }
    return undefined;
  }

  private parseNotCommand(): string {
    const value = this.parseArgument().trim();
    const negated = NEGATED[value];
    if (negated !== undefined) return ` ${negated} `;
    const chars = [...value];
    if (chars.length === 0) {
      this.supported = false;
      return "";
    }
    return ` ${chars[0]}\u0338${chars.slice(1).join("")} `;
  }

  private parseFractionCommand(command: string): string {
    const num = this.parseArgument();
    const den = this.parseArgument();
    if (this.display && command !== "tfrac") {
      const index = this.nodes.push({ type: "fraction", numerator: normalizeOutput(num), denominator: normalizeOutput(den) }) - 1;
      return `${MARKER_START}${index}${MARKER_END}`;
    }
    return formatFraction(num, den);
  }

  private parseRootCommand(): string {
    const degree = this.parseOptional()?.trim();
    const value = this.parseArgument();
    if (degree === undefined || degree === "2") return formatRoot(value);
    if (degree === "3") return formatRoot(value, "∛");
    if (degree === "4") return formatRoot(value, "∜");
    return `${formatScript(degree, "sup")}${formatRoot(value)}`;
  }

  private parseBinomCommand(): string {
    return `(${this.parseArgument()} chọn ${this.parseArgument()})`;
  }

  private parseMathbbCommand(): string {
    return [...this.parseArgument()].map((c) => BLACKBOARD[c] ?? c).join("");
  }

  private parseOversetCommand(): string {
    const upper = this.parseArgument();
    const value = this.parseArgument().trim();
    return `${value}${formatScript(upper, "sup")}`;
  }

  private parseUndersetCommand(): string {
    const lower = this.parseArgument();
    const value = this.parseArgument().trim();
    return `${value}${formatScript(lower, "sub")}`;
  }

  private parsePlainWrapperCommand(command: string): string {
    const value = this.parseArgument();
    return command.startsWith("text") || command === "mbox" ? value : value.trim();
  }

  private parseArgument(): string {
    while (this.position < this.source.length) {
      const ws = this.source[this.position];
      if (ws === undefined || !/\s/.test(ws)) break;
      this.position++;
    }
    if (this.position >= this.source.length) {
      this.supported = false;
      return "";
    }
    if (this.source[this.position] === "{") {
      this.position++;
      return this.parseSequence("}");
    }
    if (this.source[this.position] === "\\") return this.parseCommand();
    const ch = this.source[this.position];
    this.position++;
    if (ch === undefined) {
      this.supported = false;
      return "";
    }
    return ch;
  }

  private parseOptional(): string | undefined {
    while (this.position < this.source.length) {
      const ws = this.source[this.position];
      if (ws === undefined || !/[ \t]/.test(ws)) break;
      this.position++;
    }
    if (this.source[this.position] !== "[") return undefined;
    const end = this.source.indexOf("]", this.position + 1);
    if (end < 0) {
      this.supported = false;
      return undefined;
    }
    const value = this.source.slice(this.position + 1, end);
    this.position = end + 1;
    return value;
  }

  private readRawGroup(): string | undefined {
    while (this.position < this.source.length) {
      const ws = this.source[this.position];
      if (ws === undefined || !/[ \t]/.test(ws)) break;
      this.position++;
    }
    if (this.source[this.position] !== "{") {
      this.supported = false;
      return undefined;
    }
    const start = ++this.position;
    let depth = 1;
    while (this.position < this.source.length) {
      const ch = this.source[this.position];
      if (ch === "\\") {
        this.position += 2;
        continue;
      }
      if (ch === "{") depth++;
      if (ch === "}") depth--;
      if (depth === 0) {
        const value = this.source.slice(start, this.position);
        this.position++;
        return value;
      }
      this.position++;
    }
    this.supported = false;
    return undefined;
  }

  private splitRows(body: string): string[] {
    return body.split(/\\\\(?:\[[^\]\n]*\])?/);
  }

  private parseEnvironment(): string {
    const name = this.readRawGroup();
    if (!name) return "";
    const endMarker = `\\end{${name}}`;
    const end = this.source.indexOf(endMarker, this.position);
    if (end < 0) {
      this.supported = false;
      return "";
    }
    const body = this.source.slice(this.position, end);
    this.position = end + endMarker.length;

    if (["matrix", "pmatrix", "bmatrix", "Bmatrix", "vmatrix", "Vmatrix", "smallmatrix", "array"].includes(name)) {
      const matrixBody = name === "array" ? body.replace(/^\s*\{[^}]*\}/, "") : body;
      return this.renderMatrix(name, matrixBody);
    }
    if (name === "cases" || name === "cases*") return this.renderCases(body);
    this.supported = false;
    return body;
  }

  private renderMatrix(name: string, body: string): string {
    const rows = this.splitRows(body)
      .map((row) => row.split("&").map((cell) => this.renderNested(cell, false).trim()))
      .filter((row) => row.some(Boolean));
    const colCount = Math.max(0, ...rows.map((r) => r.length));
    const colWidths = Array.from({ length: colCount }, (_, c) =>
      Math.max(0, ...rows.map((r) => visibleWidth(r[c] ?? ""))),
    );
    const formatted = rows.map((row) =>
      Array.from({ length: colCount }, (_, c) => {
        const cell = row[c] ?? "";
        return `${cell}${PROTECTED_SPACE.repeat(Math.max(0, (colWidths[c] ?? 0) - visibleWidth(cell)))}`;
      }).join(" │ "),
    );

    const delimiters: Record<string, [string, string, string, string, string, string]> = {
      pmatrix: ["⎛", "⎞", "⎜", "⎟", "⎝", "⎠"],
      bmatrix: ["⎡", "⎤", "⎢", "⎥", "⎣", "⎦"],
      Bmatrix: ["⎧", "⎫", "⎨", "⎬", "⎩", "⎭"],
      vmatrix: ["│", "│", "│", "│", "│", "│"],
      Vmatrix: ["║", "║", "║", "║", "║", "║"],
    };

    let lines: string[];
    if (name === "array" || name === "matrix" || name === "smallmatrix") {
      lines = formatted;
    } else {
      const d = delimiters[name];
      if (!d) {
        this.supported = false;
        return formatted.join("\n");
      }
      lines = formatted.map((row, i) => {
        const left = i === 0 ? d[0] : i === formatted.length - 1 ? d[4] : d[2];
        const right = i === 0 ? d[1] : i === formatted.length - 1 ? d[5] : d[3];
        return `${left} ${row} ${right}`;
      });
    }
    if (lines.length <= 1) return lines[0] ?? "";
    const index = this.nodes.push({ type: "matrix", lines, baseline: 0 }) - 1;
    return `${MARKER_START}${index}${MARKER_END}`;
  }

  private renderCases(body: string): string {
    const rows = this.splitRows(body)
      .map((row) => row.split("&").map((cell) => this.renderNested(cell, false).trim()))
      .filter((row) => row.some(Boolean));
    if (rows.length === 0) return "";
    const valueWidth = Math.max(0, ...rows.map((r) => visibleWidth((r[0] ?? "").replace(/,\s*$/, ""))));
    const contents = rows.map((row) => {
      const value = (row[0] ?? "").replace(/,\s*$/, "");
      const condition = row[1] ?? "";
      if (!condition) return value;
      const prefix = /^(?:if|when|for|otherwise)\b/i.test(condition) ? " " : " nếu ";
      return `${value}${PROTECTED_SPACE.repeat(Math.max(0, valueWidth - visibleWidth(value)))}${prefix}${condition}`;
    });
    if (contents.length <= 1) return `⎧ ${contents[0]}`;
    const middle = Math.floor(contents.length / 2);
    const visual: (string | undefined)[] = [...contents];
    if (contents.length % 2 === 0) visual.splice(middle, 0, undefined);
    const lines = visual.map((content, i) => {
      const delimiter = i === 0 ? "⎧" : i === visual.length - 1 ? "⎩" : "⎨";
      return content === undefined ? delimiter : `${delimiter} ${content}`;
    });
    const index = this.nodes.push({ type: "matrix", lines, baseline: middle }) - 1;
    return `${MARKER_START}${index}${MARKER_END}`;
  }

  private renderNested(source: string, stackFractions = true): string {
    const rendered = new LatexParser(source, this.nodes, this.display && stackFractions).render();
    if (rendered === undefined) {
      this.supported = false;
      return source;
    }
    return rendered;
  }
}

