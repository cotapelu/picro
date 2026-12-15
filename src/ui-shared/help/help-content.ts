// help-content — nội dung trợ giúp dùng CHUNG cho cả 2 UI (Ink HelpBody + Web HelpOverlay).
// Dữ liệu thuần — không phụ thuộc React/Ink.

export interface HelpEntry {
  command: string;
  description: string;
}

export const HELP_COMMANDS: HelpEntry[] = [
  { command: "/help", description: "hiện trợ giúp này" },
  { command: "/model [provider/id]", description: "đổi mô hình" },
  { command: "/thinking [mức]", description: "đổi cấp độ suy nghĩ" },
  { command: "/compact [ngữ cảnh]", description: "nén ngữ cảnh ngay" },
  { command: "/sessions [id]", description: "liệt kê / chuyển phiên" },
  { command: "/new", description: "tạo phiên mới" },
  { command: "/resume", description: "mở lại phiên cũ" },
  { command: "/copy [all]", description: "chép hội thoại" },
  { command: "/theme [tên]", description: "đổi chủ đề" },
  { command: "/settings", description: "bảng cài đặt" },
  { command: "/quit", description: "thoát" },
];

export const HELP_KEYS: HelpEntry[] = [
  { command: "Enter", description: "gửi tin nhắn" },
  { command: "Shift+Enter", description: "xuống dòng" },
  { command: "Ctrl+C", description: "xóa ô nhập (2 lần: thoát)" },
  { command: "Ctrl+D", description: "thoát khi ô nhập rỗng" },
  { command: "!", description: "chạy lệnh bash (!! loại khỏi ngữ cảnh)" },
  { command: "/", description: "lệnh slash" },
  { command: "@", description: "đính kèm file" },
];