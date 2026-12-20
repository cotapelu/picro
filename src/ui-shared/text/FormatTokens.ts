// FormatTokens - định dạng số token cho gọn
// Bắt chước nguyên tắc pi-mono footer.ts formatTokens():
//   < 1000      -> nguyên
//   < 10000     -> 1 chữ số thập phân, ví dụ 4.5k
//   < 1e6       -> nguyên hàng nghìn, ví dụ 42k
//   < 1e7       -> 1 chữ số thập phân, ví dụ 1.5M
//   >= 1e7      -> nguyên hàng triệu
// Port sang Ink TSX, khong copy code truc tiep.

const THOUSAND = 1000;
const TEN_THOUSAND = 10000;
const MILLION = 1000000;
const TEN_MILLION = 10000000;

export function formatTokens(count: number): string {
  if (!Number.isFinite(count) || count < 0) return "0";
  if (count < THOUSAND) return count.toString();
  if (count < TEN_THOUSAND) return `${(count / THOUSAND).toFixed(1)}k`;
  if (count < MILLION) return `${Math.round(count / THOUSAND)}k`;
  if (count < TEN_MILLION) return `${(count / MILLION).toFixed(1)}M`;
  return `${Math.round(count / MILLION)}M`;
}
