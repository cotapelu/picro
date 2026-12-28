// FileSystemAdapter — truy cập file/đường dẫn MÀ KHÔNG phụ thuộc Node trực tiếp.
// Controller dùng thay cho `node:fs`/`node:path`/`node:url` ở /changelog, /export
// và đường dẫn archive của /bug. File này chỉ chứa INTERFACE + impl Node mặc định
// (được phép import node vì nó là impl, không phải hợp đồng) — nên KHÔNG import
// lớp UI (Ink); tầng Web inject bộ đọc/ghi riêng (hoặc bỏ trống nếu lệnh đó tắt).

/** Tập thao tác file/đường dẫn controller thật sự cần. */
export interface FileSystemAdapter {
  /** Đọc file dạng UTF-8. */
  readFile(path: string): Promise<string>;
  /** Ghi đè file (UTF-8), tạo/thay thế. */
  writeFile(path: string, data: string): Promise<void>;
  /** Giống path.resolve: nối và chuẩn hoá thành đường dẫn tuyệt đối. */
  resolve(...parts: string[]): string;
  /** Thư mục chứa đường dẫn (path.dirname) — tùy chọn, cần cho /changelog. */
  dirname?(path: string): string;
  /** file:// URL → đường dẫn hệ thống (node:url.fileURLToPath) — cho /changelog. */
  fileUrlToPath?(url: string): string;
}

import { dirname, resolve } from "node:path";
import { fileURLToPath as fileUrlToPath } from "node:url";
import { readFile, writeFile } from "node:fs/promises";

/** Impl mặc định cho Node. */
export const nodeFs: FileSystemAdapter = {
  readFile: async (path) => readFile(path, "utf8"),
  writeFile: async (path, data) => {
    await writeFile(path, data, { encoding: 'utf8', mode: 0o600 });
  },
  resolve,
  dirname,
  fileUrlToPath,
};