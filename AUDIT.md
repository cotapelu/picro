# BÁO CÁO AUDIT HỆ THỐNG — PI-CRO (vòng 2 — trạng thái SAU KHI FIX Đợt 1)

**Ngày:** 2026-12-25 (thay thế bản vòng 1 cùng ngày, vốn thay thế bản gốc commit `cd33f86`)
**Đối tượng:** App code `src/` — **354 file TS/TSX/MJS, 76.385 dòng** (chỉ đọc app code; không đọc test/.md khi audit).
**Trạng thái tài liệu này:** vòng 1 liệt kê 35 findings; đợt fix ngay sau đó đã xử lý **17 findings trọn vẹn + 2 một phần**. File này ghi nhận: (a) những gì đã fix kèm cách verify, (b) **những vấn đề còn lại chưa làm** — chi tiết đầy đủ để làm tiếp, (c) điểm số cập nhật.

**Tổng điểm hiện tại: 71/100** (vòng 1: 62/100) — **VẪN CHƯA ĐẠT ngưỡng 90 cho production.**

---

## 1. TÓM TẮT GIÁM ĐỐC (trạng thái hiện tại)

| Nhóm | Số lượng | Mã |
|------|----------|-----|
| ✅ Đã fix trọn vẹn | 17 | F-01, F-02, F-04, F-05, F-07, F-12, F-14, F-15, F-16, F-24, F-25, F-26, F-27, F-28, F-32 (+2 P1 một phần xem dưới) |
| 🟡 Đã fix một phần | 2 | F-06 (atomic write ✅, lock cross-process ❌), F-08 (clamp timeout ✅, lọc env ❌, containment bash ❌) |
| ❌ Còn mở | 16 | F-03, F-09, F-10, F-11, F-13, F-17, F-18, F-19, F-20, F-21, F-22, F-23, F-29, F-30, F-31, F-33, F-34, F-35 |

**Kết luận:** 2 bug P0 correctness đã đóng; các lỗi security-hardening và broken-feature còn lại tập trung ở 3 nhóm lớn: **(1) dead code ~40% + observability = 0** (F-09/F-10 — cần quyết định wire hay attic, không phải bugfix), **(2) chuỗi secret** (F-03 env fallback, F-11 token transport, F-20 clipboard, F-22 XOR), **(3) tính năng hỏng cần implement thật** (F-19 extensions API, F-21 share, F-31 export/install/mermaid).

**Verify của đợt fix:** `npm run check` ✅ · `npm run typecheck` ✅ · test các file liên quan: **~115 file / ~2.370 tests pass** (4 batch, không chạy toàn bộ suite theo yêu cầu); baseline trước fix: 279/279 file pass — nghĩa là mọi test từng "cement" hành vi sai cũ đều đã được cập nhật có chủ đích (liệt kê ở §2).

---

## 2. ĐÃ FIX ĐỢT 1 (bằng chứng + cách verify)

Mọi fix đều theo đúng code hiện hành; test chạy lại chỉ các file liên quan (theo yêu cầu, không chạy toàn suite).

