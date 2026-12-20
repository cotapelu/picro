// FormatCwd - rút gọn đường dẫn thư mục cho thanh trạng thái
 // Bắt chước nguyên tắc pi-mono footer.ts formatCwdForFooter():
 //   - Thay thư mục nhà bằng "~"
 //   - Giữ nguyên đường dẫn nằm ngoài thư mục nhà
 // Port sang Ink TSX, khong copy code truc iep.

/**
 * Các thao tác đường dẫn cần thiết, được inject để file này giữ được "thuần"
 * (không phụ thuộc module path của runtime) và Web UI có thể dùng được.
 * Node truyền namespace path của nó; Web có thể tự cung cấp bộ tương thích.
 */
export interface FormatCwdPathOps {
  resolve(p: string): string;
  relative(from: string, to: string): string;
  sep: string;
  isAbsolute(p: string): boolean;
}

export function formatCwdForFooter(
  cwd: string,
  home: string | undefined,
  path: FormatCwdPathOps,
): string {
  if (home === undefined || home === null || home === "") return cwd;

  const resolvedCwd = path.resolve(cwd);
  const resolvedHome = path.resolve(home);
  const relativeToHome = path.relative(resolvedHome, resolvedCwd);
  const isInsideHome =
    relativeToHome === "" ||
    (relativeToHome !== ".." && !relativeToHome.startsWith(`..${path.sep}`) && !path.isAbsolute(relativeToHome));

  if (!isInsideHome) return cwd;
  return relativeToHome === "" ? "~" : `~${path.sep}${relativeToHome}`;
}