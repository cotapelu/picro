/**
 * Làm sạch chuỗi bằng cách thay thế các mã surrogate UTF-16 không cặp 
 * bằng ký tự thay thế Unicode (U+FFFD).
 * Các ký tự BMP (như emoji) có cặp surrogate hợp lệ sẽ được giữ lại.
 */

// UTF-16 surrogate ranges
const HIGH_SURROGATE_LOW = 0xD800;
const HIGH_SURROGATE_HIGH = 0xDBFF;
const LOW_SURROGATE_LOW = 0xDC00;
const LOW_SURROGATE_HIGH = 0xDFFF;

export function sanitizeSurrogates(input: string): string {
  if (typeof input !== 'string') return '';

  const output: string[] = [];
  let i = 0;

  while (i < input.length) {
    const charCode = input.charCodeAt(i);

    // High surrogate (U+D800 đến U+DBFF)
    if (charCode >= HIGH_SURROGATE_LOW && charCode <= HIGH_SURROGATE_HIGH) {
      // Kiểm tra ký tự tiếp theo có phải low surrogate không
      if (i + 1 < input.length) {
        const nextCode = input.charCodeAt(i + 1);
        if (nextCode >= LOW_SURROGATE_LOW && nextCode <= LOW_SURROGATE_HIGH) {
          // Cặp hợp lệ: giữ cả hai ký tự
          const first = input[i];
          const second = input[i + 1];
          if (first !== undefined && second !== undefined) output.push(first, second);
          i += 2;
          continue;
        }
      }
      // High surrogate không cặp: thay thế bằng U+FFFD
      output.push('\uFFFD');
      i += 1;
    } 
    // Low surrogate (U+DC00 đến U+DFFF)
    else if (charCode >= LOW_SURROGATE_LOW && charCode <= LOW_SURROGATE_HIGH) {
      // Low surrogate không cặp: thay thế bằng U+FFFD
      output.push('\uFFFD');
      i += 1;
    } 
    // Ký tự thường: giữ lại
    else {
      const ch = input[i];
      if (ch !== undefined) output.push(ch);
      i += 1;
    }
  }

  return output.join('');
}
