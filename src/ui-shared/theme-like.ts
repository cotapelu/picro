// ThemeLike — theme TỐI THIỂU cho logic trình bày thuần trong ui-shared.
//
// ui-shared KHÔNG được import `tui/ink` (quy tắc vàng: 2 UI không biết nhau).
// Ink truyền Theme thật (getTheme()); Web truyền undefined → hàm trả text
// thuần (không ANSI) — đúng ngữ nghĩa DOM.

export interface ThemeLike {
  /** Tô màu token (vd "muted", "warning"). */
  fg(token: string, text: string): string;
  /** Tô kiểu (vd inverse cho diff). */
  style(text: string, style: { inverse?: boolean }): string;
  /** Chế độ màu terminal (chỉ Ink dùng). */
  getColorMode(): "256color" | "truecolor";
  /** Sáng/tối. */
  readonly appearance: "dark" | "light";
}

/** Helper: có theme thì tô màu, không theme thì giữ text thuần. */
export function paint(theme: ThemeLike | undefined, token: string, text: string): string {
  return theme ? theme.fg(token, text) : text;
}

/** Helper: có theme thì tô kiểu, không theme thì giữ text thuần. */
export function paintStyle(
  theme: ThemeLike | undefined,
  text: string,
  style: { inverse?: boolean },
): string {
  return theme ? theme.style(text, style) : text;
}