// SPDX-License-Identifier: Apache-2.0

/**
 * CLI Args - Full argument parsing
 * 
 * Học từ legacy mà KHÔNG copy code:
 * - Full argument parsing
 * - @fileArgs support
 * - Extension flags support
 */

import { getLogger } from '../observability/logger.js';
const logger = getLogger('picro');

export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh";

const MAX_PORT_NUMBER = 65535;

export interface Args {
  provider?: string;
  model?: string;
  mode?: string; // "tty" | "http" | "rpc" | "web" | "print"
  port?: number;
  host?: string;
  apiKey?: string;
  systemPrompt?: string;
  appendSystemPrompt?: string[];
  thinking?: ThinkingLevel;
  continue?: boolean;
  resume?: boolean;
  help?: boolean;
  version?: boolean;
  noSession?: boolean;
  /** Explicit opt-in for binding the HTTP API to a non-loopback host. */
  allowRemote?: boolean;
  session?: string;
  fork?: string;
  sessionDir?: string;
  models?: string[];
  tools?: string[];
  noTools?: boolean;
  noBuiltinTools?: boolean;
  extensions?: string[];
  noExtensions?: boolean;
  export?: string;
  noSkills?: boolean;
  skills?: string[];
  promptTemplates?: string[];
  noPromptTemplates?: boolean;
  themes?: string[];
  noThemes?: boolean;
  noContextFiles?: boolean;
  listModels?: string | true;
  offline?: boolean;
  verbose?: boolean;
  messages: string[];
  fileArgs: string[];
  unknownFlags: Map<string, boolean | string>;
  diagnostics: Array<{ type: "warning" | "error"; message: string }>;
}

const VALID_THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh"] as const;

export function isValidThinkingLevel(level: string): level is ThinkingLevel {
  return VALID_THINKING_LEVELS.includes(level as ThinkingLevel);
}

function handleBooleanFlag(arg: string, result: Args): boolean {
  const boolFlags: Record<string, string> = {
    "--help": "help", "-h": "help",
    "--version": "version", "-v": "version",
    "--continue": "continue", "-c": "continue",
    "--resume": "resume", "-r": "resume",
    "--no-session": "noSession",
    "--allow-remote": "allowRemote",
    "--no-tools": "noTools", "-nt": "noTools",
    "--no-builtin-tools": "noBuiltinTools", "-nbt": "noBuiltinTools",
    "--web": "mode",
    "--print": "mode",
    "--no-skills": "noSkills", "-ns": "noSkills",
    "--no-prompt-templates": "noPromptTemplates", "-np": "noPromptTemplates",
    "--no-themes": "noThemes",
    "--no-extensions": "noExtensions", "-ne": "noExtensions",
    "--no-context-files": "noContextFiles", "-nc": "noContextFiles",
    "--verbose": "verbose",
    "--offline": "offline",
  };
  const key = boolFlags[arg];
  if (!key) return false;
  if (key === "mode") {
    result.mode = arg === "--print" ? "print" : "web";
  } else {
    (result as unknown as Record<string, unknown>)[key] = true;
  }
  return true;
}

function handleValueFlag(arg: string, args: string[], i: number, result: Args): { i: number; handled: boolean } | null {
  const valFlags: Record<string, string> = {
    "--provider": "provider",
    "--model": "model",
    "--api-key": "apiKey",
    "--system-prompt": "systemPrompt",
    "--session": "session",
    "--fork": "fork",
    "--session-dir": "sessionDir",
    "--host": "host",
    "--export": "export",
  };
  const key = valFlags[arg];
  if (key && i + 1 < args.length) {
    (result as unknown as Record<string, unknown>)[key] = args[++i];
    return { i, handled: true };
  }
  return null;
}

function handleListFlag(arg: string, args: string[], i: number, result: Args): { i: number; handled: boolean } | null {
  const listFlags: Record<string, string> = {
    "--append-system-prompt": "appendSystemPrompt",
    "--skills": "skills",
    "--skill": "skills",
    "--prompt-template": "promptTemplates",
    "--theme": "themes",
  };
  const key = listFlags[arg];
  if (key && i + 1 < args.length) {
    const next = args[++i];
    if (next === undefined) return null;
    const arr = (result as unknown as Record<string, unknown>)[key] as string[] ?? [];
    arr.push(next);
    (result as unknown as Record<string, unknown>)[key] = arr;
    return { i, handled: true };
  }
  return null;
}

function handleModelsFlag(args: string[], i: number, result: Args): { i: number; handled: boolean } | null {
  if (argIs("--models", args, i) && i + 1 < args.length) {
    const modelsValue = args[++i];
    if (modelsValue === undefined) return null;
    const modelsArray = modelsValue.split(",").map((s) => s.trim()).filter((s) => s.length > 0);
    result.models = result.models ?? [];
    result.models.push(...modelsArray);
    return { i, handled: true };
  }
  return null;
}

