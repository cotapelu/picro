// SPDX-License-Identifier: Apache-2.0
/**
 * Branch coverage tests for cli-args parsing.
 */

import { describe, it, expect, vi } from 'vitest';

const { loggerMock } = vi.hoisted(() => ({
  loggerMock: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock('../observability/logger.js', () => ({
  getLogger: () => loggerMock,
}));

import { parseArgs, isValidThinkingLevel, printHelp } from './cli-args.js';

describe('cli-args - parseArgs branch coverage', () => {
  it('handles unknown short flag with error diagnostic', () => {
    const args = parseArgs(['-z']);
    expect(args.diagnostics).toHaveLength(1);
    expect(args.diagnostics[0].type).toBe('error');
    expect(args.diagnostics[0].message).toContain('-z');
  });

  it('parses --list-models with value', () => {
    const args = parseArgs(['--list-models', 'searchterm']);
    expect(args.listModels).toBe('searchterm');
  });

  it('parses --list-models without value', () => {
    const args = parseArgs(['--list-models']);
    expect(args.listModels).toBe(true);
  });

  it('parses --tools comma-separated list', () => {
    const args = parseArgs(['--tools', 'read,write,bash']);
    expect(args.tools).toEqual(['read', 'write', 'bash']);
  });

  it('parses --models comma-separated list', () => {
    const args = parseArgs(['--models', 'm1,m2,m3']);
    expect(args.models).toEqual(['m1', 'm2', 'm3']);
  });

  it('parses --no-prompt-templates flag', () => {
    const args = parseArgs(['--no-prompt-templates']);
    expect(args.noPromptTemplates).toBe(true);
  });

  it('parses --no-themes flag', () => {
    const args = parseArgs(['--no-themes']);
    expect(args.noThemes).toBe(true);
  });

  it('parses --no-skills flag', () => {
    const args = parseArgs(['--no-skills']);
    expect(args.noSkills).toBe(true);
  });

  it('parses --no-extensions flag', () => {
    const args = parseArgs(['--no-extensions']);
    expect(args.noExtensions).toBe(true);
  });

  it('parses --extension and adds to array', () => {
    const args = parseArgs(['--extension', 'ext1', '--extension', 'ext2']);
    expect(args.extensions).toEqual(['ext1', 'ext2']);
  });

  it('parses --skill and adds to array', () => {
    const args = parseArgs(['--skill', 'skill1']);
    expect(args.skills).toEqual(['skill1']);
  });

  it('parses --prompt-template and adds to array', () => {
    const args = parseArgs(['--prompt-template', 'tpl1', '--prompt-template', 'tpl2']);
    expect(args.promptTemplates).toEqual(['tpl1', 'tpl2']);
  });

  it('parses --theme and adds to array', () => {
    const args = parseArgs(['--theme', 'theme1']);
    expect(args.themes).toEqual(['theme1']);
  });

  it('parses --export with value', () => {
    const args = parseArgs(['--export', 'out.html']);
    expect(args.export).toBe('out.html');
  });

  it('ignores --export when missing value', () => {
    const args = parseArgs(['--export']);
    expect(args.export).toBeUndefined();
  });

  it('handles invalid thinking level with warning diagnostic', () => {
    const args = parseArgs(['--thinking', 'ultra']);
    expect(args.thinking).toBeUndefined();
    expect(args.diagnostics.some(d => d.type === 'warning' && d.message.includes('Invalid thinking level'))).toBe(true);
  });

  it('ignores invalid mode without diagnostic', () => {
    const args = parseArgs(['--mode', 'invalid']);
    expect(args.mode).toBeUndefined();
  });

  it('handles unknown flag with equals sign', () => {
    const args = parseArgs(['--myflag=somevalue']);
    expect(args.unknownFlags.get('--myflag')).toBe('somevalue');
  });

  it('handles unknown flag without value', () => {
    const args = parseArgs(['--standalone']);
    expect(args.unknownFlags.get('--standalone')).toBe(true);
  });

  it('handles unknown flag with separate value', () => {
    const args = parseArgs(['--unknown', 'value']);
    expect(args.unknownFlags.get('--unknown')).toBe('value');
  });

  it('treats arguments with dot as fileArgs', () => {
    const args = parseArgs(['file.txt', 'dir/file2.md']);
    expect(args.fileArgs).toEqual(['file.txt', 'dir/file2.md']);
  });

  it('treats arguments without dot as messages', () => {
    const args = parseArgs(['hello', 'world']);
    expect(args.messages).toEqual(['hello', 'world']);
  });

  it('handles mixed messages and fileArgs', () => {
    const args = parseArgs(['msg1', 'file.txt', 'msg2']);
    expect(args.messages).toEqual(['msg1', 'msg2']);
    expect(args.fileArgs).toEqual(['file.txt']);
  });

  it('handles --no-session flag', () => {
    const args = parseArgs(['--no-session']);
    expect(args.noSession).toBe(true);
  });

  it('handles --offline flag', () => {
    const args = parseArgs(['--offline']);
    expect(args.offline).toBe(true);
  });

  it('handles --continue flag', () => {
    const args = parseArgs(['-c']);
    expect(args['continue']).toBe(true);
  });

  it('handles --resume flag', () => {
    const args = parseArgs(['-r']);
    expect(args.resume).toBe(true);
  });

  it('handles --version flag', () => {
    const args = parseArgs(['--version']);
    expect(args.version).toBe(true);
  });

  it('handles --help flag', () => {
    const args = parseArgs(['-h']);
    expect(args.help).toBe(true);
  });

  it('handles --no-session and other flags together', () => {
    const args = parseArgs(['--no-session', '--mode', 'json', 'message']);
    expect(args.noSession).toBe(true);
    // --mode IS a supported flag (main.ts branches on tty/http/rpc), so an
    // invalid value is rejected with a warning instead of falling through to
    // unknownFlags: the flag stays consumed and mode remains undefined.
    expect(args.mode).toBeUndefined();
    expect(args.unknownFlags.has('--mode')).toBe(false);
    expect(args.diagnostics.some(d => d.type === 'warning' && d.message.includes('Invalid mode'))).toBe(true);
    expect(args.messages).toEqual(['message']);
  });

  it('accepts a valid --mode value', () => {
    const args = parseArgs(['--mode', 'http']);
    expect(args.mode).toBe('http');
    expect(args.diagnostics).toEqual([]);
  });

  it('accepts every valid --mode value', () => {
    for (const mode of ['tty', 'http', 'rpc', 'web']) {
      const args = parseArgs(['--mode', mode]);
      expect(args.mode).toBe(mode);
      expect(args.diagnostics).toEqual([]);
    }
  });

  it('warns when --mode has no value', () => {
    const args = parseArgs(['--mode']);
    expect(args.mode).toBeUndefined();
    // --mode is a consumed flag; with no value it lands in unknownFlags as true
    expect(args.unknownFlags.get('--mode')).toBe(true);
    expect(args.diagnostics.some(d => d.message.includes('Invalid mode'))).toBe(false);
  });

  it('parses the --web alias as mode web', () => {
    const args = parseArgs(['--web', '--mode', 'rpc']);
    expect(args.mode).toBe('rpc');
  });

  it('parses --thinking for every valid level', () => {
    for (const level of ['off', 'minimal', 'low', 'medium', 'high', 'xhigh']) {
      const args = parseArgs(['--thinking', level]);
      expect(args.thinking).toBe(level);
      expect(args.diagnostics).toEqual([]);
    }
  });

  it('drops --thinking when it has no value', () => {
    const args = parseArgs(['--thinking']);
    expect(args.thinking).toBeUndefined();
    expect(args.unknownFlags.get('--thinking')).toBe(true);
    expect(args.diagnostics).toEqual([]);
  });

  it('warns when --port is not a number and falls back to 3000', () => {
    const args = parseArgs(['--port', 'abc']);
    expect(args.port).toBe(3000);
    expect(args.diagnostics.some(d => d.type === 'warning' && d.message.includes('Invalid port: abc'))).toBe(true);
  });

  it('rejects out-of-range ports and falls back to 3000', () => {
    // 0 = cổng tự do (hợp lệ — listen(0) chọn cổng trống) nên KHÔNG còn ở đây.
    for (const port of ['-1', '65536', '99999']) {
      const args = parseArgs(['--port', port]);
      expect(args.port).toBe(3000);
      expect(args.diagnostics.some(d => d.type === 'warning' && d.message.includes(`Invalid port: ${port}`))).toBe(true);
    }
  });

  it('accepts --port 0 as "cổng tự do" (không warn, không thay 3000)', () => {
    const args = parseArgs(['--port', '0']);
    expect(args.port).toBe(0);
    expect(args.diagnostics).toEqual([]);
  });

  it('accepts boundary ports 1 and 65535', () => {
    expect(parseArgs(['--port', '1']).port).toBe(1);
    expect(parseArgs(['--port', '65535']).port).toBe(65535);
    expect(parseArgs(['--port', '65535']).diagnostics).toEqual([]);
  });

  it('accepts a numeric port with trailing junk (parseInt semantics)', () => {
    const args = parseArgs(['--port', '8080abc']);
    expect(args.port).toBe(8080);
    expect(args.diagnostics).toEqual([]);
  });

  it('drops --port when it has no value', () => {
    const args = parseArgs(['--port']);
    expect(args.port).toBeUndefined();
    expect(args.unknownFlags.get('--port')).toBe(true);
  });

  it('drops value flags that are the last token (no argument)', () => {
    for (const flag of ['--provider', '--model', '--api-key', '--system-prompt', '--session', '--fork', '--session-dir', '--host', '--append-system-prompt', '--models', '--tools', '--skills', '--skill', '--prompt-template', '--theme', '--export', '--thinking', '--port', '--mode']) {
      const args = parseArgs([flag]);
      expect(args.unknownFlags.get(flag)).toBe(true);
      expect(args.diagnostics).toEqual([]);
    }
    expect(parseArgs(['--provider']).provider).toBeUndefined();
    expect(parseArgs(['--model']).model).toBeUndefined();
    expect(parseArgs(['--api-key']).apiKey).toBeUndefined();
    expect(parseArgs(['--system-prompt']).systemPrompt).toBeUndefined();
    expect(parseArgs(['--session']).session).toBeUndefined();
    expect(parseArgs(['--fork']).fork).toBeUndefined();
    expect(parseArgs(['--session-dir']).sessionDir).toBeUndefined();
    expect(parseArgs(['--host']).host).toBeUndefined();
    expect(parseArgs(['--models']).models).toBeUndefined();
    expect(parseArgs(['--tools']).tools).toBeUndefined();
    expect(parseArgs(['--skills']).skills).toBeUndefined();
    expect(parseArgs(['--prompt-template']).promptTemplates).toBeUndefined();
    expect(parseArgs(['--theme']).themes).toBeUndefined();
  });

  it('consumes the next token as a value even when it looks like a flag (documents current behaviour)', () => {
    // Only --list-models and the generic unknown-flag branch guard against a
    // dash-prefixed next token; the typed value flags do not.
    const args = parseArgs(['--models', '--tools']);
    expect(args.models).toEqual(['--tools']);
    expect(args.tools).toBeUndefined();
  });

  it('drops --append-system-prompt when it has no value', () => {
    const args = parseArgs(['--append-system-prompt']);
    expect(args.appendSystemPrompt).toBeUndefined();
    expect(args.unknownFlags.get('--append-system-prompt')).toBe(true);
  });

  it('drops --models and --tools when each is the last token', () => {
    expect(parseArgs(['--models']).models).toBeUndefined();
    expect(parseArgs(['--tools']).tools).toBeUndefined();
    expect(parseArgs(['--models']).unknownFlags.get('--models')).toBe(true);
    expect(parseArgs(['--tools']).unknownFlags.get('--tools')).toBe(true);
  });

  it('reports an error for --extension without a value', () => {
    const args = parseArgs(['--extension']);
    expect(args.extensions).toBeUndefined();
    expect(args.diagnostics).toHaveLength(1);
    expect(args.diagnostics[0]).toEqual({ type: 'error', message: '--extension requires a value' });
  });

  it('reports an error for -e without a value', () => {
    const args = parseArgs(['-e']);
    expect(args.extensions).toBeUndefined();
    expect(args.diagnostics.some(d => d.type === 'error' && d.message === '--extension requires a value')).toBe(true);
  });

  it('reports an unknown option error for -t without a value', () => {
    const args = parseArgs(['-t']);
    expect(args.tools).toBeUndefined();
    expect(args.diagnostics).toHaveLength(1);
    expect(args.diagnostics[0]).toEqual({ type: 'error', message: 'Unknown option: -t' });
  });

  it('drops --skills, --skill, --prompt-template and --theme when each is the last token', () => {
    expect(parseArgs(['--skills']).skills).toBeUndefined();
    expect(parseArgs(['--skill']).skills).toBeUndefined();
    expect(parseArgs(['--prompt-template']).promptTemplates).toBeUndefined();
    expect(parseArgs(['--theme']).themes).toBeUndefined();
    for (const flag of ['--skills', '--skill', '--prompt-template', '--theme']) {
      expect(parseArgs([flag]).unknownFlags.get(flag)).toBe(true);
    }
  });

  it('parses the short aliases of the boolean flags', () => {
    const args = parseArgs(['-nt', '-nbt', '-ne', '-ns', '-np', '-nc']);
    expect(args.noTools).toBe(true);
    expect(args.noBuiltinTools).toBe(true);
    expect(args.noExtensions).toBe(true);
    expect(args.noSkills).toBe(true);
    expect(args.noPromptTemplates).toBe(true);
    expect(args.noContextFiles).toBe(true);
    expect(args.diagnostics).toEqual([]);
  });

  it('parses -e with a value like its long form', () => {
    const args = parseArgs(['-e', 'ext1', '-e', 'ext2']);
    expect(args.extensions).toEqual(['ext1', 'ext2']);
  });

  it('filters empty entries out of a comma separated --models value', () => {
    const args = parseArgs(['--models', ' a , , b ,']);
    expect(args.models).toEqual(['a', 'b']);
  });

  it('keeps duplicates in --models', () => {
    const args = parseArgs(['--models', 'a,a']);
    expect(args.models).toEqual(['a', 'a']);
  });

  it('returns an empty array when --models has only separators', () => {
    const args = parseArgs(['--models', ',']);
    expect(args.models).toEqual([]);
  });

  it('returns an empty array when --tools has only separators', () => {
    const args = parseArgs(['--tools', ' , ']);
    expect(args.tools).toEqual([]);
  });

  it('accumulates repeated --tools flags by overwriting', () => {
    const args = parseArgs(['--tools', 'read', '--tools', 'write,bash']);
    expect(args.tools).toEqual(['write', 'bash']);
  });

  it('treats the token after --list-models as a search when it is not a flag', () => {
    const args = parseArgs(['--list-models', 'gpt']);
    expect(args.listModels).toBe('gpt');
  });

  it('treats a leading dash as "no search" for --list-models', () => {
    const args = parseArgs(['--list-models', '--verbose']);
    expect(args.listModels).toBe(true);
    expect(args.verbose).toBe(true);
  });

  it('treats a leading @ as "no search" for --list-models', () => {
    const args = parseArgs(['--list-models', '@file.txt']);
    expect(args.listModels).toBe(true);
    expect(args.fileArgs).toEqual(['file.txt']);
  });

  it('records an empty value for an unknown flag with a trailing equals', () => {
    const args = parseArgs(['--myflag=']);
    expect(args.unknownFlags.get('--myflag')).toBe('');
  });

  it('keeps the full flag name as key for an unknown flag with equals', () => {
    const args = parseArgs(['--a-b=c=d']);
    expect(args.unknownFlags.get('--a-b')).toBe('c=d');
  });

  it('records true when an unknown flag is followed by another flag', () => {
    const args = parseArgs(['--first', '--second']);
    expect(args.unknownFlags.get('--first')).toBe(true);
    expect(args.unknownFlags.get('--second')).toBe(true);
  });

  it('records true when an unknown flag is followed by a file argument', () => {
    const args = parseArgs(['--first', '@file.txt']);
    expect(args.unknownFlags.get('--first')).toBe(true);
    expect(args.fileArgs).toEqual(['file.txt']);
  });

  it('records a value when an unknown long flag is followed by a plain token', () => {
    const args = parseArgs(['--first', 'value', 'msg']);
    expect(args.unknownFlags.get('--first')).toBe('value');
    expect(args.messages).toEqual(['msg']);
  });

  it('records a bare "--" as an unknown flag', () => {
    const args = parseArgs(['--']);
    expect(args.unknownFlags.get('--')).toBe(true);
  });

  it('accepts @file arguments and strips the @', () => {
    const args = parseArgs(['@a.txt', '@dir/b.md', '@']);
    expect(args.fileArgs).toEqual(['a.txt', 'dir/b.md', '']);
  });

  it('treats a negated number as an unknown option error', () => {
    const args = parseArgs(['-5']);
    expect(args.messages).toEqual([]);
    expect(args.diagnostics.some(d => d.type === 'error' && d.message === 'Unknown option: -5')).toBe(true);
  });

  it('treats an empty string as a message', () => {
    const args = parseArgs(['']);
    expect(args.messages).toEqual(['']);
    expect(args.fileArgs).toEqual([]);
  });

  it('treats dot-only tokens as file arguments (they contain a dot)', () => {
    const args = parseArgs(['/abs/path', '~/home', '.', '..']);
    expect(args.messages).toEqual(['/abs/path', '~/home']);
    expect(args.fileArgs).toEqual(['.', '..']);
  });

  it('returns an empty result for no arguments', () => {
    const args = parseArgs([]);
    expect(args.messages).toEqual([]);
    expect(args.fileArgs).toEqual([]);
    expect(args.unknownFlags.size).toBe(0);
    expect(args.diagnostics).toEqual([]);
  });

  it('accumulates diagnostics from several invalid inputs', () => {
    const args = parseArgs(['--thinking', 'ultra', '--port', '99999', '--mode', 'nope', '-z']);
    expect(args.diagnostics.map(d => d.type)).toEqual(['warning', 'warning', 'warning', 'error']);
  });
});

describe('cli-args - isValidThinkingLevel', () => {
  it('accepts every documented level', () => {
    for (const level of ['off', 'minimal', 'low', 'medium', 'high', 'xhigh']) {
      expect(isValidThinkingLevel(level)).toBe(true);
    }
  });

  it('rejects unknown levels', () => {
    for (const level of ['', 'ultra', 'HIGH', 'high ', 'medium2']) {
      expect(isValidThinkingLevel(level)).toBe(false);
    }
  });
});

describe('cli-args - printHelp', () => {
  it('prints the usage text to stdout', () => {
    printHelp();
    expect(loggerMock.info).toHaveBeenCalledTimes(1);
    const output = String(loggerMock.info.mock.calls[0][0]);
    expect(output).toContain('pi - AI coding assistant');
    expect(output).toContain('--list-models');
    expect(output).toContain('--mode <mode>');
  });
});
