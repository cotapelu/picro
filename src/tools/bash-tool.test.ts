// bash-tool behavioral tests — spawn thật với lệnh ngắn, timeout/abort cấu hình sẵn.
import { describe, it, expect } from 'vitest';
import { spawn } from 'child_process';
import {
  createBashHandler, createBashToolDefinition, createBashTool, isBashToolResult, executeBash,
  trackDetachedChildPid, untrackDetachedChildPid, sweepTrackedPids,
  getTrackedPidCount, isPidTracked,
} from './bash-tool.js';

const CWD = process.cwd();

describe('createBashHandler', () => {
  it('rejects a missing or non-string command', async () => {
    const handler = createBashHandler(CWD);
    await expect(handler({}, {} as any)).rejects.toThrow('command is required');
    await expect(handler({ command: 42 }, {} as any)).rejects.toThrow('command is required');
  });

  it('runs a command and returns its trimmed stdout', async () => {
    const handler = createBashHandler(CWD);
    const out = await handler({ command: 'echo hello' }, {} as any);
    expect(out).toBe('hello');
  });

  it('reports "(empty output)" when the command prints nothing', async () => {
    const handler = createBashHandler(CWD);
    const out = await handler({ command: 'true' }, {} as any);
    expect(out).toBe('(empty output)');
  });

  it('appends a non-zero exit code', async () => {
    const handler = createBashHandler(CWD);
    const out = await handler({ command: 'exit 3' }, {} as any);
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
    const out = await handler({ command: 'sleep 5', timeout: 1 }, {} as any);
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
    const out = await handler({ command: 'echo hi' }, {} as any);
    expect(out).toMatch(/^Error: Working directory does not exist/);
  });

  it('uses the provided options.cwd over the constructor cwd', async () => {
    const handler = createBashHandler('/nonexistent-a', { cwd: CWD });
    const out = await handler({ command: 'echo ok-cwd' }, {} as any);
    expect(out).toBe('ok-cwd');
  });
});

describe('F-08: dangerous env vars are filtered from bash children', () => {
  it('strips NODE_OPTIONS from the child environment', async () => {
    const original = process.env.NODE_OPTIONS;
    process.env.NODE_OPTIONS = '--require=/evil.js';
    try {
      const handler = createBashHandler(CWD);
      const out = await handler({ command: 'echo ${NODE_OPTIONS:-unset}' }, {} as any);
      expect(out).toBe('unset');
    } finally {
      if (original === undefined) delete process.env.NODE_OPTIONS;
      else process.env.NODE_OPTIONS = original;
    }
  });

  it('strips LD_PRELOAD and BASH_ENV from the child environment', async () => {
    const origPreload = process.env.LD_PRELOAD;
    const origBASH_ENV = process.env.BASH_ENV;
    process.env.LD_PRELOAD = '/evil.so';
    process.env.BASH_ENV = '/evil.sh';
    try {
      const handler = createBashHandler(CWD);
      const out = await handler({ command: 'echo ${LD_PRELOAD:-unset}-${BASH_ENV:-unset}' }, {} as any);
      expect(out).toBe('unset-unset');
    } finally {
      if (origPreload === undefined) delete process.env.LD_PRELOAD;
      else process.env.LD_PRELOAD = origPreload;
      if (origBASH_ENV === undefined) delete process.env.BASH_ENV;
      else process.env.BASH_ENV = origBASH_ENV;
    }
  });

  it('keeps ordinary variables (PATH) so commands still run', async () => {
    const handler = createBashHandler(CWD);
    const out = await handler({ command: 'test -n "$PATH" && echo path-ok' }, {} as any);
    expect(out).toBe('path-ok');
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

// F-30 (AUDIT.md): trackedPids từng tăng vô hạn — detached child giữ pipe mở
// không fire `close` nên pid nằm lại mãi. Sweep probe signal-0 evict pid chết.
describe('sweepTrackedPids (F-30 trackedPids leak)', () => {
  it('evicts a tracked pid whose process has exited', async () => {
    const child = spawn('true');
    const deadPid = child.pid;
    expect(deadPid).toBeDefined();
    await new Promise<void>((resolve) => child.on('close', () => resolve()));
    trackDetachedChildPid(deadPid as number);
    expect(isPidTracked(deadPid as number)).toBe(true);
    sweepTrackedPids();
    expect(isPidTracked(deadPid as number)).toBe(false);
  });

  it('keeps a live pid (self) across sweeps', () => {
    trackDetachedChildPid(process.pid);
    sweepTrackedPids();
    expect(isPidTracked(process.pid)).toBe(true);
    untrackDetachedChildPid(process.pid);
    expect(isPidTracked(process.pid)).toBe(false);
  });

  it('does not accumulate tracked pids across repeated bash runs', async () => {
    const handler = createBashHandler(CWD);
    const before = getTrackedPidCount();
    for (let i = 0; i < 5; i++) {
      await handler({ command: 'true' }, {} as any);
    }
    // Mỗi child thoát + untrack đúng lúc close → set không phình theo số lần chạy.
    expect(getTrackedPidCount()).toBe(before);
  });
});

// F-new (AUDIT.md PHỤ LỤC): trước fix, executeBash chờ trọn đời daemon setsid
// giữ pipe mở vì `close` chỉ fire khi stdio streams đóng — timeout không ràng
// buộc được chờ. Nay: kill + grace POST_KILL_GRACE_MS rồi force-resolve.
describe('executeBash post-kill grace (F-new)', () => {
  it('bounds the wait after timeout when a setsid daemon holds the pipes open', async () => {
    const t0 = Date.now();
    const result = await executeBash('echo pre-daemon; setsid sleep 8 & exit 0', CWD, { timeout: 1 });
    const elapsed = Date.now() - t0;
    // timeout 1s + grace 2s ≈ 3s « 8s đời daemon — pre-fix chờ ~8s (close);
    // assert < 6s phân biệt rõ hai đường, margin 2x cho CI chậm.
    expect(elapsed).toBeLessThan(6000);
    expect(result.details.timedOut).toBe(true);
    expect(result.output).toContain('pre-daemon');
  }, 15_000);
});