// UndoStack - ngăn hoàn tác theo snapshot
// Bắt chước nguyên tắc pi-tui undo-stack.ts:
//   - push nhận bản sao sâu của trạng thái
//   - pop trả về snapshot mới nhất và tách khỏi ngăn
//   - clear làm rỗng
// Port sang TSX riêng, khon copy code truc iep.

/** F-30: giới hạn số snapshot giữ trong ngăn — push không giới hạn làm
 *  bộ nhớ tăng vô hạn với phiên dài (mỗi snapshot là structuredClone của
 *  trạng thái editor). 100 bước hoàn tác đủ cho UX; bộ nhớ có chặn. */
const MAX_UNDO_SNAPSHOTS = 100;

export class UndoStack<S> {
  private stack: S[] = [];

  push(state: S): void {
    this.stack.push(structuredClone(state));
    // Vượt cap ⇒ bỏ snapshot cổ nhất (FIFO eviction của ngăn undo).
    if (this.stack.length > MAX_UNDO_SNAPSHOTS) {
      this.stack.shift();
    }
  }

  pop(): S | undefined {
    return this.stack.pop();
  }

  clear(): void {
    this.stack.length = 0;
  }

  get length(): number {
    return this.stack.length;
  }
}
