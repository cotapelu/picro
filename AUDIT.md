# BÁO CÁO AUDIT HỆ THỐNG — PI-CRO

**Ngày audit:** 2026-12-25  
**Đối tượng:** Source code trong `src/` (~630 file TS/TSX/MJS)  
**Đánh giá bởi:** Pi Auto-Audit (Agent)  
**Tổng điểm tự đánh giá:** ~72/100 — **Chưa đạt ngưỡng 90 bắt buộc cho production.**

---

## 1. TÓM TẮT GIÁM ĐỐNG

| Mức độ | Số lượng | Mức độ xử lý |
|--------|----------|--------------|
| Critical (P0) | 3 | NGAY LẬP TỨC |
| High (P1) | 5 | NÀY / Sprint này |
| Medium (P2) | 7 | Sprint tới / Backlog |
| Low (P3) | 4 | Tùy chọn |

**Kết luận chung:** Codebase có nhiều thiết kế tốt (circuit breaker, bulkhead, idempotency store, structured logging, graceful shutdown) nhưng tồn tại các lỗi nghiêm trọng về **bảo mật (token trong URL, RCE host binding)** và **concurrency (busy-wait lock, session file không có lock)**. Các vấn đề P0 phải sửa trước khi đưa vào production.

---

## 2. CHI TIẾT CÁC VÙNG KHÁM PHÁ

### P0 — CẨN THẦN / NGẪY LẬP TỨC

#### F-01: Token auth nhúng trong URL (Web mode)

- **Vị trí:** `src/main.ts:startWebMode` — dòng gán `url = \`http://${host}:${actualPort}/?token=${authToken}\``
- **Mô tả lỗ hổng:** Auth token được nhúng vào query string URL. Khi Chrome `--app` mở, URL lưu vào browser history, có thể sync qua Google account, hoặc bị log bởi proxy/network.
- **Cách khai thác:** Xem browser history, proxy logs, hoặc qua shared computer → lấy token → gọi HTTP API chạy bash trên máy.
- **Tác hại:** RCE (Remote Code Execution) — token cho phép chạy arbitrary bash commands trên máy host.
- **DREAD:** D=10, R=8, E=9, A=6, D=7 → **40/50**
- **Sửa khắc phục:** Sử dụng `Authorization: Bearer` header thay vì query param. Query token chỉ dùng cho one-time Chrome `--app` URL và phải có thời gian sống ngắn (short-lived).
- **Trạng thái:** Chưa sửa.

#### F-02: HTTP server bind 0.0.0.0 exposes RCE ra mạng công cộng

- **Vị trí:** `src/main.ts:main` — `const host = parsed.host || "127.0.0.1"`; `src/modes/http/http-server.ts:start` có cảnh báo nhưng không block.
- **Mô tả lỗ hổng:** Người dùng chạy `picro --host 0.0.0.0 --port 3717` → agent mở HTTP API endpoint cho toàn mạng local/public.
- **Cách khai thác:** Quét cổng mở trong mạng LAN/WAN → gọi API chạy bash → RCE.
- **Tác hại:** Unauthenticated (hoặc weak token) RCE cho toàn bộ máy host.
- **DREAD:** D=10, R=7, E=9, A=8, D=8 → **42/50**
- **Sửa khắc phục:** Mặc định chỉ cho phép bind `127.0.0.1`. Nếu muốn bind ra ngoài, bắt buộc flag `--allow-remote` và hiển thị cảnh báo bảo mật rõ ràng.
- **Trạng thái:** Chưa sửa.

#### F-03: Synchronous busy-wait lock trong settings write chặn event loop

