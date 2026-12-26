# Báo cáo lỗi TypeScript — picro

## Tổng quan

Lệnh `npx tsc --noEmit` (hoặc `npm run type`) báo lỗi trong hai nhóm file:

1. `src/agent/agent.ts` — lỗi cũ, không liên quan đến thay đổi gần đây
2. `src/llm/providers/openai-compatible.ts` — lỗi do kiểu dữ liệu không đúng sau khi refactor

---

## 1. Lỗi trong `src/agent/agent.ts`

| Dòng | Lỗi | Nguyên nhân |
|------|-----|-------------|
| 263-290 | `'result' is of type 'unknown'` | Biến `result` được gán từ một hàm có kiểu trả về `unknown` nhưng không được refine kiểu trước khi truy cập thuộc tính |

**Nguyên nhân gốc:** Một hàm trả về `Promise<unknown>` hoặc `unknown` mà code gọi `.then()` hoặc truy cập thuộc tính trực tiếp mà không kiểm tra kiểu trước.

**Cách sửa:** Thêm type guard hoặc type assertion hợp lệ trước khi truy cập thuộc tính của `result`.

---

## 2. Lỗi trong `src/llm/providers/openai-compatible.ts`

### 2.1 `ToolCallState` không tìm thấy (dòng 42)

```
error TS2304: Cannot find name 'ToolCallState'.
```

**Nguyên nhân:** Interface `ToolCallState` được định nghĩa trong `src/llm/providers/openai-compatible-types.ts` nhưng **không được export** hoặc **không được import** vào `openai-compatible.ts`.

**Cách sửa:**
- Thêm `export` trước `interface ToolCallState` trong `openai-compatible-types.ts`
- Hoặc import từ file types tương ứng trong `openai-compatible.ts`

---

### 2.2 `Property 'trim' does not exist on type 'never'` (dòng 85)

```
error TS2339: Property 'trim' does not exist on type 'never'.
```

**Nguyên nhân:** Biến `adjustedCtx.systemPrompt` được deduce kiểu là `never` (hoặc `never[]`) do TypeScript không suy luận đúng kiểu từ `truncateContext()`. Hàm `truncateContext()` trả về kiểu `unknown` hoặc `any`, làm TypeScript không thể suy luận đúng kiểu của `systemPrompt`.

**Cách sửa:** Thêm type assertion rõ ràng:
```typescript
const systemPrompt = (adjustedCtx.systemPrompt as string | undefined);
if (!systemPrompt) return undefined;
```

---

### 2.3 `adjustedCtx` is of type 'unknown' (dòng 110, 112)

```
error TS18046: 'adjustedCtx' is of type 'unknown'.
```

**Nguyên nhân:** Hàm `truncateContext()` trả về kiểu `unknown`. Code tiếp theo truy cập `adjustedCtx.systemPrompt`, `adjustedCtx.tools` mà không kiểm tra kiểu trước.

**Cách sửa:** Thêm type guard trước khi truy cập:
```typescript
const adjustedCtx = truncateContext(context, model.contextWindow, maxTokensToUse) as { systemPrompt?: string; messages: Message[]; tools?: unknown[] };
```

---

### 2.4 `msg` is of type 'unknown' (dòng 121-124, 138-141, 174-175, 184, 186)

```
error TS18046: 'msg' is of type 'unknown'.
```

**Nguyên nhân:** Vòng lặp `for (const msg of messages)` khi `messages` có kiểu `unknown[]` hoặc `any[]`. TypeScript không biết kiểu của từng phần tử.

**Cách sửa:** Thêm type annotation cho `messages` trước khi lặp:
```typescript
const messages: Message[] = transformMessages(...) as Message[];
for (const msg of messages) { ... }
```

---

### 2.5 Parameter 'b' implicitly has an 'any' type (dòng 124, 143, 145, 148, 150, 153, 176, 177)

```
error TS7006: Parameter 'b' implicitly has an 'any' type.
```

**Nguyên nhân:** Hàm `.map((b) => ...)` có tham số `b` không có kiểu rõ ràng vì mảng chứa `unknown[]`.

**Cách sửa:** Thêm type annotation rõ ràng:
```typescript
messages.map((b: unknown) => { ... })
```

Hoặc tốt hơn: định nghĩa interface cho message block và dùng kiểu cụ thể.

---

### 2.6 Parameter 'tc' implicitly has an 'any' type (dòng 155)

```
error TS7006: Parameter 'tc' implicitly has an 'any' type.
```

**Nguyên nhân:** Giống lỗi trên, parameter `tc` trong `.map()` không có kiểu.

**Cách sửa:** Thêm type annotation:
```typescript
toolCallBlocks.map((tc: unknown) => { ... })
```

---

## 3. Danh sách công việc ưu tiên

| STT | File | Việc cần làm | Độ ưu tiên |
|-----|------|-------------|------------|
| 1 | `src/llm/providers/openai-compatible-types.ts` | Export `ToolCallState` interface | Cao |
| 2 | `src/llm/providers/openai-compatible.ts` | Import `ToolCallState` từ types file | Cao |
| 3 | `src/llm/providers/openai-compatible.ts` | Thêm type annotation cho `adjustedCtx` | Cao |
| 4 | `src/llm/providers/openai-compatible.ts` | Thêm type annotation cho `msg` trong các vòng lặp | Cao |
| 5 | `src/llm/providers/openai-compatible.ts` | Thêm type annotation cho tham số `b`, `tc` trong `.map()` | Cao |
| 6 | `src/agent/agent.ts` | Sửa lỗi `result` is of type 'unknown' | Trung bình |

---

## 4. Cách kiểm tra sau khi sửa

```bash
# Kiểm tra TypeScript
npm run type

# Hoặc chạy trực tiếp tsc
npx tsc --noEmit
```

Nếu không còn lỗi nào trong danh sách trên, nghĩa là code đã pass type checking.

---

## 5. Lưu ý quan trọng

- **Không dùng `any`** — theo AGENTS.md, mọi biến phải có kiểu rõ ràng
- **Không dùng `null`** — dùng `undefined` thay thế
- **Không dùng `throw`** cho lỗi recoverable — dùng `Result<T, E>` discriminated union
- **Hàm ≤ 50 dòng**, nesting ≤ 3 cấp
- **Bắt buộc `AbortSignal`** trên tất cả async I/O