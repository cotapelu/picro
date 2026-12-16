// bash-tool behavioral tests — spawn thật với lệnh ngắn, timeout/abort cấu hình sẵn.
import { describe, it, expect } from 'vitest';
import { createBashHandler, createBashToolDefinition, createBashTool, isBashToolResult } from './bash-tool.js';

const CWD = process.cwd();

describe('createBashHandler', () => {
  it('rejects a missing or non-string command', async () => {
    const handler = createBashHandler(CWD);
    await expect(handler({}, {})).rejects.toThrow('command is required');
    await expect(handler({ command: 42 }, {})).rejects.toThrow('command is required');
  });

  it('runs a command and returns its trimmed stdout', async () => {
    const handler = createBashHandler(CWD);
    const out = await handler({ command: 'echo hello' }, {});
    expect(out).toBe('hello');
  });

  it('reports "(empty output)" when the command prints nothing', async () => {
    const handler = createBashHandler(CWD);
    const out = await handler({ command: 'true' }, {});
    expect(out).toBe('(empty output)');
  });

  it('appends a non-zero exit code', async () => {
    const handler = createBashHandler(CWD);
    const out = await handler({ command: 'exit 3' }, {});
    expect(out).toContain('[Exit code: 3]');
  });

  it('truncates output over maxBytes and marks it truncated', async () => {
    const handler = createBashHandler(CWD, { maxBytes: 32 });
    const out = await handler({ command: 'for i in $(seq 1 200); do echo -n "0123456789"; done' }, {});
    expect(out).toContain('[Output truncated');
    expect(out.length).toBeLessThan(4096 + 64);
  });

  it('appends a timeout marker when the timeout elapses', async () => {
    const handler = createBashHandler(CWD);
    const out = await handler({ command: 'sleep 5', timeout: 1 }, {});
    expect(out).toContain('[Command timed out]');
  });

  it('appends a cancelled marker when the abort signal fires', async () => {
    const handler = createBashHandler(CWD);
    const controller = new AbortController();
    const promise = handler({ command: 'sleep 5' }, { signal: controller.signal });
    setTimeout(() => controller.abort(), 100);
    const out = await promise;
    expect(out).toContain('[Command cancelled]');
  });

  it('returns an "Error:" string (does not throw) when the cwd does not exist', async () => {
    const handler = createBashHandler(CWD, { cwd: '/definitely/not/here-xyz' });
    const out = await handler({ command: 'echo hi' }, {});
    expect(out).toMatch(/^Error: Working directory does not exist/);
  });

  it('uses the provided options.cwd over the constructor cwd', async () => {
    const handler = createBashHandler('/nonexistent-a', { cwd: CWD });
    const out = await handler({ command: 'echo ok-cwd' }, {});
    expect(out).toBe('ok-cwd');
  });
});

describe('createBashToolDefinition / createBashTool / isBashToolResult', () => {
  it('exposes the bash contract', () => {
    const def = createBashToolDefinition(CWD);
    expect(def.name).toBe('bash');
    expect(def.parameters.required).toEqual(['command']);
    expect(typeof def.handler).toBe('function');
  });

  it('createBashTool exposes execute alongside the definition', () => {
    const tool = createBashTool(CWD);
    expect(tool.execute).toBe(tool.handler);
  });

  it('isBashToolResult accepts non-empty strings only', () => {
    expect(isBashToolResult('x')).toBe(true);
    expect(isBashToolResult('')).toBe(false);
    expect(isBashToolResult(42)).toBe(false);
    expect(isBashToolResult(null)).toBe(false);
    expect(isBashToolResult({ output: 'x' })).toBe(false);
  });
});