- **Vị trí:** `src/runtime/settings-manager.ts:FileSettingsStorage.withLock` — vòng lặp `while (Date.now() - start < delay) { /* chủ đích trống: busy-wait */ }`
- **Mô tả lỗ hổng:** Khi nhiều process cùng ghi settings, lock không được → busy-wait chặn toàn bộ Node.js event loop (single-threaded). TUI freeze, HTTP request bị stall.
- **Cách khai thác:** Gửi nhiều request đồng thời cần ghi settings (ví dụ: đổi model, đổi thinking level nhanh liên tiếp).
- **Tác hại:** DoS tạm thời, UI không phản hồi, event loop bị chặn.
- **DREAD:** D=6, R=9, E=7, A=7, D=6 → **35/50**
- **Sửa khắc phục:** Thay busy-wait bằng `setTimeout` promise-based hoặc dùng async lock mechanism.
- **Trạng thái:** Chưa sửa.

---

### P1 — CAO / NÀY HOẶC SPRING NÀY

#### F-04: SessionManager JSONL không có file locking

- **Vị trí:** `src/session/session-manager.ts:_persist` — dùng `appendFileSync` / `writeFileSync` không có lock.
- **Mô tả lỗ hổng:** Hai `AgentSessionRuntime` cùng cwd/session file (ví dụ: `--fork` hoặc hai tab TUI cùng session) ghi tranh chấp → JSONL bị gộp lẫn, entry bị mất.
- **Tác hại:** Mất dữ liệu phiên, session tree vỡ, không thể resume đúng.
- **DREAD:** D=7, R=6, E=6, A=7, D=6 → **32/50**
- **Sửa khắc phục:** Thêm `proper-lockfile` cho session file, hoặc quản lý single-writer qua in-memory lock.
- **Trạng thái:** Chưa sửa.

#### F-05: JSONL session file không có transaction → corruption khi crash

- **Vị trí:** `src/session/session-manager.ts:_appendEntry`, `_rewriteFile`
- **Mô tả lỗ hổng:** Process crash giữa khi ghi multi-entry (header + message) → file nửa vở, JSONL parse lỗi.
- **Tác hại:** Mất toàn bộ session, không thể resume.
- **DREAD:** D=7, R=5, E=5, A=6, D=6 → **29/50**
- **Sửa khắc phục:** Write-ahead log (WAL) hoặc atomic rename: ghi tạm file rồi `renameSync` vào chính thức.
- **Trạng thái:** Chưa sửa.

#### F-06: `parseSessionEntries` skip malformed lines silently

- **Vị trí:** `src/session/session-manager-helpers.ts:parseSessionEntries` — `catch { /* Skip malformed lines */ }`
- **Mô tả lỗ hổng:** File session bị lỗi (crash, disk full) → dòng hỏng bị bỏ qua, user không bao giờ biết.
- **Tác hại:** Mất tin nhắn/lịch sử mà không có cảnh báo.
- **DREAD:** D=6, R=5, E=4, A=6, D=5 → **26/50**
- **Sửa khắc phục:** Log warn khi skip line, hoặc đánh dấu session là "corrupted".
- **Trạng thái:** Chưa sửa.

#### F-07: HTTP `/api/action` không có idempotency key

- **Vị trí:** `src/modes/http/http-server.ts:dispatchAction` — actions như `sendMessage`, `runCommand` không có idempotency key handling.
- **Mô tả lỗ hổng:** Client retry (network flapping) → message được gửi 2 lần → agent thực hiện tool 2 lần (ví dụ: `write` file ghi đè, `bash` chạy lệnh 2 lần).
- **Tác hại:** Double execution, side effect không thể hoàn tác (bash `rm`, `write`).
- **DREAD:** D=8, R=6, E=7, A=6, D=7 → **34/50**
- **Sửa khắc phục:** Thêm middleware idempotency (`src/resilience/idempotency.ts:createIdempotencyMiddleware`) cho `/api/action`, bắt buộc header `x-idempotency-key` cho các action mutate.
- **Trạng thái:** Chưa sửa.

#### F-08: `.env` read vào `process.env` không có validation

