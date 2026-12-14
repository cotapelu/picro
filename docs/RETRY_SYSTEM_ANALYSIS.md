# Phân tích Retry — dựa trên code thực tế (không phỏng đoán)

Scope: `retry-policy.ts` + mọi call site (agent-loop, agent.ts, agent-session, tool-executor).
Ngày: 2025.

## 1. Thực tế hệ thống có 4 đường retry, không phải 1

| Layer | File:line | Cơ chế | Metrics | Circuit breaker |
|---|---|---|---|---|
| L1. Non-stream complete | `agent/agent.ts:213` `_callWithRetry` | loop, `retryDelayFor` | ❌ không | ❌ không |
| L2. Stream (trước khi yield token đầu) | `agent/agent-loop.ts:603-760` | loop riêng, `retryDelayFor`, emit `auto_retry_start` | ✅ | ❌ không |
| L3. Session (sau `agent:end`, resume) | `session/agent-session.ts:1910` `_handleRetryableError` | delay + `agent.resume()` | ✅ | ✅ |
| L4. Tool calls | `agent/tool-executor.ts:126` | đệ quy, jitter riêng | ❌ | ❌ |
| Dead code | `retry-policy.ts:358` `executeWithRetry` | full impl + `IdempotencyKey` của tôi tưởng tượng | — | — | 0 call site |

Cùng 1 file `retry-policy.ts` được đọc như "hệ thống retry", nhưng production flow thật nằm ở L1/L2/L3/L4, mỗi cái tự cài backoff riêng, mỗi cái default khác nhau:
- Agent default: `maxRetries=5` (`agent/types.ts:611`, `DEFAULT_MAX_RETRIES=5`)
- Session settings default: `maxRetries=3` (`settings-manager.ts:758`)
- Tool default: `toolMaxRetries` riêng

→ Cùng một lỗi 429 có thể ăn tới 5 (stream) + 3 (session) attempts, tuỳ đường đi.

## 2. Cơ chế chống double-retry: string marker mong manh

`agent-loop.ts:739` gắn magic string `"[STREAM_RETRY_EXHAUSTED] ..."` vào errorMessage khi stream retry hết. `agent-session.ts:1865` check `startsWith("[STREAM_RETRY_EXHAUSTED]")` để quyết định có retry ở session layer nữa không.

- Hoạt động, nhưng là **string coupling** giữa 2 layer ở 2 file khác nhau. Đổi message là vỡ âm thầm.
- Marker do stream layer gắn ở **mọi** nhánh catch không retry được (kể cả bị abort) — semantic sai: "exhausted" và "aborted, chưa thử lần nào" đều dùng chung prefix.
- Circuit breaker chỉ tồn tại ở L3 — layer mà trong luồng stream thông thường gần như không bao giờ chạy tới (vì L2 đã mark exhausted → L3 bỏ qua). Nghĩa là **circuit breaker thực tế không bảo vệ stream path**, trong khi stream path mới là path chính.

## 3. Kiểm chứng lại các "lỗi" trong phân tích trước — cái nào đúng, cái nào sai

| # | Phân tích trước nói | Thực tế trong code | Verdict |
|---|---|---|---|
| 1 | "Jitter sai, phải full-jitter" | `1 - f + rand*2f` với f=0.5 → [0.5, 1.5] — đây là *equal jitter*, một lựa chọn hợp lệ (AWS). Full jitter chỉ là lựa chọn khác | ❌ Không phải bug, chỉ là khác biệt |
| 2 | "Thiếu idempotency key cho mutation" | Tool path **đã có** idempotency dedup (`tool-executor.ts:316,446`). LLM completion retry là side-effect-free | ❌ Không cần cho LLM call |
| 3 | "Half-open đếm sai success" | Đúng là đếm mọi success trong half-open, không phải chỉ "test request" | ⚠️ Nhẹ, không phá vỡ (threshold vẫn đạt được) |
| 4 | "executeWithRetry là API chính" | **0 call site** — dead code | ✅ Đúng là dead code, xóa được |
| 5 | "maxRetries off-by-one" | `attempt <= maxRetries` → 6 attempts; comment nói rõ "5 retries after initial". Test phụ thuộc hành vi này | ⚠️ Confusing nhưng intentional |
| 6 | "executeWithRetry thiếu circuit breaker timeout per-attempt" | Path thật (L1/L2) vốn dĩ không dùng circuit breaker | ⚠️ Vấn đề thật, nhưng ở L2/L3 |
| 7 | "Prometheus 90s worst case" | L2 (stream) mới là path chính; không có per-attempt timeout, delay tối đa 30s × 5 = ~90s đúng | ✅ Đúng một phần |

## 4. Vấn đề thật (xếp theo mức độ ảnh hưởng)

