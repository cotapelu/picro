// markdown-html — test render an toàn (không raw HTML, URL bị chặn).
import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import React from 'react';
import { markdownToReact } from './markdown-html.js';

const html = (md: string): string => renderToStaticMarkup(React.createElement(React.Fragment, null, ...markdownToReact(md)));

describe('markdownToReact', () => {
  it('escape HTML trong text (không raw)', () => {
    const out = html('<script>alert(1)</script> & "x"');
    expect(out).not.toContain('<script>');
    expect(out).toContain('&lt;script&gt;');
  });

  it('chặn URL javascript:', () => {
    const out = html('[bấm](javascript:alert(1))');
    expect(out).not.toContain('href="javascript');
    expect(out).toContain('bấm');
  });

  it('giữ URL http/https', () => {
    const out = html('[docs](https://example.com/x)');
    expect(out).toContain('href="https://example.com/x"');
  });

  it('render heading, bold, inline code, list, code block', () => {
    const out = html('# Tiêu đề\n\n**đậm** và `code`\n\n- mục một\n- mục hai\n\n```ts\nconst a = 1;\n```');
    expect(out).toContain('Tiêu đề');
    expect(out).toContain('<strong>đậm</strong>');
    expect(out).toContain('>code</code>');
    expect(out).toContain('• mục một');
    expect(out).toContain('const a = 1;');
    expect(out).toContain('data-lang="ts"');
  });
});