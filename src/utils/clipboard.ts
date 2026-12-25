// Clipboard - đọc/ghi clipboard đa nền tảng
// Nguyên tắc giống runtime.copyToClipboard: thử clipboardy trước, nếu không có
// thì dùng lệnh gốc của hệ điều hành. Port riêng, không copy code.

import { execSync } from "node:child_process";

/** Lệnh đọc clipboard theo từng nền tảng (thử lần lượt đến khi thành công). */
function readCommands(): Array<{ command: string; args: string[] }> {
  if (process.platform === "darwin") {
    return [{ command: "pbpaste", args: [] }];
  }
  if (process.platform === "win32") {
    return [
      { command: "powershell", args: ["-NoProfile", "-Command", "Get-Clipboard"] },
    ];
  }
  return [
    { command: "wl-paste", args: ["-n"] },
    { command: "xclip", args: ["-selection", "clipboard", "-o"] },
    { command: "xsel", args: ["-b", "-o"] },
  ];
}

/** Đọc text từ clipboard; rỗng/undefined khi không đọc được. */
export async function readClipboardText(): Promise<string | undefined> {
  try {
    const clipboardy = (await import("clipboardy")) as { default?: { read(): Promise<string> } };
    if (typeof clipboardy.default?.read === "function") {
      const text = await clipboardy.default.read();
      return typeof text === "string" ? text : undefined;
    }
  } catch {
    // clipboardy không có — dùng lệnh gốc.
  }

  for (const { command, args } of readCommands()) {
    try {
      // eslint-disable-next-line node/no-sync
      const text = execSync(`${command} ${args.join(" ")}`, {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 2000,
      });
      if (typeof text === "string") return text;
    } catch {
      // Thử lệnh tiếp theo.
    }
  }
  return undefined;
}

/** Ghi text ra clipboard. */
export async function writeClipboardText(text: string): Promise<boolean> {
  try {
    const clipboardy = (await import("clipboardy")) as { default?: { write(text: string): Promise<void> } };
    if (typeof clipboardy.default?.write === "function") {
      await clipboardy.default.write(text);
      return true;
    }
  } catch {
    // clipboardy không có.
  }

  const commands: Array<{ command: string; args: string[]; input?: boolean }> =
    process.platform === "darwin"
      ? [{ command: "pbcopy", args: [], input: true }]
      : process.platform === "win32"
        ? [{ command: "clip", args: [], input: true }]
        : [
            { command: "wl-copy", args: [], input: true },
            { command: "xclip", args: ["-selection", "clipboard"], input: true },
            { command: "xsel", args: ["-b", "-i"], input: true },
          ];

  for (const { command, args, input } of commands) {
    try {
      if (input === true) {
        // eslint-disable-next-line node/no-sync, typescript/no-misused-spread
        execSync(command, { input: text, stdio: ["pipe", "ignore", "ignore"], timeout: 2000, ...args });
      } else {
        // eslint-disable-next-line node/no-sync
        execSync(`${command} ${args.join(" ")}`, { input: text, stdio: ["pipe", "ignore", "ignore"], timeout: 2000 });
      }
      return true;
    } catch {
      // Thử lệnh tiếp theo.
    }
  }
  return false;
}

// ============================================================================
// OSC52 clipboard (terminal-based read/write)
// ============================================================================

const OSC = "\x1b]";
const BEL = "\x07";

/** Thời gian chờ phản hồi OSC52 đọc clipboard (ms). */
const OSC52_READ_TIMEOUT_MS = 2000;

/** Mã hóa text thành chuỗi OSC52 ghi clipboard (pure function, testable). */
export function osc52Encode(text: string): string {
  const base64 = Buffer.from(text, "utf8").toString("base64");
  return `${OSC}52;;${base64}${BEL}`;
}

/** Giải mã phản hồi OSC52 đọc clipboard từ terminal (pure function, testable). */
export function osc52Decode(response: string): string | undefined {
  // eslint-disable-next-line no-control-regex
  const match = response.match(/\x1b\]52;;([A-Za-z0-9+/=]+)(?:\x07|\x1b\\)/);
  if (!match) return undefined;
  try {
    return Buffer.from(match[1], "base64").toString("utf8");
  } catch {
    return undefined;
  }
}

/** Ghi text vào clipboard qua OSC52 escape sequence (stdout). Trả về true nếu đã ghi. */
export function writeClipboardTextOSC52(text: string): boolean {
  try {
    process.stdout.write(osc52Encode(text));
    return true;
  } catch {
    return false;
  }
}

/** Đọc text từ clipboard qua OSC52 (gửi request đọc, đọc phản hồi từ stdin). */
export async function readClipboardTextOSC52(): Promise<string | undefined> {
  process.stdout.write(`${OSC}52;?${BEL}`);
  return new Promise((resolve) => {
    let data = "";
    const onData = (chunk: Buffer | string): void => {
      data += typeof chunk === "string" ? chunk : chunk.toString();
    };
    const onEnd = (): void => {
      process.stdin.removeListener("data", onData);
      process.stdin.removeListener("end", onEnd);
      resolve(osc52Decode(data));
    };
    process.stdin.on("data", onData);
    process.stdin.once("end", onEnd);
    setTimeout(() => {
      process.stdin.removeListener("data", onData);
      process.stdin.removeListener("end", onEnd);
      resolve(undefined);
    }, OSC52_READ_TIMEOUT_MS);
  });
}

export { readClipboardImage, detectImageMimeType, extensionForImageMimeType, type ClipboardImageResult } from "./clipboard-image.js";