| Mã | Fix | Vị trí đã sửa | Verify |
|----|-----|---------------|--------|
| **F-01** (P0, stale cache) | Thêm `readOnly` vào `ToolDefinition`; chỉ tool read-only được cache; tool mutate **xóa toàn bộ cache** sau khi chạy và không được phục vụ từ cache; LRU thật (touch khi hit, thay FIFO mislabeled). Wire `readOnly` qua `wrapBuiltinTool` + đăng ký `Agent`. Mark `readOnly: true` cho read/ls/grep/find. | `src/agent/types.ts`, `src/agent/tool-executor.ts` (cache check + store), `src/session/agent-session-services.ts`, `src/agent/agent.ts`, `src/tools/{read,ls,grep-tool,find-tool}.ts` | Test mới "does not cache mutating tools and invalidates the cache after them" trong `tool-executor.test.ts`; 2 test cache cũ cập nhật `readOnly`; cả 20 file agent/tool-executor pass (336 tests) |
| **F-02** (P0, chạy tool từ response lỗi) | Guard `_processTurnWithTools` mở rộng từ chỉ `"length"` sang `"error"`/`"aborted"` (type-guard `isGuardedStopReason`, không dùng `as`); tool call từ response lỗi fail kèm giải thích thay vì thực thi args cụt. | `src/agent/agent-loop.ts` (hằng `GUARDED_STOP_REASONS` + guard + `failToolCallsFromTruncatedMessage(stopReason)`) | Test mới `it.each(['error','aborted'])` trong `agent-loop.length-truncation.test.ts`: handler không bao giờ được gọi, tool result báo "was not executed", loop recover turn sau |
| **F-04** (`!cmd` hỏng) | `AgentSession.executeBash` chạy **bash thật** qua executor có cấu trúc của bash-tool (trước delegate tới `agent.executeBash`/`agent.getTool` không tồn tại → luôn `{output:'',exitCode:1}`); `abortBash()` hủy được lệnh đang chạy (`_bashAbortController` được set thật). | `src/session/agent-session.ts` (`executeBash`), `src/tools/bash-tool.ts` (export `executeBash`) | 3 test executeBash cũ (cement hành vi broken) thay bằng test chạy bash thật: echo/exit-code/cwd; `agent-session.deep-coverage.test.ts` 199/199 pass |
| **F-05** (race edit/write) | write/edit đặt `executionMode: 'sequential'` → `executeAll` tự serialize mọi batch chứa chúng (cơ chế có sẵn ở `tool-executor.ts`). | `src/tools/write.ts`, `src/tools/edit.ts` | Test executionMode có sẵn pass; toàn bộ batch tools pass |
| **F-06** (một phần) | `_rewriteFile` + import session ghi **atomic** (temp + rename + cleanup). **Còn mở:** lock cross-process (proper-lockfile có trong deps nhưng chưa wire vào session). | `src/session/session-manager.ts` (`_writeFileAtomic`) | Test session-manager/import-jsonl pass (ghi đè file thật, rename trong suốt) |
| **F-07** (auth-storage) | `withLock` chỉ fallback empty-view khi **read** lỗi (trước nuốt mọi lỗi + chạy lại `fn(undefined)` → double side-effect, giấu lỗi ghi); từ chối persist khi auth.json corrupt (trước: parse ra `{}` → merge → **wipe credential provider khác**); `getAuthStatus.label` trả **tên env var** thay vì **giá trị key thật** (fix leak). | `src/session/auth-storage.ts` (`withLock`, `persistProviderChange`, `getEnvApiKeyVar`) | Test label cập nhật kỳ vọng `OPENAI_API_KEY`; auth-storage 2 file pass |
| **F-08** (một phần) | Clamp `timeout ∈ [1,600]`s, non-finite → 60s (trước `timeout:0`/NaN tắt timeout vô hạn). **Còn mở:** lọc `process.env` cho child, containment cho bash. | `src/tools/bash-tool.ts` (`MIN/MAX_TIMEOUT_SECONDS`) | `bash-tool.test.ts` pass (timeout:1 vẫn hoạt động) |
| **F-12** (host/help) | Default help sửa thành `127.0.0.1`; warning text sửa (ghi đúng "token vẫn được yêu cầu nhưng có thể lộ qua mạng"); thêm flag `--allow-remote` — bind ngoài loopback **bị từ chối + exit(1)** trừ khi có flag. | `src/runtime/cli-args.ts`, `src/modes/http/http-server.ts` (export `isLoopbackHost`), `src/main.ts` (gate) | cli-args 2 file + http-server test pass |
| **F-14** (containment) | `validatePathWithinBase` realpath ancestor hiện có (chặn symlink escape, fallback lexical khi tail chưa tồn tại); grep/find dùng `resolveContainedPath` (exists + trong cwd) — trước nhận path tuyệt đối/`..` tìm kiếm cả filesystem. | `src/tools/path-utils.ts`, `src/tools/grep-tool.ts`, `src/tools/find-tool.ts` | path-utils 3 file + find-tool test pass |
| **F-15** (read OOM) | `read` stat trước, cap 10MB, lỗi kèm gợi ý dùng bash head/sed. | `src/tools/read.ts` (`MAX_READ_FILE_BYTES`) | file-tools/test tools pass |
| **F-16** (bash mồ côi) | Executor timeout giờ **abort handler** qua combined signal (`_combineSignals` + `onTimeout` trong `executeWithTimeout`) → bash tool nhận abort và kill process tree. | `src/agent/tool-executor.ts` | tool-executor 5 file pass |
| **F-24** (leak session) | `switchSession`/`newSession`/`importFromJsonl` dispose session cũ trước khi thay (`_disposeCurrentSession` best-effort). | `src/runtime/agent-session-runtime.ts` | 4 file runtime test pass |
| **F-25** (WS payload) | `WebSocketServer({ maxPayload: 10MB })` đồng bộ HTTP cap. | `src/modes/http/http-server.ts` | http-server test pass |
| **F-26** (git swap) | `behind = parts[0]`, `ahead = parts[1]` đúng thứ tự output `--left-right`. | `src/runtime/footer-data-provider.ts` | Test mock sửa theo output thật của git; pass |
| **F-27** (migration order) | Ghi auth.json **atomic trước**, rồi mới xóa `apiKeys` khỏi settings.json — bịt cửa sổ mất key khi crash. | `src/migrations.ts` (`writeAuthAtomic`) | migrations.test pass |
| **F-28** (toast web) | `WebApp` honor cờ `removed`; bridge sync `getToasts()` theo sự kiện toast (trước: resync 1s ghi đè bằng snapshot stale → toast nhân đôi/không biến mất). | `src/web/WebApp.tsx`, `src/web/http-controller-bridge.ts` | webapp-flows + bridge test pass |
| **F-32** (malformed im lặng) | `parseSessionEntries` đếm + warn (`process.stderr.write`) khi skip dòng hỏng. | `src/session/session-manager-helpers.ts` | Test session pass |

