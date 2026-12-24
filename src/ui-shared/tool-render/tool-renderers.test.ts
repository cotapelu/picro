// Tests for per-tool renderers and the collapsed tool-call format.
import { describe, it, expect } from 'vitest';
import { formatToolCallWithArgs } from './tool-call-format.js';
import { getToolRenderers, toolRenderers } from './tool-renderers.js';

const context = {
  args: {},
  toolCallId: 'c1',
  executionStarted: true,
  argsComplete: true,
  isPartial: false,
  expanded: false,
  showImages: true,
  isError: false,
  outputPad: 1,
};

describe('formatToolCallWithArgs', () => {
  it('collapses arguments into key=value pairs on the title line', () => {
    const out = formatToolCallWithArgs('grep', { pattern: 'foo', path: 'src' }, undefined, false);
    expect(out).toBe('grep pattern="foo" path="src"');
  });

  it('cuts long collapsed arguments to 100 characters', () => {
    const out = formatToolCallWithArgs('t', { a: 'x'.repeat(200) }, undefined, false);
    expect(out.length).toBeLessThanOrEqual('t '.length + 100);
    expect(out.endsWith('...')).toBe(true);
  });

  it('puts each argument on its own line when expanded', () => {
    const out = formatToolCallWithArgs('edit', { old_text: 'a', new_text: 'b' }, undefined, true);
    expect(out.split('\n')).toEqual(['edit', '  old_text: a', '  new_text: b']);
  });

  it('indents continuation lines of multi-line arguments', () => {
    const out = formatToolCallWithArgs('edit', { new_text: 'a\nb' }, undefined, true);
    expect(out).toContain('  new_text: a\n    b');
  });
});

describe('tool renderers', () => {
  it('renders read with its path and line range', () => {
    const renderers = getToolRenderers('read')!;
    const out = renderers.renderCall!({ path: 'src/a.ts', offset: 10, limit: 5 }, undefined, context);
    expect(out).toContain('read src/a.ts:10-14');
  });

  it('renders bash with the command', () => {
    const out = getToolRenderers('bash')!.renderCall!({ command: 'ls -la' }, undefined, context);
    expect(out).toContain('bash');
    expect(out).toContain('ls -la');
  });

  it('renders search tools with pattern and path', () => {
    const out = getToolRenderers('grep')!.renderCall!({ pattern: 'TODO', path: 'src' }, undefined, context);
    expect(out).toContain('TODO');
    expect(out).toContain('src');
  });

  it('renders edit diffs from result details', () => {
    const renderers = getToolRenderers('edit')!;
    const out = renderers.renderResult!(
      { content: [{ type: 'text', text: 'ok' }], details: { diff: '--- a\n+++ b' } },
      { expanded: true, isPartial: false },
      undefined,
      context,
    );
    expect(out).toBe('--- a\n+++ b');
  });

  it('returns undefined for unknown tools so the generic fallback runs', () => {
    expect(getToolRenderers('no-such-tool')).toBeUndefined();
  });
});

describe('read renderer', () => {
  const renderCall = (args: unknown) => getToolRenderers('read')!.renderCall!(args, undefined, context);

  it('renders the path alone when no range is requested', () => {
    expect(renderCall({ path: 'src/a.ts' })).toBe('read src/a.ts');
  });

  it('renders an empty path when the argument is missing', () => {
    expect(renderCall({})).toBe('read ');
    expect(renderCall(undefined)).toBe('read ');
    expect(renderCall(null)).toBe('read ');
  });

  it('ignores a non-string path', () => {
    // str() returns null for non-strings, and the "??" fallback then yields "".
    expect(renderCall({ path: 5, offset: 3 })).toBe('read :3');
  });

  it('falls back to the file_path alias', () => {
    // Đã sửa: str() trả null cho key thiếu ⇒ chuỗi ?? rơi sang alias.
    expect(renderCall({ file_path: 'src/a.ts' })).toBe('read src/a.ts');
  });

  it('renders ":start-end" when offset and limit are both numbers', () => {
    expect(renderCall({ path: 'a', offset: 4 })).toBe('read a:4');
    expect(renderCall({ path: 'a', limit: 4 })).toBe('read a:1-4');
    expect(renderCall({ path: 'a', offset: 10, limit: 5 })).toBe('read a:10-14');
  });

  it('accepts numeric strings for offset and limit', () => {
    expect(renderCall({ path: 'a', offset: '10', limit: '5' })).toBe('read a:10-14');
  });

  it('drops the range when offset or limit is not numeric', () => {
    expect(renderCall({ path: 'a', offset: 'abc' })).toBe('read a');
    expect(renderCall({ path: 'a', offset: 2, limit: 'zz' })).toBe('read a:2');
  });

  it('renders no range when offset and limit are both absent or null', () => {
    expect(renderCall({ path: 'a', offset: null, limit: null })).toBe('read a');
    expect(renderCall({ path: 'a', offset: undefined, limit: undefined })).toBe('read a');
  });
});

