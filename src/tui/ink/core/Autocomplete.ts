// Autocomplete - gợi ý lệnh slash, đường dẫn file, ký tự @/#
// Bắt chước nguyên tắc pi-tui autocomplete.ts (phần dùng cho chat):
//   - CombinedAutocompleteProvider gộp lệnh slash + file path + @file
//   - Trích token trước con trỏ, lọc mờ theo tên lệnh
//   - applyCompletion ghép lại dòng và đặt con trỏ
// Port sang TSX riêng, khong copy code truc iep.

import { fuzzyFilter } from "./Fuzzy.js";
import { autocompleteSeparatorRegex } from "./TextPredicates.js";
import type { AutocompleteItem, AutocompleteProvider, AutocompleteSuggestions, SlashCommand } from "./EditorComponent.js";

type Awaitable<T> = T | Promise<T>;

const PATH_DELIMITERS = new Set([" ", "\t", '"', "'", "="]);

export type { AutocompleteItem, AutocompleteProvider, AutocompleteSuggestions, SlashCommand };

/**
 * Nguồn gợi ý đường dẫn — UI không tự đọc fs. Ink truyền impl backend
 * (`modes/interactive/utils/path-suggest.ts`); Web truyền qua HTTP bridge.
 * Không truyền = không có gợi ý đường dẫn.
 */
export type PathSuggestionSource = (
  baseDir: string,
  prefix: string,
) => Promise<Array<{ value: string; label: string }>> | Array<{ value: string; label: string }>;

/** Ghép nhãn + mô tả để lọc. */
function itemText(item: AutocompleteItem): string {
  return `${item.label} ${item.description ?? ""}`;
}

/** Tìm token kiểu đường dẫn ngay trước con trỏ. */
function extractPathPrefix(text: string): string | null {
  let lastDelimiter = -1;
  let index = 0;
  for (const ch of text) {
    index += ch.length;
    if (PATH_DELIMITERS.has(ch) || autocompleteSeparatorRegex.test(ch)) lastDelimiter = index - 1;
  }
  return stripWrappers(lastDelimiter === -1 ? text : text.slice(lastDelimiter + 1));
}

function stripWrappers(token: string): string {
  const openers = new Set(["(", "[", "{", "<", "`"]);
  let result = token;
  while (result.length > 0) {
    const open = result[0];
    if (open === undefined || !openers.has(open)) break;
    if (result.includes(")") || result.includes("]") || result.includes("}") || result.includes(">") || result.includes("`", 1)) break;
    result = result.slice(1);
  }
  return result;
}

function buildBuiltInItems(commands: SlashCommand[]): AutocompleteItem[] {
  return commands.map((cmd) => ({
    value: cmd.name,
    label: cmd.name,
    description: cmd.description ?? (cmd.argumentHint ?? undefined),
  }));
}

function buildTemplateItems(promptTemplates: Array<{ name: string; description?: string; argumentHint?: string }>): AutocompleteItem[] {
  return promptTemplates.map((tmpl) => ({
    value: tmpl.name,
    label: tmpl.name,
    description: tmpl.description ?? tmpl.argumentHint,
  }));
}

function buildExtensionItems(extensionCommands: Array<{ name: string; description?: string; argumentHint?: string }>): AutocompleteItem[] {
  return extensionCommands.map((cmd) => ({
    value: cmd.name,
    label: cmd.name,
    description: cmd.description ?? cmd.argumentHint,
  }));
}

async function getSlashCommandSuggestions(
  trimmed: string,
  commands: SlashCommand[],
  promptTemplates: Array<{ name: string; description?: string; argumentHint?: string }>,
  extensionCommands: Array<{ name: string; description?: string; argumentHint?: string; getArgumentCompletions?: (prefix: string) => Awaitable<AutocompleteItem[] | null> }>,
): Promise<AutocompleteSuggestions | null> {
  const spaceIndex = trimmed.indexOf(" ");
  if (spaceIndex === -1) {
    const prefix = trimmed.slice(1);
    const builtInItems = buildBuiltInItems(commands);
    const templateItems = buildTemplateItems(promptTemplates);
    const extensionItems = buildExtensionItems(extensionCommands);
    
    const allItems = [...builtInItems, ...templateItems, ...extensionItems];
    const filtered = fuzzyFilter(allItems, prefix, itemText);
    return filtered.length > 0 ? { items: filtered, prefix: trimmed } : null;
  }
  
  // Argument completion for slash commands
  const spaceIdx = trimmed.indexOf(" ");
  const commandName = trimmed.slice(1, spaceIdx);
  const argPrefix = trimmed.slice(spaceIdx + 1);
  
  // Check built-in commands
  const builtInCmd = commands.find(cmd => cmd.name === commandName);
  if (builtInCmd?.getArgumentCompletions) {
    const items = await builtInCmd.getArgumentCompletions(argPrefix);
    if (items) return { items, prefix: argPrefix };
  }
  
  // Check extension commands
  const extCmd = extensionCommands.find(cmd => cmd.name === commandName);
  if (extCmd?.getArgumentCompletions) {
    const items = await extCmd.getArgumentCompletions(argPrefix);
    if (items) return { items, prefix: argPrefix };
  }
  
  return null;
}