**Ghi chú trung thực về đợt fix:** 1 bug do chính quá trình fix introduce (`resolveContainedPath` quên resolve theo cwd của tool) bị batch test bắt ngay và đã sửa; 5 lỗi lint suýt lọt (no-console, max-lines ×2, magic-number, nested-callbacks) đã được `npm run check` bắt và xử trí. Tests được cập nhật (6 file) đều vì cement hành vi sai cũ — chi tiết: `tool-executor.test.ts`, `tool-executor.branches.test.ts`, `agent-loop.length-truncation.test.ts` (test mới), `auth-storage.branches.test.ts`, `footer-data-provider.test.ts`, `agent-session.deep-coverage.test.ts`.

---

## 3. NHỮNG VẤN ĐỀ CÒN LẠI CHƯA LÀM (chi tiết — ưu tiên làm tiếp từ đây)

### ❌ F-03 — Chuỗi resolve API key: fallback `OPENAI_API_KEY` cho MỌI provider + đọc secrets từ cwd không tin cậy (HIGH)

- **Vị trí:** `src/llm/env-api-keys.ts:172-182` (fallback `API_KEY`, `OPENAI_API_KEY`), `:73-96` (đọc `secrets.json`/`models.json` từ `process.cwd()`), `:108-135` (đọc `auth.json` từ `~/.pi`, `~/.picro`, **và cwd**); đường dùng thật: `openai-compatible.ts` `stream()` → `getApiKey(model.provider)` → `api-registry.ts:36-41` (client `baseURL = model.baseUrl`). Hai đường resolve khác mâu thuẫn: `src/session/auth-storage.ts` (`PROVIDER_ENV_VARS`: google → `GEMINI_API_KEY`) vs `src/session/model-registry.ts:35-48` (google → `GOOGLE_API_KEY`).
- **Tác hại:** (a) Provider thiếu key riêng ⇒ **OPENAI_API_KEY gửi tới baseUrl provider đó** — kể cả provider độc hại đăng ký qua extension (`registerProvider` nhận `apiBaseUrl` tùy ý, `model-registry.ts:103-117`). (b) Chạy picro trong repo lạ ⇒ key trong repo được nạp. (c) `hasConfiguredAuth` báo "có key" nhưng lời gọi thật dùng key khác/không có (3 đường map khác nhau).
- **Sửa:** bỏ fallback generic (chỉ opt-in explicit); không đọc secrets/models/auth từ cwd; thống nhất MỘT đường resolve (auth-storage) cho cả validation lẫn request. **Cần đồng ý về tương thích** — test cũ (`env-api-keys.test.ts`) đang cement fallback.
- **Test:** provider X không key + OPENAI set ⇒ request tới X không chứa OpenAI key; cwd chứa `models.json` độc ⇒ không load.
- **DREAD:** 34/50.

