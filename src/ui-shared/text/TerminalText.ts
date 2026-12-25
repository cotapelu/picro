// TerminalText - tiện ích đo và xử lý chuỗi terminal
// Bắt chước nguyên tắc pi-tui utils.ts:
//   - visibleWidth: đo chiều rộng hiển thị, bỏ qua escape, tính cả emoji/CJK
//   - wrapTextWithAnsi: ngắt theo từ, gi nguyên mã màu xuyên dòng
//   - truncateToWidth: cắt có dấu ba chấm, gi nguyên mã màu
//   - sliceByColumn: lất đoạn theo cột hiển thị
//   - stripTerminalSequences: bỏ toàn bộ escape
// Port sang TSX riêng, khon copy code truc tiep.
//
// Implementation tách sang các module con (terminal-shared / terminal-ansi /
// terminal-width / terminal-wrap) để mỗi file nằm dưới giới hạn lint và không
// cần eslint-disable; file này chỉ re-export public API để giữ nguyên callers.
export { visibleWidth } from "./terminal-width.js";
export { stripTerminalSequences } from "./terminal-ansi.js";
export { wrapTextWithAnsi, truncateToWidth, sliceByColumn } from "./terminal-wrap.js";
