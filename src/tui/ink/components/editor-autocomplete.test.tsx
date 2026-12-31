// The editor must offer slash-command suggestions as the user types.
import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { render } from 'ink-testing-library';
import { Editor } from './Editor.js';
import { CombinedAutocompleteProvider } from '../core/Autocomplete.js';
import type { SlashCommand } from '../core/Autocomplete.js';

const strip = (s: string | undefined) => (s ?? '').replace(/\x1b\[[0-9;]*m/g, '');

const COMMANDS: SlashCommand[] = [
  { name: 'help', description: 'trợ giúp' },
  { name: 'model', description: 'chọn mô hình' },
  { name: 'thinking', description: 'cấp độ suy nghĩ' },
];

describe('Editor autocomplete', () => {
  it('opens the slash menu after typing "/" and filters by prefix', async () => {
    const provider = new CombinedAutocompleteProvider(COMMANDS, process.cwd());
    const { stdin, lastFrame } = render(
      <Editor value="" autocompleteProvider={provider} width={50} />,
    );
    stdin.write('/');
    await new Promise((r) => setTimeout(r, 30));
    let out = strip(lastFrame());
    expect(out).toContain('help');
    expect(out).toContain('model');

    stdin.write('mo');
    await new Promise((r) => setTimeout(r, 30));
    out = strip(lastFrame());
    expect(out).toContain('model');
    expect(out).not.toContain('thinking');
  });

  it('applies the highlighted item on Tab and closes the menu', async () => {
    const provider = new CombinedAutocompleteProvider(COMMANDS, process.cwd());
    const { stdin, lastFrame } = render(
      <Editor value="" autocompleteProvider={provider} width={50} />,
    );
    stdin.write('/');
    await new Promise((r) => setTimeout(r, 30));
    stdin.write('\t');
    await new Promise((r) => setTimeout(r, 30));
    const out = strip(lastFrame());
    // First item ("help") inserted with a trailing space.
    expect(out).toContain('/help');
  });

  it('closes the menu on Escape without submitting', async () => {
    const provider = new CombinedAutocompleteProvider(COMMANDS, process.cwd());
    const onSubmit = vi.fn() as any;
    const { stdin, lastFrame } = render(
      <Editor value="" autocompleteProvider={provider} onSubmit={onSubmit} width={50} />,
    );
    stdin.write('/');
    await new Promise((r) => setTimeout(r, 30));
    // Chọn "model" rồi nhấn Escape: menu đóng, KHÔNG gửi lệnh.
    stdin.write('\x1b[B');
    await new Promise((r) => setTimeout(r, 30));
    stdin.write('\x1b');
    await new Promise((r) => setTimeout(r, 30));
    const out = strip(lastFrame());
    expect(out).not.toMatch(/→/);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('stays closed when no provider is given', async () => {
    const { stdin, lastFrame } = render(<Editor value="" width={50} />);
    stdin.write('/');
    await new Promise((r) => setTimeout(r, 30));
    // Only the typed character, no suggestion rows.
    expect(strip(lastFrame())).toContain('/');
    expect(strip(lastFrame())).not.toContain('trợ giúp');
  });

  it('Enter submits the highlighted slash command while the menu is open', async () => {
    const provider = new CombinedAutocompleteProvider(COMMANDS, process.cwd());
    const onSubmit = vi.fn() as any;
    const { stdin } = render(
      <Editor value="" autocompleteProvider={provider} onSubmit={onSubmit} width={50} />,
    );
    stdin.write('/');
    await new Promise((r) => setTimeout(r, 30));
    // Chỉ gõ "/" rồi Enter chọn mục đầu tiên ("help") và gửi luôn.
    stdin.write('\r');
    await new Promise((r) => setTimeout(r, 30));
    expect(onSubmit).toHaveBeenCalledWith('/help');
  });

  it('di chuyển chọn lên/xuống bằng mũi tên trong menu slash', async () => {
    const provider = new CombinedAutocompleteProvider(COMMANDS, process.cwd());
    const { stdin, lastFrame } = render(
      <Editor value="" autocompleteProvider={provider} width={50} />,
    );
    stdin.write('/');
    await new Promise((r) => setTimeout(r, 30));
    // Mặc định chọn mục đầu tiên ("help").
    let out = strip(lastFrame());
    expect(out).toContain('→ help');
    expect(out).not.toContain('→ model');

    // Mũi tên xuống → chọn "model".
    stdin.write('\x1b[B');
    await new Promise((r) => setTimeout(r, 30));
    out = strip(lastFrame());
    expect(out).toContain('→ model');
    expect(out).not.toContain('→ help');

    // Mũi tên lên trở lại → chọn "help".
    stdin.write('\x1b[A');
    await new Promise((r) => setTimeout(r, 30));
    out = strip(lastFrame());
    expect(out).toContain('→ help');
  });

  it('Enter chọn mục đang nhấn, đóng menu và áp dụng nội dung vào ô nhập', async () => {
    const provider = new CombinedAutocompleteProvider(COMMANDS, process.cwd());
    const onSubmit = vi.fn() as any;
    const { stdin, lastFrame } = render(
      <Editor value="" autocompleteProvider={provider} onSubmit={onSubmit} width={50} />,
    );
    stdin.write('/');
    await new Promise((r) => setTimeout(r, 30));
    // Chọn "model" rồi nhấn Enter.
    stdin.write('\x1b[B');
    await new Promise((r) => setTimeout(r, 30));
    stdin.write('\r');
    await new Promise((r) => setTimeout(r, 30));
    // Menu đóng (không còn dấu "→") và nội dung được áp dụng rồi editor reset.
    const out = strip(lastFrame());
    expect(out).not.toMatch(/→/);
    // Enter chọn slash command thì phải gửi luôn (không chỉ dừng lại ở ô input).
    expect(onSubmit).toHaveBeenCalledWith('/model');
  });
});
