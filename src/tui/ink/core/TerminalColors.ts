// TerminalColors - đọc màu và chủ đề terminal báo về

// Bắt chước nguyên tắc pi-tui terminal-colors.ts:
//   - Phân tích phản hồi OSC 10/11/4 (màu mặc định và bảng 16 màu)
//   - Nhận diện báo cáo chủ đề sáng/tối (CSI ? 997 ; n)
//   - Chấp nhận cả dạng "#rrggbb" và "rgba:rr/gg/bb"
// Port sang TSX riêng, khong copy code truc iep.

export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

export type TerminalColorScheme = "dark" | "light";

export interface TerminalColors {
  foreground?: RgbColor;
  background?: RgbColor;
  palette?: RgbColor[];
}

export type OscColorTarget = "foreground" | "background" | number;

const OSC_COLOR_RESPONSE_PATTERN = /^\x1b\](?:(1[01])|4;(\d{1,3}));([^\x07\x1b]*)(?:\x07|\x1b\\)$/i;
const COLOR_SCHEME_REPORT_PATTERN = /^(?:\x1b\[\?997;(1|2)n)+$/;

const HEX_BASE = 16;
const MAX_8BIT_VALUE = 255;
const HEX_RGB_CHANNEL_WIDTH = 2;
const HEX_RGBA_CHANNEL_WIDTH = 4;

function hexToRgb(hex: string): RgbColor {
  const normalized = hex.startsWith("#") ? hex.slice(1) : hex;
  return {
    r: Number.parseInt(normalized.slice(0, HEX_RGB_CHANNEL_WIDTH), HEX_BASE),
    g: Number.parseInt(normalized.slice(HEX_RGB_CHANNEL_WIDTH, HEX_RGB_CHANNEL_WIDTH * 2), HEX_BASE),
    b: Number.parseInt(normalized.slice(HEX_RGB_CHANNEL_WIDTH * 2, HEX_RGB_CHANNEL_WIDTH * 3), HEX_BASE),
  };
}

function parseHexChannel(channel: string): number | undefined {
  if (!/^[0-9a-f]+$/i.test(channel)) return undefined;
  const max = HEX_BASE ** channel.length - 1;
  if (max <= 0) return undefined;
  return Math.round((Number.parseInt(channel, HEX_BASE) / max) * MAX_8BIT_VALUE);
}

function parseOscColorValue(raw: string): RgbColor | undefined {
  const value = raw.trim();
  if (value.startsWith("#")) return parseHexColor(value);
  const rgb = value.replace(/^rgba?:/i, "");
  const [red, green, blue] = rgb.split("/");
  if (red === undefined || green === undefined || blue === undefined) return undefined;
  const r = parseHexChannel(red);
  const g = parseHexChannel(green);
  const b = parseHexChannel(blue);
  return rgbFromChannels(r, g, b);
}

/** Parse a "#rrggbb" or "#rrggbbaa" color value. */
function parseHexColor(value: string): RgbColor | undefined {
  const hex = value.slice(1);
  if (/^[0-9a-f]{6}$/i.test(hex)) return hexToRgb(value);
  if (/^[0-9a-f]{12}$/i.test(hex)) {
    const r = parseHexChannel(hex.slice(0, HEX_RGBA_CHANNEL_WIDTH));
    const g = parseHexChannel(hex.slice(HEX_RGBA_CHANNEL_WIDTH, HEX_RGBA_CHANNEL_WIDTH * 2));
    const b = parseHexChannel(hex.slice(HEX_RGBA_CHANNEL_WIDTH * 2, HEX_RGBA_CHANNEL_WIDTH * 3));
    return rgbFromChannels(r, g, b);
  }
  return undefined;
}

/** Build an RgbColor from three parsed channels, or undefined when any is missing. */
function rgbFromChannels(
  red: number | undefined,
  green: number | undefined,
  blue: number | undefined,
): RgbColor | undefined {
  return red !== undefined && green !== undefined && blue !== undefined
    ? { r: red, g: green, b: blue }
    : undefined;
}

/** Phân tích phản hồi màu OSC; rgb undefined nếu không đọc được. */
export function parseOscColorResponse(data: string): { target: OscColorTarget; rgb: RgbColor | undefined } | undefined {
  const match = data.match(OSC_COLOR_RESPONSE_PATTERN);
  if (!match) return undefined;
  const targetGroup = match[1];
  const indexGroup = match[2];
  const valueGroup = match[3];
  if (targetGroup === undefined || indexGroup === undefined || valueGroup === undefined) return undefined;
  const target: OscColorTarget =
    targetGroup === "10" ? "foreground" : targetGroup === "11" ? "background" : Number.parseInt(indexGroup, 10);
  return { target, rgb: parseOscColorValue(valueGroup) };
}

/** Đọc báo cáo chủ đề sáng/tối từ terminal. */
export function parseTerminalColorSchemeReport(data: string): TerminalColorScheme | undefined {
  const match = data.match(COLOR_SCHEME_REPORT_PATTERN);
  if (!match) return undefined;
  return match[1] === "2" ? "light" : "dark";
}
