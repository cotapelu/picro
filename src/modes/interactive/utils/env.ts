// EnvReader — đọc biến môi trường + thư mục làm việc MÀ KHÔNG phụ thuộc Node
// trực tiếp. Controller dùng thay cho `process.env`/`process.cwd()` để cùng mã
// nguồn chạy được trên Web (browser không có `process`): tầng UI/entry chỉ cần
// inject một impl khác; mặc định là bản Node dưới đây.

/** Nguồn đọc cấu hình môi trường + cwd (trung tính, không biết Node). */
export interface EnvReader {
  /** Giá trị biến môi trường; undefined nếu không đặt. */
  get(key: string): string | undefined;
  /** Thư mục làm việc hiện tại. */
  cwd(): string;
}

/** Impl mặc định cho Node (Ink/HTTP/test cùng tiến trình). */
export const nodeEnv: EnvReader = {
  get: (key) => process.env[key],
  cwd: () => process.cwd(),
};