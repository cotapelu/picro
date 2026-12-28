// Clipboard Image - đọc ảnh từ clipboard
// Bắt chước pi-mono utils/clipboard-image.ts
/* eslint-disable max-lines, max-lines-per-function, complexity, max-depth, max-statements, no-magic-numbers */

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

/** Thử đọc ảnh từ clipboard; undefined nếu không có ảnh. */
export async function readClipboardImage(): Promise<ClipboardImageResult | undefined> {
  // eslint-disable-next-line node/no-sync
  const tempDir = mkdtempSync(join(tmpdir(), "pi-clipboard-"));
  const tempFile = join(tempDir, "clipboard");

  try {
    if (platform() === "darwin") {
      // macOS: osascript ghi dữ liệu ảnh clipboard TRỰC TIẾP vào file — F-20
      // (AUDIT.md): bỏ hoàn toàn `do shell script` + không nội suy nội dung
      // clipboard vào chuỗi lệnh (bản cũ `echo " & (theClipboard as string) & "`
      // cho phép injection qua $(...)/quote trong dữ liệu clipboard). Đường dẫn
      // tempFile an toàn: do mkdtempSync sinh ra (chữ cái + số + dấu phân cách).
      const script = `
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
      // eslint-disable-next-line node/no-sync
      const result = spawnSync("osascript", ["-e", script], { encoding: "utf-8" });

      const mimeType = result.stdout?.trim() ?? "";
      if (mimeType === "png" || mimeType === "jpg") {
        const ext = mimeType === "png" ? "png" : "jpeg";
        const filePath = `${tempFile}.${ext}`;
        try {
          // eslint-disable-next-line node/no-sync
          const data = readFileSync(filePath).toString("base64");
          return { data, mimeType: `image/${ext}`, extension: ext };
        } catch {
          // File not found
        }
      }
    } else if (platform() === "win32") {
      // Windows: PowerShell — F-20 (AUDIT.md): đường dẫn temp đi qua env var
      // (không nội suy vào text script), $ext lấy từ TÊN FILE TRÊN CLIPBOARD
      // (attacker-controlled) được validate regex chặt trước khi dùng, và
      // Copy-Item dùng -LiteralPath (bản cũ nội suy '$ext' vào trong quote
      // đơn → quote-breakout thực thi lệnh).
      const script = `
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
      // eslint-disable-next-line node/no-sync
      const result = spawnSync("powershell", ["-NoProfile", "-Command", script], {
        encoding: "utf-8",
        env: { ...process.env, PICLIP_TEMP_FILE: tempFile },
      });

      // stdout là external input (dù do script mình in): validate lại ext
      // trước khi ghép vào đường dẫn đọc file — chặn path traversal.
      const rawExt = (result.stdout ?? "").trim().toLowerCase();
      const ext = /^[a-z0-9]{1,10}$/.test(rawExt) ? rawExt : "";
      if (ext) {
        const filePath = `${tempFile}.${ext}`;
        try {
          // eslint-disable-next-line node/no-sync
          const data = readFileSync(filePath).toString("base64");
          const mimeType = ext === "png" ? "image/png" : ext === "jpg" || ext === "jpeg" ? "image/jpeg" : `image/${ext}`;
          return { data, mimeType, extension: ext };
        } catch {
          // File not found
        }
      }
    } else {
      // Linux: try xclip or wl-paste
      // Try wl-paste first (Wayland)
      // eslint-disable-next-line node/no-sync
      let result = spawnSync("wl-paste", ["-t", "image/png"], { encoding: "buffer" });
      if (result.status === 0 && result.stdout !== null && result.stdout !== undefined && result.stdout.length > 0) {
        // eslint-disable-next-line node/no-sync
        writeFileSync(`${tempFile}.png`, result.stdout);
        // eslint-disable-next-line node/no-sync
        const data = readFileSync(`${tempFile}.png`).toString("base64");
        return { data, mimeType: "image/png", extension: "png" };
      }
      
      // Try xclip (X11)
      // eslint-disable-next-line node/no-sync
      result = spawnSync("xclip", ["-selection", "clipboard", "-t", "image/png", "-o"], { encoding: "buffer" });
      if (result.status === 0 && result.stdout !== null && result.stdout !== undefined && result.stdout.length > 0) {
        // eslint-disable-next-line node/no-sync
        writeFileSync(`${tempFile}.png`, result.stdout);
        // eslint-disable-next-line node/no-sync
        const data = readFileSync(`${tempFile}.png`).toString("base64");
        return { data, mimeType: "image/png", extension: "png" };
      }
      
      // Try JPEG
      // eslint-disable-next-line node/no-sync
      result = spawnSync("wl-paste", ["-t", "image/jpeg"], { encoding: "buffer" });
      if (result.status === 0 && result.stdout !== null && result.stdout !== undefined && result.stdout.length > 0) {
        // eslint-disable-next-line node/no-sync
        writeFileSync(`${tempFile}.jpg`, result.stdout);
        // eslint-disable-next-line node/no-sync
        const data = readFileSync(`${tempFile}.jpg`).toString("base64");
        return { data, mimeType: "image/jpeg", extension: "jpeg" };
      }
      
      // eslint-disable-next-line node/no-sync
      result = spawnSync("xclip", ["-selection", "clipboard", "-t", "image/jpeg", "-o"], { encoding: "buffer" });
      if (result.status === 0 && result.stdout !== null && result.stdout !== undefined && result.stdout.length > 0) {
        // eslint-disable-next-line node/no-sync
        writeFileSync(`${tempFile}.jpg`, result.stdout);
        // eslint-disable-next-line node/no-sync
        const data = readFileSync(`${tempFile}.jpg`).toString("base64");
        return { data, mimeType: "image/jpeg", extension: "jpeg" };
      }
    }
    return undefined;
  } finally {
    // Cleanup temp dir
    try {
      // eslint-disable-next-line node/no-sync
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

/** Phát hiện loại MIME của dữ liệu ảnh từ bytes. */
export function detectImageMimeType(data: Buffer): string {
  if (data.length < 12) return "application/octet-stream";
  
  // PNG
  if (data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) {
    return "image/png";
  }
  // JPEG
  if (data[0] === 0xff && data[1] === 0xd8) {
    return "image/jpeg";
  }
  // GIF
  if (data[0] === 0x47 && data[1] === 0x49 && data[2] === 0x46) {
    return "image/gif";
  }
  // WebP
  if (data[0] === 0x52 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x46) {
    return "image/webp";
  }
  // BMP
  if (data[0] === 0x42 && data[1] === 0x4d) {
    return "image/bmp";
  }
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