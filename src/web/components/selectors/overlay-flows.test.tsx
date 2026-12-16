// Web UI overlay flows — drive DOM thật (jsdom + fireEvent), assert hành động
// gọi đúng contract bridge (chỉ vẽ: mọi hành động đi qua backend).
// Sinh ra từ yêu cầu verify luồng nghiệp vụ thật, không chỉ render.
import { describe, it, expect } from 'vitest';
import React from 'react';
import { fireEvent, render } from '@testing-library/react';
import { ModelSelector } from './ModelSelector.js';
import { LoginOverlay } from './LoginOverlay.js';
import { ThemeSelector } from './ThemeSelector.js';
import { ThinkingSelector } from './ThinkingSelector.js';
import { SessionSelector } from './SessionSelector.js';
import type { HttpControllerBridge } from '../../http-controller-bridge.js';

function fakeBridge(): HttpControllerBridge & { calls: Array<[string, unknown[]]> } {
  const calls: Array<[string, unknown[]]> = [];
  const record = (name: string) => (...args: unknown[]) => { calls.push([name, args]); return Promise.resolve(); };
  return {
    calls,
    runCommand: record('runCommand') as any,
    setApiKey: record('setApiKey') as any,
    removeApiKey: record('removeApiKey') as any,
    handleEscape: record('handleEscape') as any,
    getAuthProviders: () => [{ id: 'openai', name: 'OpenAI', hasKey: false }],
    updateSetting: record('updateSetting') as any,
    setTheme: record('setTheme') as any,
    setThinkingLevel: record('setThinkingLevel') as any,
  } as any;
}

const MODELS = [
  { id: 'gpt-4o', provider: 'openai', name: 'GPT-4o' },
  { id: 'claude-sonnet', provider: 'anthropic', name: 'Claude Sonnet' },
];

describe('Web overlay flows', () => {
  it('model: gõ lọc danh sách rồi click chọn → bridge.runCommand đúng provider/id', () => {
    const bridge = fakeBridge();
    const { getByPlaceholderText, getAllByTestId, queryByText } = render(
      <ModelSelector bridge={bridge} models={MODELS} current="" />,
    );

    fireEvent.change(getByPlaceholderText('Lọc mô hình…'), { target: { value: 'claude' } });
    // Lọc còn 1 mục.
    expect(getAllByTestId('web-model-item')).toHaveLength(1);
    expect(queryByText(/gpt-4o/)).toBeNull();

    fireEvent.click(getAllByTestId('web-model-item')[0]!);
    expect(bridge.calls).toEqual([['runCommand', ['model', 'anthropic/claude-sonnet']]]);
  });

  it('model: xoá query khôi phục đủ danh sách', () => {
    const bridge = fakeBridge();
    const { getByPlaceholderText, queryAllByTestId } = render(
      <ModelSelector bridge={bridge} models={MODELS} current="" />,
    );
    fireEvent.change(getByPlaceholderText('Lọc mô hình…'), { target: { value: 'zzz' } });
    expect(queryAllByTestId('web-model-item')).toHaveLength(0);
    fireEvent.change(getByPlaceholderText('Lọc mô hình…'), { target: { value: '' } });
    expect(queryAllByTestId('web-model-item')).toHaveLength(2);
  });

  it('model: Escape trong ô lọc → bridge.handleEscape (đóng overlay)', () => {
    const bridge = fakeBridge();
    const { getByPlaceholderText } = render(<ModelSelector bridge={bridge} models={MODELS} current="" />);
    fireEvent.keyDown(getByPlaceholderText('Lọc mô hình…'), { key: 'Escape' });
    expect(bridge.calls).toEqual([['handleEscape', []]]);
  });

  it('login: chọn provider, gõ key, lưu → bridge.setApiKey(provider, key)', async () => {
    const bridge = fakeBridge();
    const { getByTestId, getByPlaceholderText } = render(<LoginOverlay bridge={bridge} />);

    fireEvent.click(getByTestId('web-login-provider'));
    fireEvent.change(getByPlaceholderText('API key cho openai…'), { target: { value: 'sk-test-123' } });
    fireEvent.click(getByTestId('web-login-save'));

    // Chờ promise trong save() hoàn tất.
    await Promise.resolve();
    await Promise.resolve();
    expect(bridge.calls).toEqual([['setApiKey', ['openai', 'sk-test-123']]]);
  });

  it('login: provider ĐÃ có key hiện nút Xoá → bridge.removeApiKey', () => {
    const bridge = fakeBridge();
    (bridge as any).getAuthProviders = () => [{ id: 'openai', name: 'OpenAI', hasKey: true }];
    const { getByTestId } = render(<LoginOverlay bridge={bridge} />);
    fireEvent.click(getByTestId('web-login-remove'));
    expect(bridge.calls).toEqual([['removeApiKey', ['openai']]]);
  });

  it('login: nút ✕ đóng overlay → handleEscape', () => {
    const bridge = fakeBridge();
    const { getByText } = render(<LoginOverlay bridge={bridge} />);
    fireEvent.click(getByText('✕'));
    expect(bridge.calls).toEqual([['handleEscape', []]]);
  });

  it('theme: click chọn theme → bridge chạy lệnh theme', () => {
    const bridge = fakeBridge();
    const { getByText } = render(<ThemeSelector bridge={bridge} themes={['dark', 'light']} current="dark" />);
    fireEvent.click(getByText('light'));
    expect(bridge.calls).toEqual([['runCommand', ['theme', 'light']]]);
  });

  it('theme: Escape trên item → handleEscape', () => {
    const bridge = fakeBridge();
    const { getByText } = render(<ThemeSelector bridge={bridge} themes={['dark', 'light']} current="dark" />);
    fireEvent.keyDown(getByText('light'), { key: 'Escape' });
    expect(bridge.calls).toEqual([['handleEscape', []]]);
  });

  it('thinking: click chọn cấp độ → bridge chạy lệnh thinking', () => {
    const bridge = fakeBridge();
    const { getByText } = render(<ThinkingSelector bridge={bridge} levels={['off', 'medium', 'high']} current="off" />);
    fireEvent.click(getByText('medium'));
    expect(bridge.calls).toEqual([['runCommand', ['thinking', 'medium']]]);
  });

  it('session: gõ lọc rồi click chọn phiên → bridge.runCommand("sessions", id)', () => {
    const bridge = fakeBridge();
    const sessions = [
      { id: 's1', cwd: '/tmp/p', modified: Date.now() },
      { id: 's2', cwd: '/tmp/p', modified: Date.now() - 1000 },
    ];
    const { getByPlaceholderText, queryAllByTestId, getAllByTestId } = render(
      <SessionSelector bridge={bridge} sessions={sessions as any} />,
    );
    fireEvent.change(getByPlaceholderText('Lọc phiên…'), { target: { value: 's2' } });
    expect(queryAllByTestId('web-session-item')).toHaveLength(1);
    fireEvent.click(getAllByTestId('web-session-item')[0]!);
    expect(bridge.calls).toEqual([['runCommand', ['sessions', 's2']]]);
  });
});