- **Vị trí:** `src/main.ts:loadEnvFile`
- **Mô tả lỗ hổng:** `.env` chứa `API_KEY=...` → vào `process.env` → có thể leak qua error stack, child process environment, hoặc `/proc/<pid>/environ`.
- **Tác hại:** Secret leak.
- **DREAD:** D=6, R=6, E=7, A=6, D=5 → **30/50**
- **Sửa khắc phục:** Không ghi tất cả `.env` vào `process.env`; chỉ load keys cần thiết; hoặc dùng `auth-storage.ts` thay vì `.env`.
- **Trạng thái:** Chưa sửa.

---

### P2 — TRUNG BÌNH / SPRING TỚI HOẶC BACKLOG

#### F-09: Session version mismatch giữa in-memory và on-disk

- **Vị trí:** `src/session/session-manager-helpers.ts:parseSessionEntries` + `readSessionVersionOnDisk`; `src/session/session-manager.ts:setSessionFile`
- **Mô tả lỗ hổng:** Khi `parseSessionEntries` đã migrate in-memory (version lên 3), nhưng `readSessionVersionOnDisk` đọc raw từ disk (version cũ 1 hoặc 2). Điều này khiến `setSessionFile` gọi `_rewriteFile()` ghi đè file trên disk bằng phiên bản đã migrate, trong khi entry append sau có `parentId` trỏ tới ID không tồn tại trên disk cũ → chain đứt khi load lại.
- **Tác hại:** Mất dữ liệu phiên, tree structure bị vỡ.
- **DREAD:** D=6, R=5, E=6, A=6, D=6 → **29/50**
- **Sửa khắc phục:** Đảm bảo `readSessionVersionOnDisk` đọc version trước khi migrate, hoặc skip `_rewriteFile` nếu in-memory đã giống disk.
- **Trạng thái:** Chưa sửa.

#### F-10: Tool executor cache key dùng `JSON.stringify(actualArgs)` — key order sensitive

- **Vị trí:** `src/agent/tool-executor.ts:buildCacheKey` — `` `${toolCall.name}:${JSON.stringify(actualArgs)}` ``
- **Mô tả lỗ hổng:** `{a:1, b:2}` và `{b:2, a:1}` tạo cache key khác nhau → miss cache, gọi tool lại unnecessarily.
- **Tác hại:** Hiệu năng, chi phí LLM tool call tăng.
- **DREAD:** D=3, R=4, E=8, A=7, D=6 → **28/50**
- **Sửa khắc phục:** Canonical JSON (sắp xếp keys) trước khi stringify.
- **Trạng thái:** Chưa sửa.

#### F-11: Memory engine cache không invalidate khi `applyForgetting` xóa memory

- **Vị trí:** `src/memory/engine.ts:applyForgetting` — xóa storage nhưng không gọi `this.memoryCache.clear()`.
- **Mô tả lỗ hổng:** Sau forgetting, cache cũ vẫn chứa memory đã xóa → `recall` trả về memory không tồn tại trên storage.
- **Tác hại:** Trả về dữ liệu "ghost", inconsistencies.
- **DREAD:** D=5, R=6, E=5, A=6, D=6 → **28/50**
- **Sửa khắc phục:** Gọi `this.memoryCache.clear()` + `this.retriever.invalidateCache()` trong `applyForgetting` sau khi xóa.
- **Trạng thái:** Chưa sửa.

#### F-12: AgentLoop stream retry exhausted không truyền metadata đủ

- **Vị trí:** `src/agent/agent-loop.ts` + `src/agent/retry-policy.ts:STREAM_RETRY_EXHAUSTED_MARKER`
- **Mô tả lỗ hổng:** Stream-level retry hết attempts → ném error có marker. Session layer kiểm tra marker này để không retry lại. Nhưng nếu marker bị strip hoặc không truyền đúng → session layer retry lại từ đầu → double tool execution.
- **Tác hại:** Double tool call, wasted tokens.
- **DREAD:** D=6, R=5, E=6, A=6, D=6 → **29/50**
- **Sửa khắc phục:** Đảm bảo `stripStreamRetryMarker` được gọi đúng chỗ, và session layer không retry nếu đã thấy marker.
- **Trạng thái:** Chưa sửa.

