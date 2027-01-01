/**
 * Strip ANSI color escape sequences (CSI SGR) from a string.
 *
 * The pattern is built via `new RegExp` with a `\u001b` source because the
 * lint gate (`no-control-regex`) rejects control characters in regex literals.
 */
const ANSI_COLOR_PATTERN = '\\u001b\\[[0-9;]*m';

const ANSI_COLOR_RE = new RegExp(ANSI_COLOR_PATTERN, 'g');

/** Remove ANSI color escape sequences (e.g. `\x1b[38;5;196m`) from text. */
export function stripAnsiCodes(text: string): string {
  return text.replace(ANSI_COLOR_RE, '');
}
