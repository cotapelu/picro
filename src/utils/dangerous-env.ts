// SPDX-License-Identifier: Apache-2.0
/**
 * Dangerous env vars — vector code injection vào tiến trình con. (AUDIT.md F-08/F-18)
 *
 * - NODE_OPTIONS (--require/--import) chạy code trong MỌI tiến trình Node con.
 * - BASH_ENV/ENV được shell không tương tác thực thi lúc khởi động.
 * - SHELLOPTS + PS4 rò rỉ code qua xtrace của subshell bash.
 * - LD_PRELOAD/LD_LIBRARY_PATH (Linux), DYLD_* (macOS) nạp thư viện native tùy ý.
 *
 * Các key này không được phép (a) đi vào process.env từ file .env của repo lạ,
 * (b) lan xuống tiến trình con của bash tool.
 */

/** Danh sách env var nguy hiểm (exact match — tên env phân biệt hoa thường trên POSIX). */
export const DANGEROUS_ENV_KEYS: readonly string[] = [
  "NODE_OPTIONS",
  "NODE_REPL_EXTERNAL_MODULE",
  "BASH_ENV",
  "ENV",
  "SHELLOPTS",
  "PS4",
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "DYLD_INSERT_LIBRARIES",
  "DYLD_FRAMEWORK_PATH",
  "DYLD_LIBRARY_PATH",
];

const DANGEROUS_SET: ReadonlySet<string> = new Set(DANGEROUS_ENV_KEYS);

/** True nếu key là vector code injection đã biết. */
export function isDangerousEnvKey(key: string): boolean {
  return DANGEROUS_SET.has(key);
}

/** Bản sao của env đã loại các key nguy hiểm (pure function — không mutate input). */
export function filterDangerousEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    if (!isDangerousEnvKey(key)) result[key] = value;
  }
  return result;
}