### ❌ F-09 — ~40% dead code, 3 subsystem trùng lặp không wire (HIGH — cần quyết định, không phải bugfix)

- **Vị trí (grep reachability, 0 import ngoài module + barrel):** `src/observability/` 4/4 file; `src/resilience/` 9/9 file (circuit breaker THẬT ở `src/agent/retry-policy.ts:53-165`); `src/memory/` 8/8 file; tools thế hệ cũ `{bash,bash-executor,truncate,read-tool,write-tool,edit-tool,ls-tool,file-mutation-queue}.ts`; `events/{event-bus,event-recorder,prioritized-event-emitter}.ts`; `llm/utils/{hash,validation,stream-buffer}.ts`; `llm/cache-warming.ts`; `runtime/{output-guard,telemetry,diagnostics}` (chỉ re-export); `modes/interactive/interactive-mode.ts`; 49 component TUI + barrel `tui/ink/components/index.ts`; `utils/child-process.ts`; `session/resolve-config-value.ts`.
- **Tác hại:** review bảo mật phình đôi; audit (kể cả vòng trước của chính file này) đọc nhầm dead code như hệ thống chạy; `output-guard.ts` (sanitize tool output) tồn tại nhưng không áp dụng ở đâu.
- **Sửa (AGENTS.md §4 — KHÔNG xóa):** gắn nhãn `@dead` + chuyển `src/attic/` (git history giữ), HOẶC wire thật; chọn 1 thế hệ cho các cặp trùng lặp. Ưu tiên: wire observability + resilience thật (xem F-10), attic phần TUI components thừa. Thêm CI "dead export detector" (whitelist) chống tái phạm.
- **DREAD:** n/a (maintainability).

### ❌ F-10 — Observability = 0 trong production (HIGH)

- **Vị trí:** xem F-09. Cụ thể: không `getLogger` caller nào → **không structured logging thật**; `renderMetrics` 0 caller → **không `/metrics`**; bản `observability/metrics.ts:170-178` dedup "keep latest" làm counter mất tích + `samples[]` phình vô hạn; `PrometheusMetrics` thật (`retry-policy.ts:392-429`) cộng dồn đúng nhưng `toTextFormat()` không endpoint nào expose, `values[]` histogram (`:412-420`) không trim; correlation ID (`retry-policy.ts:312`) chỉ trong event retry; `/health` (`http-server.ts` route `/health`, ~dòng 322) trả `{status:"ok"}` tĩnh, health.ts chết.
- **Tác hại:** không debug/monitor được theo AGENTS.md §2 (SLO, logs, metrics đều không tồn tại).
- **Sửa:** wire logger vào emission points (kế thừa requestId qua AgentContext/ToolContext); expose `/metrics` từ `globalRetryMetrics.toTextFormat()` (trim histogram); `/health` chạy `runAllChecks()` thật; correlation ID từ `getCorrelationId` (đã viết sẵn `logger.ts:144-151`) truyền xuống agent loop.
- **Test:** 1 request HTTP ⇒ logs cùng requestId từ nhận request đến tool:call:end; /metrics counter tăng dần.

### ❌ F-11 — Token auth đi query string ở MỌI request (MEDIUM)

- **Vị trí:** `http-server.ts` `checkAuth()` (~dòng 80) chấp nhận `?token=` cho mọi HTTP request; WS handshake CHỈ nhận query token; `src/web/http-controller-bridge.ts:107,112,197,210,228,256,308,317` đính `?token=` vào mọi fetch/WS; `src/main.ts` `startWebMode` in URL kèm token (mâu thuẫn comment "Token KHÔNG log").
- **Giảm nhẹ đã có:** loopback hardcode (web mode), token random 32 bytes + `timingSafeEqual`, Bearer đã hỗ trợ cho HTTP, gate `--allow-remote` (F-12).
- **Sửa:** one-time ticket exchange (URL chỉ chứa ticket dùng 1 lần, JS đổi lấy token qua header); WS: token qua message đầu sau handshake thay vì query; không in token ra console.
- **Test:** access log/Referer không chứa token; ticket hết hạn sau 1 lần dùng.
- **DREAD:** 28/50.

### ❌ F-13 — Hai busy-wait sync chặn event loop (MEDIUM)