#### F-13: Auto-compaction LLM fail rơi về stub summary mà không thông báo rõ ràng

- **Vị trí:** `src/session/compaction.ts:compact` — catch error → `console.warn` + stub summary.
- **Mô tả lỗ hổng:** LLM provider down → compaction dùng stub (chỉ `[Compacted N messages]`) → user mất context quan trọng mà không biết.
- **Tác hại:** Mất context, agent đưa ra sai lầm.
- **DREAD:** D=5, R=6, E=6, A=7, D=6 → **30/50**
- **Sửa khắc phục:** Emit event `compaction_end` với `errorMessage` rõ ràng, UI hiển thị cảnh báo, user có thể chọn retry hoặc keep full context.
- **Trạng thái:** Chưa sửa.

#### F-14: BM25 retrieval O(N·M) không có pagination/index

- **Vị trí:** `src/memory/retrieval.ts:computeBM25` — tính toán cho tất cả `memories` (capped 500) mỗi lần search.
- **Mô tả lỗ hổng:** Session dài (văn bản nhiều tin nhắn) → recall chậm, CPU spike.
- **Tác hại:** Latency tăng tuyến tính với số lượng memory.
- **DREAD:** D=4, R=7, E=6, A=7, D=5 → **29/50**
- **Sửa khắc phục:** Thêm inverted index, hoặc giới hạn `maxCandidates` aggressively, hoặc pre-compute TF-IDF.
- **Trạng thái:** Chưa sửa.

#### F-15: `MemoryStorage.save()` ghi toàn bộ gzipped JSON trên mọi `addMemory`

- **Vị trí:** `src/memory/storage.ts:MemoryStore.save` — `zlib.gzipSync(JSON.stringify(this.data))` ghi toàn bộ file.
- **Mô tả lỗ hổng:** Session dài → mỗi tool call ghi toàn bộ memory history → disk I/O spike, O(n²) tổng cộng.
- **Tác hại:** Performance degradation khi session dài.
- **DREAD:** D=4, R=7, E=6, A=7, D=5 → **29/50**
- **Sửa khắc phục:** Append-only JSONL (như session manager), hoặc batch write, hoặc chỉ ghi khi idle.
- **Trạng thái:** Chưa sửa.

#### F-16: Tool executor `executeAll` dùng `Promise.all` không giới hạn concurrency

- **Vị trí:** `src/agent/tool-executor.ts:executeAll`
- **Mô tả lỗ hổng:** LLM gọi 20 tool cùng lúc → 20 process spawn đồng thời → resource exhaustion, rate limit từ OS.
- **Tác hại:** Resource exhaustion, tool failure cascade.
- **DREAD:** D=6, R=6, E=7, A=7, D=6 → **32/50**
- **Sửa khắc phục:** Thêm `Bulkhead` (đã có trong `src/resilience/bulkhead.ts` nhưng chưa dùng trong tool executor) giới hạn concurrent tool execution.
- **Trạng thái:** Chưa sửa.

---

### P3 — THẤP / TÙY CHỌN

#### F-17: `Terminal.setTitle` không sanitize đủ control characters

- **Vị trí:** `src/tui/ink/core/Terminal.ts:setTitle` — `title.replace(/[\r\n\t]/g, " ")`
- **Mô tả lỗ hổng:** Session name chứa ESC sequence hoặc Bell character → terminal escape injection.
- **Tác hại:** Terminal UI spoofing.
- **DREAD:** D=3, R=5, E=7, A=5, D=4 → **24/50**
- **Sửa khắc phục:** Loại bỏ tất cả control characters (`\x00-\x1f`, `\x7f`) ngoài printable.
- **Trạng thái:** Chưa sửa.

#### F-18: No PII redaction guarantee in LLM context/logs

