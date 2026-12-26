// SPDX-License-Identifier: Apache-2.0
/**
 * Pure helpers for /theme and /tools slash commands.
 * Extracted from InteractiveController to reduce God Object size.
 * All functions are side-effect free: they compute results or build requests,
 * leaving side effects (applyTheme, setToolDisabled, addToast, requestOverlay)
 * to the controller.
 */

import type { OverlayRequest } from './types.js';

/** Build overlay request for /theme (no args). */
export function buildThemeOverlayRequest(settings: {
  getTheme?: () => string | undefined;
}): OverlayRequest {
  return {
    kind: 'theme',
    props: {
      current: settings.getTheme?.() || 'dark',
      themes: ['dark', 'light'],
    },
  };
}

/** Apply a theme from /theme <name> args. Returns whether it was applied. */
export function buildThemeApply(
  args: string | undefined,
  settings: { setTheme?: (theme: string) => void }
): { applied: boolean; theme: string | undefined } {
  if (!args) return { applied: false, theme: undefined };
  if (settings.setTheme) {
    settings.setTheme(args);
    return { applied: true, theme: args };
  }
  return { applied: false, theme: args };
}

/** Build active/disabled tool status for /tools (no args). */
export function buildToolsStatus(
  settings: { getDisabledTools?: () => string[] },
  session: { getActiveTools?: () => string[] } | undefined
): { active: string[]; disabled: string[] } {
  const disabled = settings.getDisabledTools?.() || [];
  const active = session?.getActiveTools?.() || [];
  return { active, disabled };
}

/** Toggle a tool from /tools <enable|disable> <name> args. */
export function buildToolsToggle(
  action: string,
  toolName: string,
  settings: { setToolDisabled?: (name: string, disabled: boolean) => void }
): { success: boolean; message: string } {
  if (!action || !toolName) {
    return { success: false, message: 'Usage: /tools enable|disable <tool-name>' };
  }
  if (settings.setToolDisabled) {
    settings.setToolDisabled(toolName, action === 'disable');
    return { success: true, message: `Tool ${toolName} ${action}d` };
  }
  return { success: false, message: 'Tool management not supported' };
}