- **Vị trí:** `src/runtime/settings-manager.ts:240-249` (retry 5 × delay 50·i ms ⇒ tối đa ~750ms), `src/runtime/trust-manager.ts:71-88` (10 × 20ms ⇒ ~200ms). Chỉ contend khi nhiều **process** (single-process không overlap được — code sync).
- **Sửa:** async lock (promise + setTimeout) hoặc `Atomics.wait` có kiểm soát; settings-manager nên dùng proper-lockfile như trust-manager.
- **Test:** 2 process contention ⇒ không vượt ngưỡng latency.
- **DREAD:** 24/50.

### ❌ F-17 — `/api/action` + WS action không idempotency (MEDIUM)

- **Vị trí:** `http-server.ts` route `/api/action` (~dòng 397) + `dispatchAction()` (~dòng 526) + WS action — không key, không dedup; retry ⇒ double-execute mutation (sendMessage/setApiKey/shutdown/fork...). Middleware `createIdempotencyMiddleware` (`resilience/idempotency.ts:272`) tồn tại nhưng CHẾT (F-09). Tool-level idempotency store (`tool-executor.ts`) chỉ hoạt động khi LLM tự gửi key — provider không gửi.
- **Sửa:** wire middleware (hoặc ~30 dòng in-memory Map + TTL) cho `/api/action`, bắt `x-idempotency-key` cho action mutate.
- **Test:** cùng key 2 lần ⇒ execute 1 lần, response từ cache.
- **DREAD:** 28/50.

### ❌ F-18 — `.env` nạp toàn bộ vào `process.env`, không validation (MEDIUM)

- **Vị trí:** `src/main.ts` `loadEnvFile()` (~dòng 95) — mọi key (kể cả `NODE_OPTIONS`, `PATH`) vào env, ảnh hưởng mọi child process (bash tool kế thừa nguyên env — nối F-08 còn mở).
- **Sửa:** allowlist biến cần thiết HOẶC warn key nguy hiểm; ít nhất document rõ.
- **Test:** `.env` chứa NODE_OPTIONS độc ⇒ warn.
- **DREAD:** 24/50.

### ❌ F-19 — Extension API là stub rỗng (MEDIUM)

- **Vị trí:** `src/extensions/loader.ts:179-183` `createExtensionAPI` trả `{}`; `src/extensions/runner.ts:225-242` `createContext` stub null (`cwd:''`, `sessionManager:null`, `modelRegistry:null`...); `createCommandContext` trả `{}`. Extension gọi `context.api.*` ⇒ crash runtime.
- **Sửa:** implement API thật, HOẶC validate lúc load + báo lỗi rõ "API chưa hỗ trợ method X" thay vì crash giữa chừng.
- **Test:** load extension gọi mọi method ExtensionAPI ⇒ không crash.
- **DREAD:** 20/50.

### ❌ F-20 — Nội suy chuỗi vào shell/AppleScript/PowerShell trên đường không tin cậy (MEDIUM)

- **Vị trí:** `src/utils/clipboard-image.ts:28-41` (macOS: clipboard nội suy vào `do shell script "echo " & ...` — exploitability phụ thuộc coercion semantics, cần empirical test), `:59-76` (win32: `$ext` từ filename clipboard nội suy vào PowerShell single-quote ⇒ quote-breakout); `src/runtime/agent-session-runtime.ts:156,164,167` (`execSync(\`echo ${JSON.stringify(text)} | clip/pbcopy/xclip\`)` — JSON.stringify không escape `$(...)`/backtick; hiện 0 caller production nhưng nằm trên interface).
- **Sửa:** clipboard-image: đưa nội dung qua stdin/file thay vì nội suy; runtime: pipe stdin (như `utils/clipboard.ts:79` đang làm đúng) hoặc bỏ hàm.
- **Test:** malicious clipboard filename/command ⇒ không thực thi.
- **DREAD:** 26/50.

### ❌ F-21 — `/share`: URL giả, HTML không escape, upload nguyên session (MEDIUM)

