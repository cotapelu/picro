// clipToWidth — tách từ component TreeSelector.tsx (logic thuần).
// Cắt dòng theo chiều rộng hiển thị, không tính ANSI. Ủy quyền cho truncation
// nhận biết ANSI ở core để dòng đã tô màu không bị cắt quá sớm.
import { truncateToWidth } from "../../tui/ink/core/TerminalText.js";

export function clipToWidth(text: string, width: number): string {
  return truncateToWidth(text, Math.max(0, width), "", false);
}