describe('write renderer', () => {
  const renderCall = (args: unknown) => getToolRenderers('write')!.renderCall!(args, undefined, context);

  it('counts the lines of the content', () => {
    expect(renderCall({ path: 'a.ts', content: 'x\ny\nz' })).toBe('write a.ts (3 lines)');
    expect(renderCall({ path: 'a.ts', content: 'x' })).toBe('write a.ts (1 lines)');
  });

  it('omits the line count when there is no string content', () => {
    expect(renderCall({ path: 'a.ts' })).toBe('write a.ts');
    expect(renderCall({ path: 'a.ts', content: 7 })).toBe('write a.ts');
    expect(renderCall({ path: 'a.ts', content: '' })).toBe('write a.ts');
  });

  it('falls back to the file_path alias', () => {
    expect(renderCall({ file_path: 'a.ts', content: 'x' })).toBe('write a.ts (1 lines)');
  });
});

describe('edit renderer', () => {
  const renderCall = (args: unknown) => getToolRenderers('edit')!.renderCall!(args, undefined, context);
  const renderResult = (result: unknown) =>
    getToolRenderers('edit')!.renderResult!(result as never, { expanded: true, isPartial: false }, undefined, context);

  it('shows old and new text as collapsed arguments', () => {
    expect(renderCall({ path: 'a.ts', old_text: 'x', new_text: 'y' })).toBe('edit a.ts old_text="x" new_text="y"');
  });

  it('tolerates missing arguments', () => {
    expect(renderCall(null)).toBe('edit  old_text="" new_text=""');
    expect(renderCall({ path: 'a' })).toBe('edit a old_text="" new_text=""');
  });

  it('resolves camelCase and snake_case aliases', () => {
    // Đã sửa: oldText/old_text/old_string đều là alias hợp lệ.
    expect(renderCall({ path: 'a', oldText: 'x', newText: 'y' })).toBe('edit a old_text="x" new_text="y"');
    expect(renderCall({ path: 'a', old_string: 'x', new_string: 'y' })).toBe('edit a old_text="x" new_text="y"');
  });

  it('returns the diff from the result details when present', () => {
    expect(renderResult({ content: [{ type: 'text', text: 'ok' }], details: { diff: '--- a\n+++ b' } })).toBe('--- a\n+++ b');
  });

  it('falls back to the result text when the diff is blank', () => {
    expect(renderResult({ content: [{ type: 'text', text: 'ok' }], details: { diff: '   ' } })).toBe('ok');
    expect(renderResult({ content: [{ type: 'text', text: 'ok' }] })).toBe('ok');
  });

  it('joins every text block of the result', () => {
    expect(
      renderResult({ content: [{ type: 'text', text: 'a' }, { type: 'image', data: 'x' }, { type: 'text', text: 'b' }] }),
    ).toBe('a\nb');
  });

  it('returns an empty string for a result without text', () => {
    expect(renderResult({ content: [] })).toBe('');
    expect(renderResult({})).toBe('');
  });
});