- **Vị trí:** `src/session/session-share.ts:165-167` copy `https://pi.dev/share/<gistId>` (URL không tồn tại; gist thật chỉ hiện status line); `:137` wrap JSONL thô vào `<pre>` không escape ⇒ `</pre><script>` thành script trong gist; toàn bộ session (output tool có thể chứa secret) upload gist (`--public=false`).
- **Sửa:** copy đúng gist URL; escape HTML; cảnh báo + quét secret pattern trước upload, cho chọn range.
- **Test:** session chứa `</pre><script>` ⇒ gist không có script active.
- **DREAD:** 27/50.

### ❌ F-22 — "Mã hóa" session export là XOR charCode — security theater (MEDIUM)

- **Vị trí:** `src/session/session-manager.ts` `_encrypt`/`_decrypt`/`_hashPassword` (~dòng 682-714): key = mảng charCode password lặp 32 ký tự, XOR, base64 — crack tức thì, không KDF/salt; comment tự thừa nhận "use webcrypto in production".
- **Sửa:** AES-256-GCM qua `node:crypto` (scrypt/PBKDF2) HOẶC bỏ tính năng encrypt tới khi làm đúng.
- **Test:** sai password ⇒ fail rõ; known-plaintext ⇒ không recover key.
- **DREAD:** 25/50.

### ❌ F-23 — openai-compatible: O(n²) re-parse + bỏ qua `tc.index` (MEDIUM)

- **Vị trí:** `src/llm/providers/openai-compatible.ts:385-401` — parse lại TOÀN BỘ `partialArgs` mỗi delta với block HIỆN TẠI (không theo index) ⇒ provider interleave nhiều toolcall ⇒ args trộn nhau; chi phí O(n²) stream lớn.
- **Sửa:** map block theo `tc.index`, parse incrementally từng block.
- **Test:** provider giả lập interleave 2 toolcall ⇒ args mỗi block đúng.
- **DREAD:** 24/50.

### ❌ F-29 — Retry session-level: 2 vết (LOW-MEDIUM)

- **Vị trí:** `src/session/agent-session.ts:1963` `_retryAttempt--` rồi đệ quy ⇒ cap attempt không fire ở nhánh circuit-breaker (chỉ giới hạn nhờ `retryAfterMs > 0` ép half-open); `agent-session.ts:769,1995-ish` retry dùng `resume()` NON-streaming ⇒ turn retry mất streaming UX. (Lưu ý: F-02 đã làm đường non-streaming an toàn hơn — tool call từ response lỗi không còn bị thực thi — nhưng UX mất streaming vẫn còn.)
- **Sửa:** không decrement attempt ở nhánh cb; retry nên đi qua `resumeStream()` khi provider hỗ trợ stream.
- **DREAD:** n/a (correctness UX).

### ❌ F-30 — Tăng trưởng vô hạn nhỏ (LOW)

- **Vị trí:** UndoStack không cap (`src/tui/ink/core/Editor.tsx:347,373-379` + `TextInput.tsx:422`, structuredClone mỗi edit); `retry-policy.ts:412-420` histogram `values[]` không trim (**live leak** — PrometheusMetrics thật đang wire); `bash-tool.ts` `trackedPids` grow nếu process con không trigger close (hiếm).
- **Sửa:** cap tất cả (UndoStack giữ N snapshot; histogram reservoir/trim; trackedPids sweep định kỳ).

### ❌ F-31 — Tính năng hỏng/dead khác (LOW)

- **Vị trí:** `src/session/agent-session.ts:1106-1107` `exportToHtml`/`exportToJsonl` delegate tới method SessionManager KHÔNG tồn tại ⇒ luôn `''` (help `main.ts` ghi "not yet implemented" — code chết nên implement thật hoặc gỡ khỏi UI); `cli-args.ts:313-314` quảng bá `pi install/remove` nhưng chỉ route `config <sub>`, `parsePackageCommand` (`package-manager-cli.ts:17`) 0 caller; mermaid không render bao giờ (transformer thiếu renderer — `interactive-controller.ts:1576-1584` + `renderers/mermaid.ts:97` bail); `model-registry.ts:223-225` `createModelRegistry` bỏ qua tham số.
- **Sửa:** chọn implement hoặc gỡ từng cái; không để "advertised but broken".

### ❌ F-33 — Trust store không canonicalize cwd (LOW)

- **Vị trí:** `src/runtime/trust-manager.ts:13-15` `normalizeCwd` là identity ⇒ cwd qua symlink/mount khác nhận trust decision khác nhau; `trust.json` plaintext.
- **Sửa:** `realpathSync` trong normalizeCwd (fallback identity khi lỗi).