1. **Ba bản cài đặt retry song song** (L1, L2, L4) với jitter/backoff khác nhau; L2 và L3 không dùng chung circuit breaker → hành vi không nhất quán, khó test, khó tune.
2. **Circuit breaker là dead code trên path chính** — chỉ L3 dùng, mà L3 bị marker chặn trong stream flow. Mua CB mà không ai dùng.
3. **Magic string marker** nối L2→L3 — dễ vỡ, semantic sai khi abort.
4. **Default không nhất quán**: agent 5 vs session 3 vs tool riêng; user không biết ai thắng (answer: tùy path).
5. **Dead code**: `executeWithRetry`, có thể `RETRY_METRIC_NAMES`, và một phần Prometheus plumbing chỉ được nuôi bởi code không ai gọi.
6. Không có **per-attempt timeout** riêng — chỉ abort toàn cục. Một request hang vô thời hạn thì retry không chạy.

## 5. Kết luận thẳng

- **Đúng/chưa?** Cơ chế lõi (backoff + cap + Retry-After + isRetryableLLMError) đúng và test có cover (agent-retry.test.ts, agent-loop.stream-retry.test.ts). Nhưng kiến trúc 4 lớp trùng lặp là thiết kế chưa chuẩn hóa.
- **Chuẩn?** Chưa. Circuit breaker décorative; retry policy không "single source of truth" trong production path.
- **Tối ưu?** Chưa. Hai lần khởi tạo jitter khác nhau, 3 cấu hình default khác nhau, stream path không bảo vệ bởi CB.
- **Khả thi?** Có, chạy ổn ở quy mô nhỏ vì 429 được retry ở L2 trước khi user thấy. Chưa scale-friendly (retry storm khi provider down toàn region — L3 resume cũng fail liên tiếp, không có CB chặn).
- **Đúng với cách LLM work?** Một phần — retry trước token đầu tiên là đúng (L2 làm đúng); không retry mid-stream là đúng; nhưng resume-sau-exhaustion (L3) với message lỗi làm input lại gần như luôn fail lại vì context không đổi.

## 6. Fix tối thiểu (theo đúng nghĩa "retry cơ mà — đừng làm phức tạp")

Không viết framework mới. Chỉ 5 việc, ~nửa ngày:

1. **Xóa** `executeWithRetry` (dead code) + `PrometheusMetrics` chỉ khi nó thật sự 0 usage sau khi dọn.
2. **Thay magic string** bằng field cấu trúc (vd. `error.retryExhausted = true` hoặc event `auto_retry_end{success:false,exhausted:true}`) — L2 set, L3 đọc.
3. **Một backoff duy nhất**: cho L4 (tool) dùng chung `retryDelayMs()` thay vì công thức riêng; xóa jitter tự chế.
4. **Gắn circuit breaker vào L2** (stream path) — chỉ cần check `checkCircuitBreaker` trước vòng retry + `recordCircuitBreakerFailure` khi hết lượt; L3 giữ nguyên.
5. **Thống nhất default**: một `DEFAULT_MAX_RETRIES` duy nhất cho mọi layer (ví dụ 3), hoặc document rõ ai thắng.

Không cần: idempotency key (đã có ở tool layer), adaptive backoff, Redis budget, distributed CB — thừa cho quy mô này.

---

## 10. Fix Status (sau khi implement — xem AGENT_METRICS Cycle 19)

1. ✅ **Xóa dead code**: `executeWithRetry`, `defaultPrometheusRetryMetrics`, `RETRY_METRIC_NAMES`.
2. ✅ **Marker thay vì magic string rải rác**: `STREAM_RETRY_EXHAUSTED_MARKER` + `with/is/stripStreamRetryMarker()` trong `retry-policy.ts`; cả `agent-loop.ts` và `agent-session.ts` dùng chung.
3. ✅ **Circuit breaker nối vào stream path (L2)**: `AgentLoop` nhận `circuitBreakerKey` (agent.ts truyền `provider:model`), có pre-flight fail-fast check + `recordCircuitBreakerFailure` mỗi lần fail retryable + `recordCircuitBreakerSuccess` khi stream thành công. Test: `src/agent/agent-loop.circuit-breaker.test.ts`.
4. ✅ **Tool executor dùng chung `retryDelayMs()`** (xóa công thức jitter tự chế, giới hạn cap 30s).
5. ✅ **Default thống nhất có chủ đích, có document**: agent-level 5 (`DEFAULT_MAX_RETRIES`), session resume 3 (`session/defaults.ts`), tool 1 (`toolMaxRetries`) — mỗi tầng một budget, đã ghi rõ trong comment; `types.ts` giữ nguyên "default 5".

Bonus tìm thêm khi sửa: **double retry** giữa `agent.ts` (`_callWithRetry` quanh `_llmStream`) và agent-loop → đã bỏ lớp trong; tối đa 6 lần thử thay vì 36.

**Còn lại (không làm, có chủ đích)**: streaming mid-stream checkpoint/resume; adaptive backoff; retry budget token-bucket — đều là over-engineering ở quy mô hiện tại.
