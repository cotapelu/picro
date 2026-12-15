// Selectors (Web) — test hành vi thuần: xoay vòng setting + Esc đóng.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { SettingsSelector } from './SettingsSelector.js';

const ROWS = [
  { id: 'theme', label: 'Chủ đề', value: 'dark', values: ['dark', 'light'] },
  { id: 'shellPath', label: 'Shell', value: '/bin/sh' },
];

describe('SettingsSelector (Web)', () => {
  it('click row có values → updateSetting giá trị tiếp theo', () => {
    const bridge = { updateSetting: vi.fn(), handleEscape: vi.fn() } as any;
    render(<SettingsSelector bridge={bridge} settings={ROWS} />);
    fireEvent.click(screen.getAllByTestId('web-setting-row')[0]!);
    expect(bridge.updateSetting).toHaveBeenCalledWith('theme', 'light');
  });

  it('click row KHÔNG có values → không gọi updateSetting', () => {
    const bridge = { updateSetting: vi.fn(), handleEscape: vi.fn() } as any;
    render(<SettingsSelector bridge={bridge} settings={ROWS} />);
    fireEvent.click(screen.getAllByTestId('web-setting-row')[1]!);
    expect(bridge.updateSetting).not.toHaveBeenCalled();
  });

  it('Esc trên row → handleEscape', () => {
    const bridge = { updateSetting: vi.fn(), handleEscape: vi.fn() } as any;
    render(<SettingsSelector bridge={bridge} settings={ROWS} />);
    fireEvent.keyDown(screen.getAllByTestId('web-setting-row')[0]!, { key: 'Escape' });
    expect(bridge.handleEscape).toHaveBeenCalled();
  });
});