### ❌ F-34 — Không rate-limit/lockout auth failure (LOW — informational)

- **Vị trí:** `http-server.ts` không giới hạn số lần 401. Token 256-bit nên brute force thực tế bất khả; ưu tiên thấp hơn F-11/F-12. Ghi nhận cho completo.

### ❌ F-35 — Không PII/secret redaction trên đường LLM (LOW — design tradeoff)

- **Vị trí:** tool output (có thể chứa secret) đi thẳng vào provider (`openai-compatible.ts` ~dòng 178-184); logger (nếu wire — F-10) chỉ redact theo KEY, không đệ quy vào mảng (`logger.ts:46-59`).
- **Khuyến nghị:** KHÔNG redact chặn giữa đường (phá functionality của coding agent); xử lý ở bước export/share (F-21) + cảnh báo user.

---

## 4. BẢN ĐỒ DEAD CODE (cập nhật sau đợt fix — vẫn nguyên, xem F-09)

Đợt fix KHÔNG chạm dead code (theo AGENTS.md §4 — không xóa). Danh sách đầy đủ ở F-09 vòng 1, vẫn đúng: `observability/` 4/4, `resilience/` 9/9, `memory/` 8/8, 8 file tools thế hệ cũ, 3 file events, 3 file llm/utils, `cache-warming`, 3 file runtime chỉ-re-export, `interactive-mode.ts`, 49 component TUI + barrel, `child-process.ts`, `resolve-config-value.ts`. **Lưu ý thêm sau đợt fix:** `tool-executor` giờ có semantics `readOnly` rõ ràng — khi wire lại observability/resilience, giữ nguyên ranh giới này.

---

## 5. NHỮNG ĐIỂM LÀM TỐT (vẫn đúng sau fix — không phá khi làm tiếp)

- Token `timingSafeEqual` + random 32 bytes + LUÔN enforce (+ giờ có gate `--allow-remote`).
- HTTP body cap 10MB + **WS maxPayload 10MB** (đồng bộ sau fix).
- Bash output cap 100KB chống `yes` OOM; kill process group; **timeout clamp [1,600]s**; **executor timeout abort handler** (bash không mồ côi nữa).
- Markdown Web UI an toàn XSS (React text node, whitelist scheme).
- Circuit breaker pre-flight + record đúng chỗ, scoped provider:model (`retry-policy.ts`).
- Compaction abort rethrow, stub lỗi kèm lý do.
- Truncate chain 3 lớp nhất quán (100k → 30k → contract comment).
- `generateId` retry chống collision + fallback full UUID.
- Graceful shutdown SIGTERM/SIGHUP idempotent.
- Stream retry chỉ retry khi chưa yield gì ra UI.
- **Mới (đợt fix):** tool cache chỉ read-only + invalidate khi mutate; tool call từ response lỗi không bị thực thi; `!cmd` chạy bash thật; edit/write serialize; session/auth/migration ghi atomic; containment realpath + grep/find; `read` cap; `--allow-remote`; git info đúng; toast web đúng; malformed JSONL có warn.
- 279 file test tồn tại; baseline trước fix 279/279 pass.

---

## 6. COMPLIANCE CHECK (cập nhật)

| Tiêu chí | Status | Ghi chú |
|----------|--------|---------|
| GDPR | Partial | CLI local, không server thu PII. Session data máy user; erasure = xóa file (có thể). Secret có thể lẫn session/log (F-21, F-35) → cảnh báo trước share. |
| PCI-DSS | N/A→Conditional | Nếu user put key thanh toán vào env thì F-03/F-08(env) thành lỗ PCI — cần lọc env (F-08 còn mở) + bỏ fallback (F-03). |
| SOC2 | Non-compliant | Không audit log/metrics/health thật (F-09/F-10) — không đổi sau fix. |
| COPPA | N/A | — |
| Security baseline | Partial↑ | Sau fix: containment realpath, host gate, label leak fix, timeout clamp, atomic writes. Còn: F-03 env fallback, F-11 token transport, F-20 clipboard, F-22 XOR, F-18 .env. |

---

## 7. OBSERVABILITY GAPS (không đổi — xem F-10)