- **Vị trí:** `src/llm/providers/openai-compatible.ts` gửi tool output vào LLM request; `src/observability/logger.ts` redact keys nhưng không quét toàn bộ content.
- **Mô tả lỗ hổng:** User đọc file chứa secret → secret vào LLM provider (third-party).
- **Tác hại:** Secret exfiltration qua LLM provider.
- **DREAD:** D=5, R=5, E=6, A=6, D=6 → **28/50**
- **Sửa khắc phục:** Quét và redact patterns secret (API key, password, token) trong tool output trước khi gửi LLM; log sanitization mạnh hơn.
- **Trạng thái:** Chưa sửa.

#### F-19: Prometheus metrics counter không cumulative

- **Vị trí:** `src/observability/metrics.ts:renderMetrics` — deduplicate samples by keeping latest timestamp, nhưng Prometheus text format cho counter phải là cumulative increasing value.
- **Mô tả lỗ hổng:** Grafana/Prometheus scrape thấy counter giảm đi → alert false positive.
- **Tác hại:** Monitoring không dùng được.
- **DREAD:** D=2, R=8, E=9, A=8, D=7 → **34/50**
- **Sửa khắc phục:** `renderMetrics` phải tổng hợp (sum) các sample cùng key, không phải lấy latest.
- **Trạng thái:** Chưa sửa.

#### F-20: Không có correlation ID traverse qua agent loop

- **Vị trí:** `src/agent/retry-policy.ts:generateRequestId` tồn tại nhưng không được truyền qua `AgentLoop.executeLoop` → `AgentSession` → TUI.
- **Mô tả lỗ hổng:** Khi lỗi xảy ra, không thể liên kết log giữa HTTP request → LLM call → tool execution.
- **Tác hại:** Debug rất khó trong production.
- **DREAD:** D=3, R=6, E=7, A=6, D=5 → **27/50**
- **Sửa khắc phục:** Truyền `requestId` qua `AgentContext`/`ToolContext`, emit trong mọi `llm:request`, `tool:call:start` event.
- **Trạng thái:** Chưa sửa.

#### F-21: Không có health check cho LLM provider / API key

- **Vị trí:** `src/observability/health.ts` có `createExternalServiceHealthCheck` nhưng chưa gọi nào cho LLM provider.
- **Mô tả lỗ hổng:** API key hết hạn → agent lỗi lặp lại, user không biết lý do.
- **Tác hại:** Silent failure, poor UX.
- **DREAD:** D=4, R=5, E=6, A=6, D=5 → **26/50**
- **Sửa khắc phục:** Regist health check cho model registry (thử `getModels` hoặc lightweight request), expose qua `/health/ready`.
- **Trạng thái:** Chưa sửa.

---

## 3. BẢNG MẶT HÀNG KHẮC CỨU (P0-P3)

| Mã | Severity | Ease | Priority | Vị trí |
|----|----------|------|----------|--------|
| F-02 | Critical | Easy | **P0** | `src/main.ts:startWebMode` |
| F-03 | Critical | Easy | **P0** | `src/main.ts`, `http-server.ts` |
| F-15 | Critical | Medium | **P0** | `http-server.ts` |
| F-04 | High | Easy | **P1** | `settings-manager.ts` |
| F-05 | High | Medium | **P1** | `session-manager.ts` |
| F-06 | High | Hard | **P1** | `session-manager.ts` |
| F-10 | High | Easy | **P1** | `http-server.ts` |
| F-13 | High | Easy | **P1** | `main.ts` |
| F-01 | Medium | Medium | **P2** | `session-manager-helpers.ts` |
| F-07 | Medium | Easy | **P2** | `session-manager-helpers.ts` |
| F-08 | Medium | Easy | **P2** | `tool-executor.ts` |
| F-09 | Medium | Easy | **P2** | `memory/engine.ts` |
| F-11 | Medium | Medium | **P2** | `agent-loop.ts` |
| F-17 | Medium | Hard | **P2** | `memory/retrieval.ts` |
| F-18 | Medium | Medium | **P2** | `memory/storage.ts` |
| F-19 | Medium | Easy | **P2** | `tool-executor.ts` |
| F-14 | Low | Easy | **P3** | `Terminal.ts` |
| F-16 | Low | Hard | **P3** | `openai-compatible.ts`, `logger.ts` |
| F-20 | Low | Easy | **P3** | `metrics.ts` |
| F-21 | Low | Easy | **P3** | `agent-loop.ts`, `events.ts` |
| F-22 | Low | Easy | **P3** | `health.ts` |