describe('bash renderer', () => {
  const renderCall = (args: unknown) => getToolRenderers('bash')!.renderCall!(args, undefined, context);

  it('shows the command as a collapsed argument', () => {
    expect(renderCall({ command: 'ls -la' })).toBe('bash command="ls -la"');
  });

  it('renders an empty command when the argument is missing', () => {
    expect(renderCall({})).toBe('bash command=""');
    expect(renderCall(undefined)).toBe('bash command=""');
  });

  it('falls back to the cmd alias', () => {
    expect(renderCall({ cmd: 'ls -la' })).toBe('bash command="ls -la"');
  });
});

describe('search renderers', () => {
  const renderCall = (args: unknown, toolName = 'grep') => getToolRenderers('grep')!.renderCall!(args, undefined, context, toolName);

  it('shows pattern and path', () => {
    expect(renderCall({ pattern: 'TODO', path: 'src' })).toBe('grep TODO src');
  });

  it('shows only the pattern when no path is given', () => {
    expect(renderCall({ pattern: 'TODO' })).toBe('grep TODO .');
    expect(renderCall({ pattern: 'TODO', directory: 'src' })).toBe('grep TODO src');
  });

  it('defaults the path to "." and resolves aliases', () => {
    // Đã sửa: default "." và alias directory/dir/query/glob hoạt động.
    expect(renderCall({})).toBe('grep .');
    expect(renderCall({ directory: 'src' })).toBe('grep src');
    expect(renderCall({ dir: 'src' })).toBe('grep src');
    expect(renderCall({ query: 'TODO', dir: 'lib' })).toBe('grep TODO lib');
    expect(renderCall({ glob: '*.ts', dir: 'src' }, 'glob')).toBe('glob *.ts src');
  });

  it('ls shows recursive and includeHidden flags', () => {
    expect(renderCall({ path: 'src', recursive: true, includeHidden: true }, 'ls')).toBe('ls -r -a src');
    expect(renderCall({ path: 'src', recursive: true }, 'ls')).toBe('ls -r src');
    expect(renderCall({ path: 'src', includeHidden: true }, 'ls')).toBe('ls -a src');
    expect(renderCall({ recursive: true }, 'ls')).toBe('ls -r .');
    expect(renderCall({}, 'ls')).toBe('ls .');
  });
});

describe('renderer lookup', () => {
  it('resolves every alias to a renderer set', () => {
    const names = [
      'read', 'read-file', 'read_file', 'view',
      'write', 'write-file', 'write_file',
      'edit', 'edit-file', 'edit_file', 'multiedit',
      'bash', 'shell', 'execute_bash',
      'grep', 'glob', 'find', 'ls', 'list',
    ];
    for (const name of names) {
      expect(getToolRenderers(name), name).toBeDefined();
      expect(getToolRenderers(name)!.renderCall, name).toBeTypeOf('function');
    }
  });

  it('maps aliases onto the same renderer objects', () => {
    expect(getToolRenderers('read')).toBe(getToolRenderers('read_file'));
    expect(getToolRenderers('read')).toBe(getToolRenderers('view'));
    expect(getToolRenderers('edit')).toBe(getToolRenderers('multiedit'));
    expect(getToolRenderers('bash')).toBe(getToolRenderers('execute_bash'));
    expect(getToolRenderers('grep')).toBe(getToolRenderers('list'));
  });

  it('exposes the same table through the toolRenderers export', () => {
    expect(toolRenderers.read).toBe(getToolRenderers('read'));
    expect(toolRenderers.bash).toBe(getToolRenderers('bash'));
    expect(toolRenderers.write).toBe(getToolRenderers('write'));
    expect(toolRenderers.edit).toBe(getToolRenderers('edit'));
    expect(toolRenderers.grep).toBe(getToolRenderers('grep'));
  });

  it('only edit defines renderResult', () => {
    for (const name of ['read', 'write', 'bash', 'grep']) {
      expect(getToolRenderers(name)!.renderResult, name).toBeUndefined();
    }
    expect(getToolRenderers('edit')!.renderResult).toBeTypeOf('function');
  });

  it('does not throw for a missing or malformed tool name', () => {
    expect(getToolRenderers('')).toBeUndefined();
  });
});