function argIs(expected: string, args: string[], i: number): boolean {
  return args[i] === expected;
}

function handleToolsFlag(args: string[], i: number, result: Args): { i: number; handled: boolean } | null {
  if ((argIs("--tools", args, i) || argIs("-t", args, i)) && i + 1 < args.length) {
    const toolsValue = args[++i];
    if (toolsValue === undefined) return null;
    result.tools = toolsValue
      .split(",")
      .map((s) => s.trim())
      .filter((name) => name.length > 0);
    return { i, handled: true };
  }
  return null;
}

function handleThinkingFlag(args: string[], i: number, result: Args): { i: number; handled: boolean } | null {
  if (argIs("--thinking", args, i) && i + 1 < args.length) {
    const level = args[++i];
    if (level === undefined) return null;
    if (isValidThinkingLevel(level)) {
      result.thinking = level;
    } else {
      result.diagnostics.push({ type: "warning", message: `Invalid thinking level: ${level}. Valid levels: ${VALID_THINKING_LEVELS.join(', ')}` });
    }
    return { i, handled: true };
  }
  return null;
}

function handlePortFlag(args: string[], i: number, result: Args): { i: number; handled: boolean } | null {
  if (argIs("--port", args, i) && i + 1 < args.length) {
    const rawPort = args[++i];
    if (rawPort === undefined) return null;
    const port = Number.parseInt(rawPort, 10);
    if (Number.isInteger(port) && port >= 0 && port <= MAX_PORT_NUMBER) {
      result.port = port;
    } else {
      result.diagnostics.push({ type: "warning", message: `Invalid port: ${args[i]}. Using 3000.` });
      result.port = 3000;
    }
    return { i, handled: true };
  }
  return null;
}

function handleModeFlag(args: string[], i: number, result: Args): { i: number; handled: boolean } | null {
  if (argIs("--mode", args, i) && i + 1 < args.length) {
    const mode = args[++i];
    if (mode === "tty" || mode === "http" || mode === "rpc" || mode === "web" || mode === "print") {
      result.mode = mode;
    } else {
      result.diagnostics.push({ type: "warning", message: `Invalid mode: ${mode}. Valid values: tty, http, rpc, web` });
    }
    return { i, handled: true };
  }
  return null;
}

function handleExtensionFlag(args: string[], i: number, result: Args): { i: number; handled: boolean } | null {
  if ((argIs("--extension", args, i) || argIs("-e", args, i)) && i + 1 < args.length) {
    const extValue = args[++i];
    if (extValue === undefined) return null;
    result.extensions = result.extensions ?? [];
    result.extensions.push(extValue);
    return { i, handled: true };
  }
  if (argIs("--extension", args, i) || argIs("-e", args, i)) {
    result.diagnostics.push({ type: "error", message: "--extension requires a value" });
    return { i, handled: true };
  }
  return null;
}

function handleListModelsFlag(args: string[], i: number, result: Args): { i: number; handled: boolean } | null {
  if (argIs("--list-models", args, i)) {
    const nextArg = args[i + 1];
    if (i + 1 < args.length && nextArg !== undefined && !nextArg.startsWith("-") && !nextArg.startsWith("@")) {
      result.listModels = args[++i];
    } else {
      result.listModels = true;
    }
    return { i, handled: true };
  }
  return null;
}

function handleSpecialFlag(args: string[], i: number, result: Args): { i: number; handled: boolean } | null {
  const r = handleModelsFlag(args, i, result);
  if (r) return r;
  const r2 = handleToolsFlag(args, i, result);
  if (r2) return r2;
  const r3 = handleThinkingFlag(args, i, result);
  if (r3) return r3;
  const r4 = handlePortFlag(args, i, result);
  if (r4) return r4;
  const r5 = handleModeFlag(args, i, result);
  if (r5) return r5;
  const r6 = handleExtensionFlag(args, i, result);
  if (r6) return r6;
  const r7 = handleListModelsFlag(args, i, result);
  if (r7) return r7;
  return null;
}

function processSingleArg(
  args: string[],
  i: number,
  result: Args,
): { i: number; handled: boolean } {
  const arg = args[i];
  if (arg === undefined) return { i, handled: false };

  if (handleBooleanFlag(arg, result)) return { i, handled: true };
  const r1 = handleValueFlag(arg, args, i, result);
  if (r1 !== null) return r1;
  const r2 = handleListFlag(arg, args, i, result);
  if (r2 !== null) return r2;
  const r3 = handleSpecialFlag(args, i, result);
  if (r3 !== null) return r3;

  if (arg.startsWith("@")) {
    result.fileArgs.push(arg.slice(1));
    return { i, handled: true };
  }
  if (arg.startsWith("--")) {
    const newI = handleLongFlag(arg, args, i, result);
    return { i: newI, handled: true };
  }
  if (arg.startsWith("-") && !arg.startsWith("--")) {
    result.diagnostics.push({ type: "error", message: `Unknown option: ${arg}` });
    return { i, handled: true };
  }
  if (arg.includes('.')) {
    result.fileArgs.push(arg);
  } else {
    result.messages.push(arg);
  }
  return { i, handled: true };
}

