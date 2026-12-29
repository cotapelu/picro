// SPDX-License-Identifier: Apache-2.0
/**
 * Rendering tests for Ink components that lacked coverage:
 * CMDInappExecution, AssistantMessage, UserMessage, MarkdownRenderer.
 * Uses ink-testing-library like tool-execution-render.test.tsx.
 */

import { describe, it, expect } from 'vitest';
import React from 'react';
import { render } from 'ink-testing-library';
import { CMDInappExecution } from './CMDInappExecution.js';
import { AssistantMessage } from './AssistantMessage.js';
import { UserMessage } from './UserMessage.js';
import { MarkdownRenderer } from './MarkdownRenderer.js';

const strip = (s: string | undefined) => (s ?? '').replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '');

async function frame(instance: { lastFrame: () => string | undefined }): Promise<string> {
  let previous: string | undefined;
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 25));
    const value = instance.lastFrame();
    if (value && value === previous) return value;
    previous = value;
  }
  return instance.lastFrame() ?? '';
}

describe('CMDInappExecution rendering', () => {
  it('shows command and output', async () => {
    const instance = render(
      <CMDInappExecution
        command="ls -la"
        output="a.ts\nb.ts\n"
        exitCode={0}
        width={70}
      />,
    );
    const out = strip(await frame(instance));
    expect(out).toContain('ls -la');
    expect(out).toContain('a.ts');
    expect(out).toContain('b.ts');
  });

  it('shows spinner when running', async () => {
    const instance = render(
      <CMDInappExecution
        command="sleep 5"
        running
        width={70}
      />,
    );
    const out = strip(await frame(instance));
    expect(out).toContain('sleep 5');
  });

  it('shows error on non-zero exit code', async () => {
    const instance = render(
      <CMDInappExecution
        command="false"
        exitCode={1}
        width={70}
      />,
    );
    const out = strip(await frame(instance));
    expect(out).toContain('false');
    expect(out).toContain('exit 1');
  });
});

describe('AssistantMessage rendering', () => {
  it('shows assistant text', async () => {
    const instance = render(
      <AssistantMessage
        message={{ content: [{ type: 'text', text: 'Hello world' }] }}
        width={70}
      />,
    );
    const out = strip(await frame(instance));
    expect(out).toContain('Hello world');
  });

  it('shows thinking block when not hidden', async () => {
    const instance = render(
      <AssistantMessage
        message={{ content: [{ type: 'thinking', thinking: 'Let me think' }] }}
        width={70}
      />,
    );
    const out = strip(await frame(instance));
    expect(out).toContain('Let me think');
  });

  it('shows hidden thinking label when hidden', async () => {
    const instance = render(
      <AssistantMessage
        message={{ content: [{ type: 'thinking', thinking: 'Let me think' }] }}
        hideThinkingBlock
        hiddenThinkingLabel="Đang suy nghĩ..."
        width={70}
      />,
    );
    const out = strip(await frame(instance));
    expect(out).toContain('Đang suy nghĩ...');
  });

  it('shows stopReason length message', async () => {
    const instance = render(
      <AssistantMessage
        message={{ content: [{ type: 'text', text: 'partial' }], stopReason: 'length' }}
        width={70}
      />,
    );
    const out = strip(await frame(instance));
    expect(out).toContain('Phản hồi bị cắt');
  });
});

describe('UserMessage rendering', () => {
  it('shows user text', async () => {
    const instance = render(
      <UserMessage text="xin chào" width={70} />,
    );
    const out = strip(await frame(instance));
    expect(out).toContain('xin chào');
  });
});

describe('MarkdownRenderer rendering', () => {
  it('renders heading', async () => {
    const instance = render(
      <MarkdownRenderer content="# Tiêu đề" width={70} />,
    );
    const out = strip(await frame(instance));
    expect(out).toContain('Tiêu đề');
  });

  it('renders code block with language', async () => {
    const instance = render(
      <MarkdownRenderer content={'```ts\nconst x = 1;\n```'} width={70} />,
    );
    const out = strip(await frame(instance));
    expect(out).toContain('const x = 1');
  });

  it('renders bullet list', async () => {
    const instance = render(
      <MarkdownRenderer content="- một\n- hai\n- ba" width={70} />,
    );
    const out = strip(await frame(instance));
    expect(out).toContain('một');
    expect(out).toContain('hai');
    expect(out).toContain('ba');
  });

  it('renders link with url', async () => {
    const instance = render(
      <MarkdownRenderer content="[google](https://google.com)" width={70} />,
    );
    const out = strip(await frame(instance));
    expect(out).toContain('google');
    expect(out).toContain('https://google.com');
  });
});