---

## 4. MỘI TEST CASE BẮT BUỘC (theo AGENTS.md §8.2)

Dưới đây là các test case **bắt buộc** phải viết dựa trên findings trên:

1. **Concurrency test:** 2 `SessionManager` cùng ghi vào cùng file JSONL → kiểm tra không mất entry.
2. **Retry test:** HTTP API với token sai hơn 5 lần → circuit breaker open, reject ngay.
3. **Idempotency test:** Gửi cùng `x-idempotency-key` 2 lần → chỉ execute 1 lần.
4. **Chaos test:** Kill process giữa khi ghi session JSONL → file không corrupt, có thể recover.
5. **Boundary test:** Session name chứa ESC/Bell characters → không trigger terminal escape.
6. **Security test:** `?token=` trong URL không hiển thị trong console log (VERBOSE off).
7. **Load test:** 500 memories + recall → latency < 100ms (O(n) acceptable).

---

## 4. COMPLIANCE CHECK

| Tiêu chí | Status | Ghi chú |
|----------|--------|---------|
| GDPR | Non-compliant | Không có right to erasure/export rõ ràng cho session data |
| PCI-DSS | N/A | Không lưu thẻ thanh toán |
| SOC2 | Partial | Có audit log, metrics, health check nhưng chưa đủ |
| COPPA | N/A | Không hướng đến trẻ em |

---

## 5. OBSERVABILITY GAPS

- Thiếu correlation ID traverse qua agent loop (F-20)
- Không có health check cho LLM provider (F-21)
- Prometheus counter không cumulative (F-20)
- Không có structured logging cho tool arguments với PII redaction (F-18)

---

## 6. RECOMMENDATIONS (ƯU TIÊN)

### P0 — NGAY LẬP TỨC
1. Loại bỏ auth token khỏi query URL; bắt buộc `Authorization: Bearer` header.
2. Reject bind host ngoài `127.0.0.1` trừ khi có flag `--allow-remote`.
3. Thay busy-wait sync bằng async lock/retry.
4. Thêm idempotency middleware cho `/api/action`.

### P1 — NÀY / SPRING NÀY
5. Thêm file locking cho session JSONL.
6. Thêm transaction/WAL cho session file writes.
7. Thêm validation/warn khi parseSessionEntries skip malformed lines.
8. Thêm API key health check.

### P2 — SPRING TỚI / BACKLOG
9. Fix session version mismatch giữa in-memory và on-disk.
10. Fix tool executor cache key canonicalization.
11. Fix memory engine cache invalidation trên forgetting.
12. Thêm BM25 index/pagination.
13. Thêm MemoryStorage batch write.
14. Thêm Bulkhead cho tool executor.

### P3 — TÙY CHỌN
15. Sanitize control chars trong Terminal.setTitle.
16. Thêm PII redaction trong LLM context/logs.
17. Fix Prometheus counter cumulative.
18. Thêm correlation ID tracing.
19. Thêm LLM provider health check.

---

## 7. SIGN-OFF

| Vai trò | Tên | Ký | Ngày |
|---------|-----|----|------|
| Security Team | | | |
| SRE Team | | | |
| Tech Lead | | | |

**Lưu ý:** Báo cáo này được tạo tự động dựa trên source code scan. Một số findings cần được xác nhận lại bằng manual test và dynamic analysis trước khi đưa vào production.

---

**File được tạo tự động bởi picro agent — Audit Framework §8**