function handleLongFlag(arg: string, args: string[], i: number, result: Args): number {
  const eqIndex = arg.indexOf("=");
  if (eqIndex !== -1) {
    result.unknownFlags.set(arg.slice(0, eqIndex), arg.slice(eqIndex + 1));
    return i;
  }
  const flagName = arg;
  const next = args[i + 1];
  if (next !== undefined && !next.startsWith("-") && !next.startsWith("@")) {
    result.unknownFlags.set(flagName, next);
    return i + 1;
  }
  result.unknownFlags.set(flagName, true);
  return i;
}

export function parseArgs(args: string[]): Args {
  const result: Args = {
    messages: [],
    fileArgs: [],
    unknownFlags: new Map(),
    diagnostics: [],
  };

  for (let i = 0; i < args.length; i++) {
    const { i: newI } = processSingleArg(args, i, result);

    i = newI;
  }

  return result;
}

const HELP_LINES = [
    'pi - AI coding assistant with read, bash, edit, write tools',
    '',
    'Usage:',
    '  pi [options] [@files...] [messages...]',
    '',
    'Commands:',
    '  pi install <source> [-l]     Install extension source and add to settings',
    '  pi remove <source> [-l]        Remove extension source from settings',
    '',
    'Options:',
    '  --provider <name>              Provider name (default: google)',
    '  --model <pattern>              Model pattern or ID (supports "provider/id" and ":<thinking>")',
    '  --api-key <key>               API key (defaults to env vars)',
    '  --system-prompt <text>         System prompt (default: coding assistant prompt)',
    '  --append-system-prompt <text>  Append text or file contents to system prompt',
    '',
    '  --continue, -c                Continue previous session',
    '  --resume, -r                   Select a session to resume',
    '  --session <path|id>             Use specific session file or partial UUID',
    '  --fork <path|id>              Fork specific session into a new session',
    '  --session-dir <dir>            Directory for session storage',
    '  --no-session                   Don\'t save session (ephemeral)',
    '  --models <patterns>            Comma-separated model patterns for cycling',
    '  --no-tools, -nt                Disable all tools',
    '  --no-builtin-tools, -nbt       Disable built-in tools',
    '  --tools, -t <tools>            Comma-separated allowlist of tool names',
    '  --thinking <level>             Set thinking level: off, minimal, low, medium, high, xhigh',
    '  --extension, -e <path>          Load an extension file',
    '  --no-extensions, -ne           Disable extension discovery',
    '  --skill <path>                 Load a skill file or directory',
    '  --no-skills, -ns               Disable skills discovery',
    '  --prompt-template <path>         Load a prompt template',
    '  --no-prompt-templates, -np       Disable prompt template discovery',
    '  --theme <path>                 Load a theme file',
    '  --no-themes                    Disable theme discovery',
    '  --no-context-files, -nc        Disable AGENTS.md and CLAUDE.md discovery',
    '  --export <file>                Export session file to HTML',
    '  --list-models [search]         List available models (with optional search)',
    '  --verbose                      Force verbose startup',
    '  --offline                      Disable startup network operations',
    '  --port <port>                  HTTP server port (default: 3000)',
    '  --host <host>                  HTTP server host (default: 127.0.0.1)',
    '  --allow-remote                 Allow binding HTTP server to non-loopback hosts',
    '  --mode <mode>                  Server mode: tty (default), http, rpc, web, print',
    '  --print                      Chạy chế độ in: cycle model đầu tiên rồi thoát.',
    '  --help, -h                     Show this help',
    '  --version, -v                  Show version number',
    '',
    'Environment Variables:',
    '  ANTHROPIC_API_KEY               - Anthropic Claude API key',
    '  OPENAI_API_KEY                - OpenAI GPT API key',
    '  GEMINI_API_KEY                - Google Gemini API key',
    '  GROQ_API_KEY                  - Groq API key',
    '  PI_AGENT_DIR                  - Session storage directory',
    '  PI_OFFLINE                    - Disable network operations',
    '',
    'Built-in Tool Names:',
    '  read   - Read file contents',
    '  bash   - Execute bash commands',
    '  edit   - Edit files with find/replace',
    '  write  - Write files (creates/overwrites)',
    '  grep   - Search file contents',
    '  find   - Find files by glob pattern',
    '  ls     - List directory contents',
  ];

export function printHelp(): void {
  logger.info(HELP_LINES.join('\n'));
}
