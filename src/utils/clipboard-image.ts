/*
 * Remaining numeric literals are data (color tables, key codes, binary
 * signatures) -- not magic numbers.
 */
/* eslint-disable no-magic-numbers */
// Clipboard Image - đọc ảnh từ clipboard
// Bắt chước pi-mono utils/clipboard-image.ts
/* eslint-disable complexity */
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "fs";
import { tmpdir, platform } from "os";
import { join } from "path";
import { spawnSync } from "child_process";
export interface ClipboardImageResult {
  /** Base64 encoded image data */
  data: string;
  /** MIME type (image/png, image/jpeg, etc.) */
  mimeType: string;
  /** File extension */
  extension: string;
}
/** Đọc file ảnh đã ghi ra `${tempFile}.${ext}` và base64. */
function readImageFile(tempFile: string, ext: string): ClipboardImageResult | undefined {
  const filePath = `${tempFile}.${ext}`;
  try {
    const data = readFileSync(filePath).toString("base64");
    const mimeType = ext === "png" ? "image/png" : ext === "jpg" || ext === "jpeg" ? "image/jpeg" : `image/${ext}`;
    return { data, mimeType, extension: ext };
  } catch {
    return undefined;
  }
}

/** Linux: thử wl-paste (Wayland) rồi xclip (X11), ưu tiên PNG rồi JPEG. */
function readLinuxImage(tempFile: string): ClipboardImageResult | undefined {
  let result = spawnSync("wl-paste", ["-t", "image/png"], { encoding: "buffer" });
  if (result.status === 0 && result.stdout !== null && result.stdout !== undefined && result.stdout.length > 0) {
    return writeAndReadImage(tempFile, "png", result.stdout);
  }
  result = spawnSync("xclip", ["-selection", "clipboard", "-t", "image/png", "-o"], { encoding: "buffer" });
  if (result.status === 0 && result.stdout !== null && result.stdout !== undefined && result.stdout.length > 0) {
    return writeAndReadImage(tempFile, "png", result.stdout);
  }
  result = spawnSync("wl-paste", ["-t", "image/jpeg"], { encoding: "buffer" });
  if (result.status === 0 && result.stdout !== null && result.stdout !== undefined && result.stdout.length > 0) {
    return writeAndReadImage(tempFile, "jpeg", result.stdout);
  }
  result = spawnSync("xclip", ["-selection", "clipboard", "-t", "image/jpeg", "-o"], { encoding: "buffer" });
  if (result.status === 0 && result.stdout !== null && result.stdout !== undefined && result.stdout.length > 0) {
    return writeAndReadImage(tempFile, "jpeg", result.stdout);
  }
  return undefined;
}

/** Viết buffer xuống `${tempFile}.${ext}` rồi đọc lại base64. */
function writeAndReadImage(tempFile: string, ext: "png" | "jpeg", source: Buffer): ClipboardImageResult | undefined {
  try {
    // JPEG clipboard data is written to `.jpg` (matches the original behavior).
    const filePath = `${tempFile}.${ext === "png" ? "png" : "jpg"}`;
    writeFileSync(filePath, source);
    const data = readFileSync(filePath).toString("base64");
    const mimeType = ext === "png" ? "image/png" : "image/jpeg";
    return { data, mimeType, extension: ext };
  } catch {
    return undefined;
  }
}

/** Script AppleScript để ghi clipboard PNG vào file. */
function buildMacOsScript(tempFile: string): string {
  return `
    tell application "System Events"
      try
        set theData to the clipboard as «class PNGf»
        set filePath to POSIX file "${tempFile}.png"
        set fileRef to open for access filePath with write permission
        set eof of fileRef to 0
        write theData to fileRef
        close access fileRef
        return "png"
      on error
        return "none"
      end try
    end tell
  `;
}

/** Script PowerShell để đọc clipboard Bitmap/FileDrop. */
function buildWindowsScript(): string {
  return `
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing
    $tmp = $env:PICLIP_TEMP_FILE
    $clipboard = [System.Windows.Forms.Clipboard]::GetDataObject()
    if ($clipboard.GetDataPresent('Bitmap')) {
      $image = $clipboard.GetData('Bitmap')
      $image.Save("$tmp.png", [System.Drawing.Imaging.ImageFormat]::Png)
      Write-Output "png"
    } elseif ($clipboard.GetDataPresent('FileDrop')) {
      $files = $clipboard.GetData('FileDrop')
      if ($files.Length -gt 0) {
        $file = $files[0]
        $ext = [IO.Path]::GetExtension($file).TrimStart('.')
        if ($ext -match '^[A-Za-z0-9]{1,10}$') {
          Copy-Item -LiteralPath $file -Destination "$tmp.$ext" -Force
          Write-Output $ext
        }
      }
    }
  `;
}