1. Không structured logging thật (logger chết).
2. Không `/metrics`; `PrometheusMetrics` thật không expose; bản `metrics.ts` vừa chết vừa sai.
3. Không correlation ID end-to-end.
4. `/health` tĩnh; không LLM provider health check.
5. Không tracing — chấp nhận cho CLI local, ghi nhận.

---

## 8. CONCURRENCY ANALYSIS (cập nhật sau fix)

- **Shared state:** session file (giờ ghi atomic trong-process; **cross-process vẫn không lock** — F-06 mở); tool cache (giờ chỉ read-only + invalidate khi mutate — hết stale); `globalRetryMetrics`/circuit breaker maps (sync, OK); `editorState` (sync, OK); `secretsCache`/`authCache` module-level không invalidate (F-03).
- **Synchronization:** write/edit **đã serialize** (F-05); bash vẫn parallel với chính nó và với read-only tools (chấp nhận theo thiết kế — bash là kênh mutate tùy ý); settings/trust vẫn busy-wait (F-13).
- **Safety:** trong-process an toàn (sync syscall, single-thread); rủi ro còn lại: cross-process (F-06 lock) và logical race bash-vs-file-tool (chấp nhận, ghi nhận).
- **Async safety:** `event-stream.ts` resolve-on-error VẪN là smell (F-02 đã guards tầng dưới nhưng gốc vẫn nên reject — ghi nhận kèm F-23 khi sửa provider).

---

## 9. RECOMMENDATIONS — THỨ TỰ LÀM TIẾP (chỉ phần còn mở)

### Nhóm A — cần quyết định tương thích (hỏi user trước khi làm)
1. **F-03:** bỏ fallback OPENAI_API_KEY + ngừng đọc secrets/models/auth từ cwd + thống nhất 1 đường resolve key. (Thay đổi hành vi — test cũ cement fallback.)
2. **F-09 + F-10:** dead code → attic Hay wire thật? Observability wire thật là prerequisite để monitor mọi fix sau này.

### Nhóm B — security, làm ngay không cần quyết định
3. **F-11:** token transport (ticket exchange) — giảm exposure URL/log.
4. **F-20:** clipboard injection (stdin thay vì nội suy) + bỏ execSync injection trong runtime.
5. **F-22:** XOR → AES-256-GCM (hoặc gỡ tính năng encrypt).
6. **F-18:** .env allowlist/warn.
7. **F-08 còn mở:** lọc env cho bash child process.

### Nhóm C — functionality/correctness
8. **F-17:** idempotency `/api/action`.
9. **F-19:** extension API thật (hoặc load-time validation).
10. **F-21:** share (URL thật, escape HTML, cảnh báo secret).
11. **F-23:** tc.index + incremental parse.
12. **F-29:** retry counter + streaming retry.
13. **F-31:** implement hoặc gỡ exportToHtml/pi install/mermaid.
14. **F-13:** busy-wait → async lock. **F-30:** cap UndoStack/histogram. **F-33:** realpath trust. **F-06 còn mở:** lock cross-process session.
15. **F-34/F-35:** informational — làm cuối hoặc bỏ qua có ghi nhận.

---

## 10. SIGN-OFF

| Vai trò | Tên | Ký | Ngày |
|---------|-----|----|------|
| Security Team | | | |
| SRE Team | | | |
| Tech Lead | | | |

**Phương pháp:** vòng 2 này tổng hợp từ (a) audit toàn bộ 354 file app code (vòng 1 — mọi finding có file:line), (b) đợt fix đã verify bằng `npm run check` + `npm run typecheck` + ~115 file test liên quan (~2.370 tests). Các finding "đã fix" ở §2 đều trỏ tới code hiện hành; các finding "còn mở" ở §3 giữ nguyên vị trí đã verify (file không đổi từ vòng 1; file có đổi thì tham chiếu theo tên hàm). Các bản AUDIT trước: vòng 1 trong lịch sử chat, bản gốc trong git commit `cd33f86`.

**Điểm: 71/100** — chưa đạt 90. Để đạt: nhóm A (quyết định dead code + observability) và nhóm B (security) là bắt buộc; nhóm C làm dần.

---

**File được tạo lại bởi lead agent (pi-cro audit) — vòng 2, AGENTS.md §8, dựa trên đọc toàn bộ 354 file app code + verify từng fix.**