function isPathish(pathPrefix: string, beforeCursor: string, force?: boolean): boolean {
  if (force === true) return true;
  if (pathPrefix.includes("/") || pathPrefix.startsWith(".") || pathPrefix.startsWith("~") || pathPrefix.startsWith("@")) {
    return true;
  }
  return pathPrefix === "" && beforeCursor.length > 0;
}

async function getPathSuggestions(
  pathPrefix: string,
  basePath: string,
  pathSource: PathSuggestionSource,
): Promise<AutocompleteSuggestions | null> {
  // Bỏ ký tự trigger '@' (đính kèm file) trước khi hỏi fs: fs không hiểu
  // '@src/' — nếu không, mọi gợi ý đường dẫn sau '@' đều tra về 0 kết quả và
  // menu không bao giờ mở. prefix giữ nguyên (có '@') để applyCompletion
  // thay đúng đoạn người dùng đã gõ.
  const query = pathPrefix.startsWith("@") ? pathPrefix.slice(1) : pathPrefix;
  const items = await pathSource(basePath, query);
  return items.length > 0 ? { items, prefix: pathPrefix } : null;
}

export class CombinedAutocompleteProvider implements AutocompleteProvider {
  private commands: SlashCommand[];
  private promptTemplates: Array<{ name: string; description?: string; argumentHint?: string }>;
  private extensionCommands: Array<{ name: string; description?: string; argumentHint?: string; getArgumentCompletions?: (prefix: string) => Awaitable<AutocompleteItem[] | null> }>;
  private basePath: string;
  private pathSource: PathSuggestionSource;

  constructor(
    commands: SlashCommand[],
    basePath: string,
    promptTemplates: Array<{ name: string; description?: string; argumentHint?: string }> = [],
    extensionCommands: Array<{ name: string; description?: string; argumentHint?: string; getArgumentCompletions?: (prefix: string) => Awaitable<AutocompleteItem[] | null> }> = [],
    pathSource?: PathSuggestionSource,
  ) {
    this.commands = commands;
    this.basePath = basePath;
    this.promptTemplates = promptTemplates;
    this.extensionCommands = extensionCommands;
    this.pathSource = pathSource ?? (async () => []);
  }

  async getSuggestions(
    lines: string[],
    cursorLine: number,
    cursorCol: number,
    options: { signal: AbortSignal; force?: boolean },
  ): Promise<AutocompleteSuggestions | null> {
    if (options.signal.aborted) return null;
    const currentLine = lines[cursorLine] ?? "";
    const beforeCursor = currentLine.slice(0, cursorCol);
    const trimmed = beforeCursor.trimStart();

    // Lệnh slash (built-in + prompt templates + extension commands)
    if (trimmed.startsWith("/")) {
      return await getSlashCommandSuggestions(
        trimmed,
        this.commands,
        this.promptTemplates,
        this.extensionCommands,
      );
    }

    // Đường dẫn
    const pathPrefix = extractPathPrefix(beforeCursor);
    if (pathPrefix === null) return null;
    if (!isPathish(pathPrefix, beforeCursor, options.force)) return null;

    return getPathSuggestions(pathPrefix, this.basePath, this.pathSource);
  }

  applyCompletion(
    lines: string[],
    cursorLine: number,
    cursorCol: number,
    item: AutocompleteItem,
    prefix: string,
  ): { lines: string[]; cursorLine: number; cursorCol: number } {
    const currentLine = lines[cursorLine] ?? "";
    const beforePrefix = currentLine.slice(0, cursorCol - prefix.length);
    const afterCursor = currentLine.slice(cursorCol);
    // A slash command is recognised by its own prefix, not by its position: when
    // the command sits mid-line the old code set isSlash=false and inserted the
    // bare command name, silently dropping the "/" the user had typed
    // ("run /he" + help -> "run help ").
    const prefixIsSlash = prefix.trimStart().startsWith("/");
    const value = prefixIsSlash ? `/${item.value}` : item.value;
    const suffix = prefixIsSlash ? " " : item.label.endsWith("/") ? "" : " ";
    const newLine = `${beforePrefix}${value}${suffix}${afterCursor}`;
    const newLines = [...lines];
    newLines[cursorLine] = newLine;
    return {
      lines: newLines,
      cursorLine,
      cursorCol: beforePrefix.length + value.length + suffix.length,
    };
  }
}