/** Thử đọc ảnh từ clipboard; undefined nếu không có ảnh. */
export async function readClipboardImage(): Promise<ClipboardImageResult | undefined> {
  const tempDir = mkdtempSync(join(tmpdir(), "pi-clipboard-"));
  const tempFile = join(tempDir, "clipboard");
  try {
    if (platform() === "darwin") {
      // macOS: osascript ghi dữ liệu ảnh clipboard TRỰC TIẾP vào file — F-20
      // (AUDIT.md): bỏ hoàn toàn `do shell script` + không nội suy nội dung
      // clipboard vào chuỗi lệnh (bản cũ `echo " & (theClipboard as string) & "`
      // cho phép injection qua $(...)/quote trong dữ liệu clipboard). Đường dẫn
      // tempFile an toàn: do mkdtempSync sinh ra (chữ cái + số + dấu phân cách).
      const script = buildMacOsScript(tempFile);
      const result = spawnSync("osascript", ["-e", script], { encoding: "utf-8" });
      const mimeType = result.stdout?.trim() ?? "";
      if (mimeType === "png" || mimeType === "jpg") {
        const ext = mimeType === "png" ? "png" : "jpeg";
        return readImageFile(tempFile, ext);
      }
    } else if (platform() === "win32") {
      // Windows: PowerShell — F-20 (AUDIT.md): đường dẫn temp đi qua env var
      // (không nội suy vào text script), $ext lấy từ TÊN FILE TRÊN CLIPBOARD
      // (attacker-controlled) được validate regex chặt trước khi dùng, và
      // Copy-Item dùng -LiteralPath (bản cũ nội suy '$ext' vào trong quote
      // đơn → quote-breakout thực thi lệnh).
      const script = buildWindowsScript();
      const result = spawnSync("powershell", ["-NoProfile", "-Command", script], {
        encoding: "utf-8",
        env: { ...process.env, PICLIP_TEMP_FILE: tempFile },
      });
      // stdout là external input (dù do script mình in): validate lại ext
      // trước khi ghép vào đường dẫn đọc file — chặn path traversal.
      const rawExt = (result.stdout ?? "").trim().toLowerCase();
      const ext = /^[a-z0-9]{1,10}$/.test(rawExt) ? rawExt : "";
      if (ext) {
        return readImageFile(tempFile, ext);
      }
    } else {
      return readLinuxImage(tempFile);
    }
    return undefined;
  } finally {
    // Cleanup temp dir
    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }
  }
}
/** Kiểm tra xem clipboard có chứa ảnh không. */
export function hasClipboardImage(): boolean {
  // This is a synchronous check - just try to read
  // In practice, you'd want an async version
  return false;
}
/** Độ dài tối thiểu để nhận diện magic bytes của các định dạng ảnh. */
const MIN_IMAGE_HEADER_BYTES = 12;

/** Magic bytes nổi tiếng cho từng định dạng ảnh. */
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47] as const;
const JPEG_MAGIC = [0xff, 0xd8] as const;
const GIF_MAGIC = [0x47, 0x49, 0x46] as const;
const WEBP_MAGIC = [0x52, 0x49, 0x46, 0x46] as const;
const BMP_MAGIC = [0x42, 0x4d] as const;

/** Kiểm tra `data` có bắt đầu bằng `magic` không. */
function hasMagicBytes(data: Buffer, magic: readonly number[]): boolean {
  return magic.every((byte, i) => data[i] === byte);
}

/** Phát hiện loại MIME của dữ liệu ảnh từ bytes. */
export function detectImageMimeType(data: Buffer): string {
  if (data.length < MIN_IMAGE_HEADER_BYTES) return "application/octet-stream";
  if (hasMagicBytes(data, PNG_MAGIC)) return "image/png";
  if (hasMagicBytes(data, JPEG_MAGIC)) return "image/jpeg";
  if (hasMagicBytes(data, GIF_MAGIC)) return "image/gif";
  if (hasMagicBytes(data, WEBP_MAGIC)) return "image/webp";
  if (hasMagicBytes(data, BMP_MAGIC)) return "image/bmp";
  return "application/octet-stream";
}
/** Phần mở rộng file cho MIME type. */
export function extensionForImageMimeType(mimeType: string): string {
  switch (mimeType) {
    case "image/png": return "png";
    case "image/jpeg": return "jpg";
    case "image/gif": return "gif";
    case "image/webp": return "webp";
    case "image/bmp": return "bmp";
    default: return "bin";
  }
}