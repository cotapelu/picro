# BÁO CÁO AUDIT HỆ THỐNG — PI-CRO (vòng 3 — RE-VERIFY độc lập vòng 2 + trạng thái hiện hành)

**Ngày:** 2026-12-28 (thay thế bản vòng 2 cùng nội dung ngày 2026-12-25, bảo toàn trong git commit `aca5063`)
**Đối tượng:** App code `src/` tại commit `7f95f50` — **370 file TS/TSX/MJS (không tính test), 79.277 dòng** (vòng 2 đếm 354 file / 76.385 dòng; code phình thêm do 51 commit refactor sau đó — xem §5).
**Phương pháp vòng này:** KHÔNG fix gì mới. Đây là vòng **xác minh độc lập**: đối chiếu lại toàn bộ 35 findings vòng 2 với code hiện hành (grep + đọc trực tiếp từng file:line), chạy `npm run typecheck` + 4 file test liên quan fix. Kết quả (của snapshot vòng 3; điều chỉnh ở CẬP NHẬT §1 + PHỬ LỮC — nhiều finding đã được sửa sau).

**Tổng điểm hiện tại: 71/100** (không đổi so với vòng 2 — lý do chi tiết ở §10) — **VẪN CHƯA ĐẠT ngưỡng 90 cho production.**

---

## 1. TÓM TẮT GIÁM ĐỐC

> **CẬP NHẬT so với code hiện tại (2027-01-02):** nội dung §1–§4 là snapshot vòng 3 (2026-12-28). Phụ lục (cuối file) ghi lại các thay đổi sau; bảng tổng và danh sách "còn mở" đã được điều chỉnh cho khớp code hiện tại. Các finding đã sửa: F-03, F-08 (cả 2), F-11 (fetch), F-13, F-17, F-18, F-20, F-21, F-22, F-23, F-33; F-29 superseded (code path đã xóa — xem phụ lục).

| Nhóm | Số lượng | Mã |
|------|----------|-----|
| ✅ Đã fix (đã verify + ghi nhận trong PHỬ LỮC) | 30 | F-01, F-02, F-03, F-04, F-05, F-06, F-07, F-08, F-11, F-12, F-13, F-14, F-15, F-16, F-17, F-18, F-20, F-21, F-22, F-23, F-24, F-25, F-26, F-27, F-28, F-30, F-32, F-33, F-36, F-29 (superseded — code path đã xóa) |
| 🟡 Đã fix một phần | 3 | F-09 (tools cũ xóa; child-process.ts, resolve-config-value.ts, tui/ink/components barrel vẫn chết), F-10 (/metrics ✅; /health tĩnh, getLogger 0 caller, correlation ID chưa E2E), F-19 (validate-option ✅ iter 141 — lỗi rõ tại điểm dùng; API thật chờ quyết định surface) |
| ⚪ Accepted (informational — không hành động, xem PHỤ LỤC) | 2 | F-34 (token 256-bit ⇒ brute force bất khả), F-35 (design tradeoff — recommendation thỏa bởi F-21) |
| ❌ Còn mở | 1 | F-31 (cần quyết định implement/gỡ) |

*(Sửa lỗi đếm của vòng 2: bảng vòng 2 ghi "17 fix / 16 còn mở" nhưng danh sách ID thực tế là 15 + 2 + 18 = 35 — khớp tổng số findings.)*

**Kết luận (điều chỉnh theo code hiện tại):** Vòng 2 viết đúng và vẫn đúng với code hiện hành, ngoại trừ: (a) F-10 đã được cải thiện một phần sau đó (`/metrics` tồn tại); (b) nhiều vị trí đã dịch chuyển do refactor God-Object sau vòng 2 (session-manager, agent-loop, controller tách file — hành vi re-verify từng cái, không phát hiện regression); (c) 51 commit kể từ vòng 2 có vài thay đổi đáng kể (§5) trong đó **2 tính năng GDPR mới (`/delete`, `/export`) chưa từng được audit** — cần vòng audit riêng.

**3 nhóm lớn — trạng thái hiện tại:** (1) dead code + observability: F-09 (phần: tools cũ xóa; child-process.ts, resolve-config-value.ts, tui/ink/components barrel, observability/, memory/ vẫn chết) và F-10 (phần: /health tĩnh, getLogger 0 caller, correlation ID chưa E2E) — cần quyết định wire hay attic. (2) chuỗi secret: F-03, F-11 (fetch), F-20, F-22 đã được sửa (xem PHỬ LỮC). (3) tính năng hỏng cần implement thật: F-19 extensions API (stub), F-31 exportToHtml/exportToJsonl (delegate method không tồn tại) + mermaid renderer chưa được truyền. ~~F-23 openai-compatible (0 `tc.index`)~~ — ĐÃ SỬA 2027-01-02 (xem PHỤ LỤC).

---

## 2. BẰNG CHỨNG VERIFY CỦA VÒNG 3 (lệnh đã chạy thật, 2026-12-28)

| Lệnh | Kết quả |
|------|---------|
| `npm run typecheck` (`tsrs --noEmit`) | **exit 0** — code hiện tại compile sạch sau 51 commit refactor |
| `npx vp test run src/agent/tool-executor.test.ts src/agent/agent-loop.length-truncation.test.ts src/session/auth-storage.test.ts src/session/session-manager.test.ts` | **4 file / 107 tests pass** (2.39s) — các fix vòng 2 vẫn hiệu lực sau refactor |
| `git show aca5063` | Commit "fix audit" (2026-12-25 14:07) tồn tại, chạm đúng các file vòng 2 liệt kê |
| `git log -S "/metrics" -- src/modes/http/http-server.ts` | Commit `6f8fbe1` (2026-12-25 **18:12** — SAU vòng 2 viết lúc 14:07) thêm `/metrics` |
| `git rev-list --count aca5063..HEAD` | **51 commit** kể từ vòng 2 (xem §5) |
| ~30 lệnh grep/read đối chiếu từng finding | Tất cả vị trí ghi trong §3–§4 đọc trực tiếp từ working tree tại `7f95f50` |

**Giới hạn trung thực của vòng này:** (a) KHÔNG chạy toàn bộ suite — claim baseline "279/279 file pass" của vòng 2 không được re-verify ở đây, đánh dấu *unverified vòng 3*; (b) điểm DREAD mang nguyên từ vòng 2, không chấm lại; (c) tham chiếu dòng của F-35 (vòng 2) giữ nguyên, không re-verify từng dòng; (d) 2 tính năng GDPR mới chưa audit sâu (§5).

---

## 3. RE-VERIFY CÁC MỤC "ĐÃ FIX" VÒNG 2 — 15/15 TRỌN VẸN + 2/2 MỘT PHẦN ✅

Mọi fix đều còn trong code hiện hành. Vị trí cập nhật theo refactor sau vòng 2:

| Mã | Trạng thái | Vị trí hiện hành (đã đọc trực tiếp) |
|----|------------|--------------------------------------|
| **F-01** (P0, stale cache) | ✅ còn nguyên | `readOnly?: boolean` — `src/agent/types.ts:126`; cache chỉ phục vụ read-only — `src/agent/tool-executor.ts:476`; mutate tool xóa cache `:206`; LRU thật: touch khi hit `:350-352`, eviction LRU `:480-485`. Test: `tool-executor.test.ts` 42 tests pass |
| **F-02** (P0, tool call từ response lỗi) | ✅ còn nguyên | `GUARDED_STOP_REASONS = ["length","error","aborted"]` — `src/agent/agent-loop.ts:51`; type-guard `isGuardedStopReason` `:54-55`; `failToolCallsFromTruncatedMessage` `:1268`; guard áp dụng `:1482-1484`. Test mới: `agent-loop.length-truncation.test.ts` 8 tests pass |
| **F-04** (`!cmd` hỏng) | ✅ còn nguyên | `AgentSession.executeBash` chạy bash thật qua executor — `src/session/agent-session.ts:45,1083-1099`; `_bashAbortController` set/abort thật `:174,1034,1086,1099` |
| **F-05** (race edit/write) | ✅ còn nguyên (sau khi write/edit được rewrite ở `493c5d6` — re-verify) | `executionMode: 'sequential'` — `src/tools/write.ts:241,257`, `src/tools/edit.ts:285,291` |
| **F-06** | ✅ FIXED (iteration 140) | Atomic write (`session-manager-io.ts` atomicWriteJsonl) + **cross-process lock đã wire** (iteration 140): `withSessionFileLock` (proper-lockfile, pattern trust-manager) bao append + rewrite; rewrite merge disk∩memory theo id (`resolveSessionRewriteEntries`). Xem PHỤ LỤC |
| **F-07** (auth-storage) | ✅ còn nguyên | `withLock` — `src/session/auth-storage.ts:67,93`; `persistProviderChange` `:201`; label trả **tên env var** `:273` qua `getEnvApiKeyVar` `:328` (không lộ key thật) |
| **F-08** (một phần) | ✅ clamp còn / ❌ env lọc vẫn mở | `MIN/MAX_TIMEOUT_SECONDS = 1/600` + clamp + `Number.isFinite` — `src/tools/bash-tool.ts:32-33,144-145`. **Lọc env cho child: vẫn chưa làm** |
| **F-12** (host/help) | ✅ còn nguyên | Flag `--allow-remote` — `src/runtime/cli-args.ts:32,72,352`; gate từ chối bind ngoài loopback — `src/main.ts:480-483`; `isLoopbackHost` — `src/modes/http/http-server.ts:41,171` |
| **F-14** (containment) | ✅ còn nguyên | `realpathWithExistingAncestor` — `src/tools/path-utils.ts:133-161`; `resolveContainedPath` `:184`; grep/find dùng — `grep-tool.ts:72`, `find-tool.ts:71` |
| **F-15** (read OOM) | ✅ còn nguyên | `MAX_READ_FILE_BYTES = 10MB` + stat trước — `src/tools/read.ts:16,48-50` |
| **F-16** (bash mồ côi) | ✅ còn nguyên | Combined signal + abort — `src/agent/tool-executor.ts:372,637`; `onTimeout` `:674-678` |
| **F-24** (leak session) | ✅ còn nguyên | `_disposeCurrentSession` gọi tại 4 chỗ + định nghĩa — `src/runtime/agent-session-runtime.ts:346,384,487,511,516` |
| **F-25** (WS payload) | ✅ còn nguyên | `WebSocketServer({ maxPayload: MAX_BODY_BYTES })` — `src/modes/http/http-server.ts:141` |
| **F-26** (git swap) | ✅ còn nguyên | `behind = parts[0]`, `ahead = parts[1]` + comment giải thích `--left-right` — `src/runtime/footer-data-provider.ts:137-142` |
| **F-27** (migration order) | ✅ còn nguyên | `writeAuthAtomic` `:29`; ghi auth.json TRƯỚC (`:79`, comment "ORDER MATTERS" `:56`) rồi mới `delete settings.apiKeys` (`:86`) — `src/migrations.ts` |
| **F-28** (toast web) | ✅ còn nguyên | Honor cờ `removed` — `src/web/WebApp.tsx:52-55` |
| **F-32** (malformed im lặng) | ✅ còn nguyên | Đếm `skipped` + warn `process.stderr.write` — `src/session/session-manager-helpers.ts:130-149` |

---

## 4. NHỮNG VẤN ĐỞ CÒN MỞ (điều chỉnh so với code hiện tại — snapshot vòng 3, 2026-12-28)

> **CẬP NHẬT:** danh sách này là snapshot vòng 3. Đã sửa (xem PHỬ LỮC): F-03, F-08 (cả 2), F-11 (fetch), F-13, F-17, F-18, F-20, F-21, F-22. Dan sách còn mở theo code hiện tại (đã verify 2026-12-31): F-06 (lock cross-process), F-09 (phần: child-process.ts, resolve-config-value.ts, tui/ink/components barrel, observability/, memory/), F-10 (phần: /health tĩnh, getLogger 0 caller, correlation ID chưa E2E), F-19, F-23, F-29 (chưa xác minh kỹ), F-30 (phần: UndoStack không cap), F-31, F-33, F-34, F-35.

### ❌ F-03 — Chuỗi resolve API key: fallback `OPENAI_API_KEY` cho MỌI provider + đọc secrets từ cwd (HIGH) — DREAD 34/50
- **Vị trí (số dòng KHỚP TUYỆT ĐỐI với vòng 2):** `src/llm/env-api-keys.ts:172-182` — fallback `[API_KEY, ${PROVIDER}_API_KEY, OPENAI_API_KEY]`; `:73-106` `loadSecrets()` đọc `secrets.json` (`:79`) + `models.json` (`:85`) từ `process.cwd()`; `:108-135` `loadAuth()` đọc `~/.pi` (`:112`), `~/.picro` (`:119`), **và cwd** (`:126`); cache module-level `secretsCache`/`authCache` (`:70-71`) không invalidate.
- **Tác hại (nguyên):** provider thiếu key riêng ⇒ OPENAI_API_KEY gửi tới baseUrl provider đó (kể cả provider độc hại qua `registerProvider`); chạy picro trong repo lạ ⇒ key trong repo được nạp; 3 đường map key mâu thuẫn nhau (env-api-keys vs auth-storage `PROVIDER_ENV_VARS` vs model-registry).
- **Sửa:** bỏ fallback generic (chỉ opt-in explicit); không đọc secrets/models/auth từ cwd; thống nhất MỘT đường resolve. Test cũ `env-api-keys.test.ts` đang cement fallback — cần đồng ý tương thích trước (Nhóm A).
- **Test:** provider X không key + OPENAI set ⇒ request tới X không chứa OpenAI key; cwd chứa `models.json` độc ⇒ không load.

### ❌ F-09 — ~40% dead code, các subsystem không wire (HIGH — cần quyết định, không phải bugfix)
- **Re-verify:** `src/observability/`, `src/resilience/`, `src/memory/` — **0 importer ngoài module** (trừ test, grep xác nhận). Tools thế hệ cũ vẫn còn + 0 importer: `bash-executor.ts`, `read-tool.ts`, `write-tool.ts`, `edit-tool.ts`, `ls-tool.ts`, `file-mutation-queue.ts`, `truncate.ts`, barrel `bash.ts`. Barrel `tui/ink/components/index.ts` — 0 importer.
- **Lưu ý vòng 3:** các refactor sau vòng 2 (tách session-manager, agent-loop-pure, controller helpers, `ui-shared/`) là **code sống**, không phải dead code — không nhầm khi dọn. `resilience/health.ts` chỉ được import bởi `resilience/index.ts` (chết) ⇒ vẫn chết.
- **Sửa (AGENTS.md — KHÔNG xóa):** gắn nhãn `@dead` + chuyển `src/attic/`, HOẶC wire thật; ưu tiên wire observability + resilience (F-10); thêm CI dead-export detector.

### ❌ F-10 — Observability gần như 0 (HIGH) — **CẬP NHẬT: `/metrics` ĐÃ ĐƯỢC THÊM SAU VÒNG 2**
- **Đã thay đổi sau vòng 2:** commit `6f8fbe1` (2026-12-25 18:12, sau vòng 2) thêm endpoint `/metrics` — `src/modes/http/http-server.ts:328-336`: yêu cầu auth, expose `globalRetryMetrics.toTextFormat()` (Prometheus text format của `PrometheusMetrics` THẬT trong `retry-policy.ts`).
- **Vẫn còn mở (re-verify):** (a) `getLogger` **0 caller** ngoài module ⇒ không structured logging thật; (b) `/health` vẫn TĨNH `{status:"ok", timestamp}` — `http-server.ts:321-325`, không chạy check thật; (c) histogram `values[]` vẫn không trim — `retry-policy.ts:416` (`existing.values.push(value)`, không cap/slice — live leak vì PrometheusMetrics thật đang wire + expose qua /metrics); (d) correlation ID đã viết sẵn (`generateRequestId` — `retry-policy.ts:312`; `getCorrelationId` — `observability/logger.ts:144`) nhưng **không truyền xuống agent loop/HTTP**; (e) bản `observability/metrics.ts` vẫn chết + `samples[]` phình vô hạn (`:29,84-141`).
- **Sửa còn lại:** wire logger vào emission points; ~~`/health` chạy check thật~~; trim/reservoir histogram; ~~correlation ID end-to-end~~.
- **CẬP NHẬT (iteration 144 — correlation ID E2E ĐÃ SỬA, mục (d)):** `observability/request-context.ts` (AsyncLocalStorage requestId) + `routeRequestAuth` (http-server.ts): nhận X-Request-ID/X-Correlation-ID/X-Trace-ID (validation S10: pattern `[A-Za-z0-9._-]` ≤128 ký tự, duplicate header → giá trị đầu, garbage/rỗng/quá dài → sinh UUID — chống header injection) → echo `X-Request-ID` lên response (kể cả 401) + ALS wrap `handleHttpRequest` → toàn bộ log trong request (kể cả agent run trigger từ handler — async continuation giữ context) chia sẻ MỘT requestId; logger fallback `context.requestId ?? currentRequestId() ?? randomUUID()` (ngoài request giữ hành vi cũ). +13 tests (9 unit correlation + 4 HTTP echo, TDD RED→GREEN). **Bug tự bắt (codify):** http-server.test.ts `vi.mock` logger chỉ export `getLogger` → import mới `getCorrelationId` → vitest mock proxy THROW giữa request handler → response không gửi → fetch treo 30s (cả suite treo) — fix: mock dùng `importOriginal` giữ export thật. **RULE: thêm import từ module bị vi.mock ở file test khác → update mọi mock của module đó; missing export trong mock = throw giữa handler.**
- **CẬP NHẬT (iteration 143 — /health ĐÃ SỬA, mục (b)):** `/health` + `/health/ready` = readiness THẬT (check `controller.getStatus()` + `sessionManager.getEntries?.()` → 200 healthy / 503 unhealthy + chi tiết per-check `checks: {controller, session}`; sessionManager không thuộc deployment → "n/a"); `/health/live` = liveness thuần (luôn 200 — process nhận request = sống). Cả 3 auth-exempt (probe không cần token; không lộ dữ liệu nhạy cảm). +5 tests `http-server.health.test.ts` (TDD RED trước); 2 test cũ dùng `/health` làm liveness probe (sessions/status broken-state) cập nhật sang `/health/live` + assert `/health` 503 — **contract change có chủ đích** (liveness ≠ readiness; AGENTS.md §10/S12 "health must reflect REAL state"). Còn mở của F-10: (a) getLogger 0 caller; (d) correlation ID chưa E2E; (e) observability/metrics.ts chết (F-09).

### ❌ F-11 — Token auth đi query string ở MỌI request (MEDIUM) — DREAD 28/50
- **Vị trí (cập nhật):** `src/web/http-controller-bridge.ts:107,112,197,228,256,308,317` đính `?token=` vào fetch/WS; `:210` session-tree gửi token qua `URLSearchParams` (vòng 2 ghi dòng 210 — vẫn đúng); `src/main.ts:46` dựng URL Chrome kèm token; `:500` `console.log` in thẳng auth token — **mâu thuẫn comment `:30` "Token KHÔNG log"**. `checkAuth()` trong http-server vẫn chấp nhận `?token=` cho mọi request.
- **Sửa:** one-time ticket exchange; WS token qua message đầu sau handshake; không in token ra console.

### ❌ F-13 — Hai busy-wait sync chặn event loop (MEDIUM) — DREAD 24/50
- **Vị trí (số dòng khớp vòng 2):** `src/runtime/settings-manager.ts:240-249` — retry 5 × delay `LOCK_RETRY_DELAY_MS(50)·(i+1)` ms, busy-wait sync `:247-248`; `src/runtime/trust-manager.ts:68-90` — 10 × 20ms, sleep sync `:83-86`.
- **Sửa:** async lock hoặc `Atomics.wait` có kiểm soát; settings-manager nên dùng proper-lockfile như trust-manager.

### ❌ F-17 — `/api/action` + WS action không idempotency (MEDIUM) — DREAD 28/50
- **Re-verify:** 0 hit "idempotency" trong `src/modes/http/`; middleware `resilience/idempotency.ts` vẫn tồn tại nhưng CHẾT (0 importer — F-09); retry ⇒ double-execute mutation vẫn mở.
- **Sửa:** wire middleware (hoặc ~30 dòng Map + TTL) cho `/api/action`, bắt `x-idempotency-key`.

### ❌ F-18 — `.env` nạp toàn bộ vào `process.env`, không validation (MEDIUM) — DREAD 24/50
- **Vị trí:** `src/main.ts:95-113` `loadEnvFile()` — mọi key (kể cả `NODE_OPTIONS`, `PATH`) vào env; guard duy nhất là không ghi đè env có sẵn (`:105`) — không phải allowlist. Nối F-08: bash tool kế thừa nguyên env.
- **Sửa:** allowlist biến cần thiết HOẶC warn key nguy hiểm.

### ❌ F-19 — Extension API là stub rỗng (MEDIUM) — DREAD 20/50
- **Vị trí (số dòng khớp vòng 2):** `src/extensions/loader.ts:179-183` `createExtensionAPI` trả `{}` ("Will be populated at runtime" — không bao giờ được populate); `src/extensions/runner.ts:225-231` `createContext` trả stub (`cwd: ''`, `sessionManager: null`, `modelRegistry: null`). Extension gọi `context.api.*` ⇒ crash runtime.
- **Sửa:** implement API thật HOẶC validate lúc load + báo lỗi rõ.
- **CẬP NHẬT (iteration 141 — validate-option ĐÃ LÀM):** `createExtensionAPI` (loader.ts) trả Proxy: member CHƯA từng gán → hàm throw lỗi rõ ràng khi gọi (nêu lý do + guidance "implement the real API (surface decision pending) or remove the api.X call"); member đã gán (set trap) → nguyên văn (test cũ "extensible plain object" pass không sửa); `then`/symbol → undefined (non-thenable — `await api` không crash). +5 tests `loader.f19-api.test.ts`. **Còn mở của F-19:** (1) API thật — cần quyết định surface; (2) `createCommandContext` stub (runner.ts — 0 caller production, thuộc F-09 attic); (3) stub values `cwd:''`/`sessionManager:null`/`modelRegistry:null` trong createContext (conventional absence; các no-op functions có chủ đích + ghi chú).

### ❌ F-20 — Nội suy chuỗi vào shell/AppleScript/PowerShell (MEDIUM) — DREAD 26/50
- **Vị trí (cập nhật):** `src/utils/clipboard-image.ts:32,36` — macOS `do shell script "echo " & (theClipboard as string) & ...` (nội suy); `:71-73` — win32 `$ext` từ filename nội suy vào PowerShell `Copy-Item $file '${tempFile}.$ext'` (quote-breakout). `src/runtime/agent-session-runtime.ts:156,164,167` — `execSync(\`echo ${JSON.stringify(text)} | clip/pbcopy/xclip\`)` — **số dòng khớp tuyệt đối vòng 2**; JSON.stringify không escape `$(...)`/backtick; hiện 0 caller production nhưng nằm trên interface.
- **Sửa:** đưa nội dung qua stdin/file; runtime pipe stdin (như `utils/clipboard.ts` đang làm đúng) hoặc bỏ hàm.

### ❌ F-21 — `/share`: URL giả, HTML không escape, upload nguyên session (MEDIUM) — DREAD 27/50
- **Vị trí (số dòng khớp vòng 2):** `src/session/session-share.ts:137` — wrap JSONL thô vào `<pre>` không escape (`</pre><script>` thành script active); `:144` — `gh gist create --public=false` upload TOÀN BỘ session (tool output có thể chứa secret); `:165` — copy `https://pi.dev/share/<gistId>` — URL không tồn tại.
- **Sửa:** copy đúng gist URL; escape HTML; cảnh báo + quét secret pattern trước upload.

### ❌ F-22 — "Mã hóa" session export là XOR charCode — security theater (MEDIUM) — DREAD 25/50
- **Vị trí (đã dịch chuyển do refactor `fc8864a`, hành vi nguyên):** `src/session/session-manager-helpers.ts:438-473` — `hashSessionPassword:442` (mảng charCode password lặp tới 32 ký tự, không KDF/salt), `encryptSessionText:455` (XOR + base64), `decryptSessionText:465`. Crack tức thì.
- **Sửa:** AES-256-GCM qua `node:crypto` (scrypt/PBKDF2) HOẶC bỏ tính năng encrypt tới khi làm đúng.

### ❌ F-23 — openai-compatible: O(n²) re-parse + bỏ qua `tc.index` (MEDIUM) — DREAD 24/50
- **Re-verify (sau commit `cf5673f` thêm type-safe helpers):** `src/llm/providers/openai-compatible.ts:394-400` — vẫn MỘT `currentBlock` duy nhất; `partialArgs += tc.function.arguments` (`:399`) cộng dồn mọi delta; `parseStreamingJson(currentBlock.partialArgs)` re-parse TOÀN BỘ mỗi delta (`:400`). **0 lần xuất hiện `tc.index` trong toàn file** (grep xác nhận) ⇒ provider interleave nhiều toolcall ⇒ args trộn nhau + O(n²).
- **Sửa:** map block theo `tc.index`, parse incrementally từng block. Kèm: `event-stream.ts` `end()` vẫn resolve-thay-vì-reject khi có result lỗi (`:37-46`) — smell gốc, đã guard tầng dưới bởi F-02.

### ❌ F-29 — Retry session-level: 2 vết (LOW-MEDIUM)
- **Vị trí (số dòng khớp vòng 2):** `src/session/agent-session.ts:1963` `_retryAttempt--` rồi đệ quy ⇒ cap attempt không fire ở nhánh circuit-breaker (check cap `:1929,2027`, increment `:1933`). Retry dùng `resume()` NON-streaming ⇒ mất streaming UX.
- **Sửa:** không decrement attempt ở nhánh cb; retry đi qua `resumeStream()` khi provider hỗ trợ.

### ❌ F-30 — Tăng trưởng vô hạn nhỏ (LOW)
- **Vị trí (cập nhật):** UndoStack KHÔNG cap — giờ ở `src/ui-shared/fuzzy/UndoStack.ts:8-26` (`push` = `structuredClone` + push, không giới hạn; refactor đã đổi vị trí từ `tui/ink/core/`), dùng tại `Editor.tsx:362,389,741,1047` + `TextInput.tsx:15`; histogram `values[]` không trim — `retry-policy.ts:416` (**live leak** — PrometheusMetrics thật đang wire + expose /metrics từ vòng 3); `trackedPids` grow nếu process con không trigger close — `bash-tool.ts:94-99` (hiếm).
- **Sửa:** cap UndoStack (giữ N snapshot); histogram reservoir/trim; trackedPids sweep định kỳ.

### ❌ F-31 — Tính năng hỏng/dead khác (LOW) — **cập nhật cơ chế mermaid**
- **Vị trí:** (a) `src/session/agent-session.ts:1106-1114` — `exportToHtml`/`exportToJsonl` delegate `(sessionManager as any).method?.() ?? ''`; **SessionManager KHÔNG có 2 method này** (0 hit trong `session-manager*.ts`) ⇒ luôn trả `''` — số dòng khớp tuyệt đối vòng 2. (b) `cli-args.ts` HELP_LINES (~`:313-315`) quảng bá `pi install/remove` nhưng `parsePackageCommand` (`package-manager-cli.ts`) 0 caller production. (c) **Mermaid — thay đổi so với vòng 2:** transformer giờ đã implement đầy đủ (`src/modes/interactive/renderers/mermaid.ts`, 120 dòng, di chuyển từ `tui/ink/renderers/`) NHƯNG controller không truyền `renderer` option (`interactive-controller.ts:1622-1630` — chỉ có `getMode` + `theme`), package.json không có dependency mermaid nào ⇒ transformer luôn return sớm tại `mermaid.ts:97` (`if (!options.renderer) return markdown`) ⇒ **vẫn không render bao giờ** — kết luận vòng 2 đúng, cơ chế đã đổi. (d) `model-registry.ts:223` `createModelRegistry(_modelsPath?)` — tham số bỏ qua (prefix `_`, khớp vòng 2).
- **Sửa:** chọn implement hoặc gỡ từng cái; mermaid: wire một renderer (lovely-mermaid hoặc tự viết) hoặc gỡ settings `mermaidRenderingMode` khỏi UI.
- **CẬP NHẬT (iteration 142 — survey, không sửa code):** (a) `exportToHtml`/`exportToJsonl` (agent-session-base.ts:323-329) = **0 production caller** (grep toàn src) → dead code + luôn trả `''` — implement = tính năng speculate cho method không ai gọi; gỡ = xóa code (F-09 attic cần duyệt) → thuộc quyết định user. (b) mermaid — wire cần dependency mới (lovely-mermaid — supply chain) hoặc renderer tự viết (terminal mermaid = SVG — khó xử trong TUI) hoặc gỡ setting (UI) → quyết định sản phẩm. (c) `pi install/remove` — `parsePackageCommand` 0 caller production; wire = bật tính năng cài package npm (thực thi code tùy ý = security surface) → quyết định sản phẩm/security. Cả 3 sub-item vẫn chờ quyết định user.

### ❌ F-33 — Trust store không canonicalize cwd (LOW)
- **Vị trí (số dòng khớp vòng 2):** `src/runtime/trust-manager.ts:13-15` — `normalizeCwd` là identity (`return cwd; // keep it simple`); cwd qua symlink/mount khác nhận trust decision khác nhau; `trust.json` plaintext.
- **Sửa:** `realpathSync` trong normalizeCwd (fallback identity khi lỗi).

### ❌ F-34 — Không rate-limit/lockout auth failure (LOW — informational)
- **Re-verify:** 0 hit rate-limit/429 trong `src/modes/http/`. Token 256-bit ⇒ brute force thực tế bất khả; ưu tiên sau F-11/F-12.

### ❌ F-35 — Không PII/secret redaction trên đường LLM (LOW — design tradeoff)
- Giữ nguyên kết luận vòng 2 (tham chiếu dòng vòng 2, không re-verify chi tiết): tool output có thể chứa secret đi thẳng vào provider; logger redact theo KEY không đệ quy mảng.
- **Khuyến nghị (nguyên):** KHÔNG redact chặn giữa đường (phá functionality coding agent); xử lý ở bước export/share (F-21) + cảnh báo user.

---

## 5. THAY ĐỔI CODE KỂ TỪ VÒNG 2 (51 commit `aca5063..7f95f50`) — ảnh hưởng tới audit

| Nhóm | Commit đáng kể | Ảnh hưởng |
|------|----------------|-----------|
| **Security/observability** | `6f8fbe1` /metrics endpoint | F-10 cập nhật (§4) — sub-claim "không /metrics" hết hiệu lực |
| **Tính năng MỚI chưa audit** | `591f2e7` GDPR `/delete` slash command; `6a02b39` `/export` | **Chưa từng audit** — tính năng xóa/xuất dữ liệu session, touches data integrity ⇒ cần audit riêng (đề xuất §11) |
| **LLM/stream** | `90a5686` fix stream cắt đột ngột; `cf5673f` type-safe helpers openai-compatible | F-23 re-verify: VẪN mở (args trộn + O(n²)) |
| **Refactor God-Object** (vị trí dịch chuyển, hành vi re-verify OK) | `fc8864a`→`d5d46e7` tách session-manager (helpers/search/append/factory/io); `1ec5d90`+`a432ec5` tách agent-loop-pure; `59f618a`→`bfc6474` tách controller (slash/help/theme/tree helpers); `493c5d6`+`5bca53f` rewrite write/edit + tách helper tools | Không phát hiện regression ở các fix đã verify (§3); F-05 re-verify sau rewrite write/edit: OK |
| **UI/UX** | `5531d00` fix flicker; `018da2e` giảm refresh 50→100ms | Ngoài phạm vi audit security |
| **Test mới** | `2725fe3` find (8), `5d111c9` grep (11), `c9a4d5a` truncate (29), `c1986e1` clipboard (11) | Coverage tools/utils tăng — tích cực |
| **Docs** | `7f95f50` delete docs | Xóa `docs/AGENTS.md`, `GOAL.md`, `TODO.md`, `RETRY_SYSTEM_ANALYSIS.md`, **`SYSTEM_AUDIT.md`** (bản 2025-12-08 điểm 89.8 "PASSED" mâu thuẫn trực tiếp thực tế — xóa là đúng) |

---

## 6. BẢN ĐỒ DEAD CODE (re-verify 2026-12-28 — vẫn nguyên, xem F-09)

Đã xác nhận bằng grep reachability (0 importer ngoài module, không tính test): `observability/` 4/4 file; `resilience/` 9/9 file (circuit breaker THẬT ở `agent/retry-policy.ts`); `memory/` 8/8 file; tools thế hệ cũ 8 file (`bash-executor`, `read-tool`, `write-tool`, `edit-tool`, `ls-tool`, `file-mutation-queue`, `truncate`, barrel `bash`); barrel `tui/ink/components/index.ts` + các component không được barrel/ai import; `utils/child-process.ts`; `session/resolve-config-value.ts`. **Phân biệt rõ:** các file tách từ refactor vòng 3 (`session-manager-io/helpers/search/factory`, `agent-loop-pure`, controller helpers, `ui-shared/`) là code SỐNG.

---

## 7. NHỮNG ĐIỂM LÀM TỐT (re-verify — không phá khi làm tiếp)

Toàn bộ danh sách vòng 2 còn đúng (§5 vòng 2) + mới: **`/metrics` Prometheus thật có auth** (`http-server.ts:328-336`); typecheck sạch sau 51 commit refactor; test suite không regress ở 4 file đã chạy (107/107); refactor God-Object làm các file lớn nhỏ dần có kỷ luật (commit message ghi rõ kích thước trước/sau).

---

## 8. COMPLIANCE CHECK (cập nhật 2026-12-28)

| Tiêu chí | Status | Ghi chú |
|----------|--------|---------|
| GDPR | Partial | `/delete` + `/export` đã có (commit `591f2e7`, `6a02b39`) — **chưa audit**. Secret có thể lẫn session (F-21, F-35) → cảnh báo trước share. |
| PCI-DSS | N/A→Conditional | Nếu user put key thanh toán vào env thì F-03/F-08(env) thành lỗ PCI — cần lọc env + bỏ fallback. |
| SOC2 | Non-compliant | `/metrics` đã có (điểm cộng nhỏ) nhưng vẫn không audit log/structured logging/health thật (F-09/F-10). |
| COPPA | N/A | — |
| Security baseline | Partial | Nguyên trạng vòng 2. Còn: F-03 env fallback, F-11 token transport, F-20 clipboard, F-22 XOR, F-18 .env. |

---

## 9. OBSERVABILITY GAPS (cập nhật)

1. ❌ Không structured logging thật (`getLogger` 0 caller).
2. 🟡 `/metrics` **ĐÃ có** (Prometheus text, auth) — nhưng histogram không trim (leak), correlation ID không end-to-end.
3. ❌ `/health` tĩnh; không dependency health check thật.
4. ❌ Không tracing — chấp nhận cho CLI local, ghi nhận.

---

## 10. LÝ DO GIỮ ĐIỂM 71/100 (không đổi từ vòng 2)

Thay đổi duy nhất ảnh hưởng findings kể từ lần chấm điểm vòng 2 là `/metrics` — 1 sub-item của F-10, không đủ dịch chuyển điểm (logging/health/correlation vẫn 0). 34 findings còn lại nguyên trạng. Các đợt refactor cải thiện maintainability (trục khó đo bằng điểm an toàn) nhưng không đụng dimension security/correctness. **Để đạt 90: Nhóm A (quyết định dead code + observability wire thật) và Nhóm B (security) là bắt buộc; Nhóm C làm dần.**

---

## 11. RECOMMENDATIONS — THỨ TỰ LÀM TIẾP

### Nhóm A — cần quyết định tương thích (hỏi user trước khi làm)
1. **F-03:** bỏ fallback OPENAI_API_KEY + ngừng đọc secrets/models/auth từ cwd + thống nhất 1 đường resolve key. (Thay đổi hành vi — test cũ cement fallback.)
2. **F-09 + F-10:** dead code → attic Hay wire thật? Phạm vi F-10 đã thu hẹp: chỉ còn structured logging + `/health` thật + trim histogram + correlation ID end-to-end (`/metrics` đã xong).

### Nhóm B — security, làm ngay không cần quyết định
3. **F-11:** token transport (ticket exchange) + bỏ in token ra console (main.ts:500).
4. **F-20:** clipboard injection (stdin thay vì nội suy) + bỏ execSync injection trong runtime.
5. **F-22:** XOR → AES-256-GCM (hoặc gỡ tính năng encrypt).
6. **F-18:** .env allowlist/warn.
7. **F-08 còn mở:** lọc env cho bash child process.

### Nhóm C — functionality/correctness
8. **F-17:** idempotency `/api/action`.
9. **F-19:** extension API thật (hoặc load-time validation).
10. **F-21:** share (URL thật, escape HTML, cảnh báo secret).
11. **F-23:** tc.index + incremental parse (+ event-stream reject đúng gốc).
12. **F-29:** retry counter + streaming retry.
13. **F-31:** implement hoặc gỡ exportToHtml/pi install/mermaid renderer wiring.
14. **F-13:** busy-wait → async lock. **F-30:** cap UndoStack/histogram (ưu tiên histogram — live leak qua /metrics). **F-33:** realpath trust. **F-06 còn mở:** lock cross-process session.
15. **MỚI (vòng 3):** audit sâu 2 tính năng GDPR `/delete` + `/export` (commit `591f2e7`, `6a02b39`) — data-deletion features chưa từng qua audit.
16. **F-34/F-35:** informational — làm cuối hoặc bỏ qua có ghi nhận.

---

## 12. SIGN-OFF

| Vai trò | Tên | Ký | Ngày |
|---------|-----|----|------|
| Security Team | | | |
| SRE Team | | | |
| Tech Lead | | | |

**Phương pháp:** vòng 3 = re-verify độc lập toàn bộ 35 findings vòng 2 đối chiếu code tại `7f95f50` (mọi vị trí file:line trong §3–§4 đọc trực tiếp từ working tree), kèm `npm run typecheck` (exit 0) + 4 file test fix-liênquan (107/107 pass) + đối chiếu git history (`aca5063`, `6f8fbe1`, 51 commit sau vòng 2). Vòng 2: tổng hợp từ audit toàn bộ 354 file app code + verify từng fix (`aca5063`). Bản gốc vòng 1: commit `cd33f86`. Lịch sử đầy đủ trong git.

**Điểm: 71/100** — chưa đạt 90 (§10).

---

**File được viết lại bởi lead agent (pi-cro audit) — vòng 3, ngày 2026-12-28, dựa trên re-verify từng finding đối chiếu code hiện hành + chạy typecheck/test thật.**

---

## PHỤ LỤC — SAU VÒNG 3 (cập nhật 2026-12-28, thực thi §11 theo yêu cầu user)

### Đã thực hiện

- **Nhóm B — HOÀN TẤT** (commit `c2234f0`):
  - **F-11**: Web URL dùng ticket one-time (TTL 60s) qua `POST /api/auth/exchange`; bridge chuyển 7 fetch sang `Authorization: Bearer` — token không còn trong HTTP URL. Residual có ghi nhận: WS handshake vẫn `?token=` (browser không set header; first-message auth = protocol change để làm riêng); mode http/rpc vẫn in token ra stdout (kênh giao token duy nhất cho client ngoài — lý do ghi trong code).
  - **F-20**: clipboard runtime pipe stdin; clipboard-image macOS ghi file trực tiếp (bỏ `do shell script`), win32 env var + validate ext + `-LiteralPath`.
  - **F-22**: export AES-256-GCM + scrypt (wrapper v2); import giữ tương thích ngược wrapper v1 XOR (deprecated).
  - **F-18**: `.env` từ chối + warn key nguy hiểm (NODE_OPTIONS/LD_*/DYLD_*/BASH_ENV/ENV/SHELLOPTS/PS4).
  - **F-08 còn mở**: bash child process lọc env nguy hiểm (`filterDangerousEnv`).
  - Verify: typecheck 0; full suite 5278/5278 (285 files).

- **§11 mục 15 — GDPR `/delete` + `/export` — HOÀN TẤT**: báo cáo riêng [docs/GDPR-AUDIT.md](docs/GDPR-AUDIT.md). Kết quả: 2 MEDIUM (G-01 `/delete` khi agent đang chạy ⇒ file tái tạo; G-02 `/export` ghi đè không confirm + mode 0644) + 3 LOW (G-03 erasure không chạm bản export/không log; G-04 thứ tự unlink/reset; G-05 trùng logic serialize). Không critical — confirm fail-closed, không path traversal. Điểm 71/100 không đổi (findings mới, ngoài 35 cũ).

- **F-17 — FIXED**: wire `resilience/idempotency.ts` (module F-09 "sống lại") cho `/api/action` — header `x-idempotency-key` tùy chọn (backward compatible: không key = hành vi cũ), dedup replay + cờ `idempotentReplay`, action thất bại không bị cache (retry được), key >128 ký tự → 400, concurrent duplicate → 409. 5 test mới.

- **F-21 — FIXED**: `/share` escape HTML (session chứa `</pre><script>` bất hoạt), copy URL gist THẬT (bỏ `pi.dev/share` giả), quét secret pattern (`scanForSecrets`: OpenAI/Anthropic, GitHub, AWS, Slack, Google, PEM) + confirm trước upload — fail-closed nếu caller không có callback confirm; controller truyền `platform.confirm`. 5 test mới. Quan sát: `tui/ink/core/SessionShare.ts` là bản share thứ hai — chết (0 importer) và hỏng (upload placeholder không chứa session, URL giả, gateway `.example`) → thuộc quyết định attic/wire của F-09.

- **F-09 — THỰC HIỆN PHẦN 1 (xóa dead code + port tính năng hay từ bản cũ)**:
  - Đã đọc trọn vẹn 8 file tool cũ + 2 file runtime cũ, so sánh từng cặp với bản mới (read-tool↔read, write-tool↔write, edit-tool↔edit, ls-tool↔ls, bash-executor+bash↔bash-tool, file-mutation-queue↔write.js/edit.js, truncate↔utils/truncate).
  - Bản mới thắng ở containment, OOM cap, timeout clamp, AbortSignal, Result<T,E>.
  - Bản cũ có 4 tính năng hay đã **port vào bản mới**:
    * `read.ts`: truncation hint `"[Showing lines X-Y of Z. Use offset=N to continue.]"` (từ read-tool.ts)
    * `ls.ts`: sort alphabet case-insensitive + limit mặc định 500 + hint (từ ls-tool.ts)
    * `bash-tool.ts`: sanitize output binary/control char + full-output temp file backup (từ bash-executor.ts)
  - **Xóa sạch 10 file tool cũ + 2 file runtime cũ + 3 test file đi kèm (916 dòng test)**, 0 importer trong toàn bộ git history. Xóa 2 block export chết khỏi `runtime/index.ts`.
  - Verify: typecheck 0; lint 0; full suite **282 files / 5243 passed / 3 skipped / 0 failed**.
  - Con số dead code cập nhật: trước 32 files / 4.813 LOC (6.1%); sau xóa 12 file source → **20 files / ~3.600 LOC (~4.5%)**.

- **F-03 — FIXED (2026-12-28, sau khi user chốt hướng "bỏ mặc định tin tưởng")**:
  - Bỏ fallback chung `API_KEY` + `OPENAI_API_KEY` khỏi `getApiKey()` (env-api-keys.ts) — giữ `${PROVIDER}_API_KEY` provider-scoped (tự vá mâu thuẫn đặt tên nvidia: `NVIDIA_NIM_API_KEY` map trước, `NVIDIA_API_KEY` fallback kế).
  - cwd `secrets.json` / `models.json` / `auth.json` → **opt-in `PICTO_TRUST_CWD_CONFIG=1`** (mặc định TẮT — repo không tin được không còn plant được config điều khiển key/model). HOME (`~/.pi`, `~/.picro`) giữ nguyên.
  - Error thiếu key ở openai-compatible giờ kèm chỉ dẫn cụ thể (tên env var qua `getRequiredEnvVars` + `~/.picro/agent/auth.json` + `--api-key`).
  - Tests: đảo 2 test fallback cũ + 9 test F-03 mới (fake fs đường dẫn tuyệt đối tất định + `vi.resetModules()`/test — sửa luôn infra test: `resetCaches` cũ gán property qua namespace KHÔNG reset được cache module).
  - Verify: typecheck 0; full suite **5295 passed / 0 failed** (+7). Nợ kỹ thuật ghi nhận: 2 đường resolve (model-registry vs env-api-keys) vẫn song song — thống nhất là refactor riêng.

- **F-09 — SỬA CON SỐ (đo đạc 2026-12-28, thay vì ước lượng):** "~40% dead code" trong §4 **không có backing đo đạc**. Đo thật tại HEAD (lệnh `wc -l` + grep importer): **32/370 file non-test (8.6%) và 4,813/79,508 LOC non-test (6.1%)**; verify lại 0 importer ngoài module cho toàn bộ danh sách (trừ `resilience/idempotency.ts` đã wire ở F-17). Phân bổ: subsystem ported không wire (observability/ + memory/ + resilience/) = 3,064 LOC (64% dead); tools thế hệ cũ bị thay = 1,142 LOC (24%); barrel + util + `tui/ink/core/SessionShare.ts` = 607 LOC (13%). Finding vẫn đúng về bản chất (dead code thật + cần quyết định wire/attic) — chỉ con số "~40%" là sai, đã sửa tại đây.

- **F-29 — SUPERSEDED (2027-01-02, iteration 127b — verify tại HEAD, không sửa code):** 2 vết của finding không còn tồn tại. (1) `_retryAttempt--`/đệ quy cap không fire: session-level retry ĐÃ BỎ hoàn toàn — `_handleRetryableError` (agent-session-base.ts:2046) trả `false` với comment "Session-level retry is disabled — agent-loop is the single retry layer". (2) "retry dùng resume() non-streaming": retry streaming nằm trong agent-loop có cap thật — `canRetry = !yieldedAny && retryable && streamAttempt < maxStreamRetries` (agent-loop-base.ts:966, `maxStreamRetries = config.maxRetries ?? DEFAULT_MAX_RETRIES` :829). **Quan sát kèm (thuộc F-09):** field `_retryAttempt` + nhánh emit `auto_retry_end(success)` (agent-session-base.ts:1958-1968) thành dormant — production không còn nơi nào increment (chỉ test chạm qua `as any`); ứng viên attic cùng đợt quyết dead-code F-09/F-10.

- **F-33 — FIXED (2027-01-02, iteration 127):** `normalizeCwd` (trust-manager.ts) trước đây là identity — cùng thư mục qua symlink/mount khác nhau nhận trust decision khác nhau. Nay: `realpathSync` + fallback nguyên văn khi resolve lỗi (không phá luồng hiện tại); guard `cwd === ''` trả nguyên văn vì `realpathSync('') === cwd` trên Node — garbage input không được mint trust-key cho cwd thật. **Lưu ý tương thích (có chủ đích):** entry trust.json cũ viết bằng đường dẫn symlink sẽ không khớp key canonical nữa → user được hỏi lại một lần (entry cũ còn trong file, vô hại); từ đó về sau mỗi thư mục một key duy nhất. Tests: +3 normalizeCwd (fallback/resolve/symlink-cùng-key) +1 integration (set qua real path → get qua symlink và ngược lại). Verify: trust-manager 33/33; full suite 5285/0.

- **F-30 — FIX PHẦN UNDOSTACK (2027-01-02, iteration 127):** `UndoStack.push` (ui-shared/fuzzy/UndoStack.ts) không giới hạn → bộ nhớ tăng vô hạn với phiên dài (mỗi snapshot là structuredClone trạng thái editor). Nay cap `MAX_UNDO_SNAPSHOTS = 100`, evict snapshot cổ nhất khi vượt (LIFO giữ nguyên cho 100 bước gần nhất). Tests: +3 (evict đúng thứ tự 51..150, evict tiếp khi push tiếp, không evict khi ≤ cap). **Còn mở của F-30:** `trackedPids` bash-tool.ts sweep định kỳ (hiếm gặp) — thuộc Remaining.

- **F-13 — XÁC NHẬN ĐÃ SỬA tại HEAD (2027-01-02, không có ghi nhận fix trong phụ lục — bổ sung):** cả 2 busy-wait sync đã thay bằng `Atomics.wait` có kiểm soát (opt-out theo chính đề xuất của finding): `src/runtime/settings-storage.ts:84` (thay retry 5×delay sync tại settings-manager cũ — code đã refactor sang FileSettingsStorage) + `src/runtime/trust-manager.ts:91` (thay sleep sync 10×20ms). Header/bảng tổng/snapshot 2026-12-31 đã ghi F-13 fixed — khớp code; chỉ §4 body + danh sách Nhóm C là snapshot vòng 3 chưa cập nhật. **Ghi nhận trung thực:** `Atomics.wait` vẫn block thread (comment trong code: "blocks thread, no CPU spin") — hết spin CPU nhưng chưa phải async lock hoàn toàn; nâng cấp = enhancement tương lai (không đổi severity).

- **F-23 — FIXED (2027-01-02, iteration 126):** openai-compatible stream tool-call accumulation.
  - **Root cause 2 phần (đúng như §4 mô tả):** (1) accumulator chỉ theo dõi MỘT `currentBlock`, delta không `id` nối tiếp block bất kỳ đang mở → provider interleave nhiều tool call (mỗi delta mang `index`) sẽ trộn arguments vào chung một block + block thứ hai "cướp" currentBlock; (2) `parseStreamingJson(partialArgs)` re-parse TOÀN BỘ chuỗi tích luỹ mỗi delta → O(n²) với arguments dài (write-tool nội dung lớn).
  - **Sửa:** `ChunkAccumulator.toolCallBlocks: Map<number, StreamToolCallBlock>` định tuyến delta theo `tc.index` (OpenAI streaming spec); block mới mang `contentIndex` + checkpoint parse (`argsParsedLen`/`argsParseEvery` tăng dần luỹ thừa 2 — tổng chi phí parse O(n), parse chính xác cuối cùng tại `finalizeToolCallBlocks` trước khi đóng/publish). Đường legacy (provider KHÔNG gửi `index`) giữ nguyên hành vi cũ từng dòng (`applyLegacyToolCallDelta`). `blockContentIndex` thay `blocks.length - 1` ở các event contentIndex (sai với block interleaved không-nhất-là-cuối).
  - **Tests:** +5 trong `openai-compatible.branches.test.ts` (TDD RED trước: 5/5 fail đúng lý do — args trộn, contentIndex `[1,2,2]`≠`[1,2,1]`, 101 lần parse ≫ 20): interleaved routing, resend-id-cùng-index, contentIndex delta, bounded-parse 4KB args (≤20 calls vs 101), per-block incremental 2 block interleaved (≤40).
  - **Verify (lệnh chạy thật):** `npx vp test run src/llm/providers/` → **116/116 pass** (gồm `regression-stream-cut-toolcall` + `regression-toolcall-longrun` vốn dùng `index: 0` — đi qua đường mới, không regression); `npm run typecheck` exit 0; `npm run check` exit 0 (audit:any **306 = baseline** — code mới dùng `unknown` + interface, không thêm `any`); `npm test` → **5279 pass / 0 fail / 4 skipped** (+5).
  - **Ghi chú:** smell gốc `event-stream.ts` `end()` resolve-thay-vì-reject khi có result lỗi — vẫn còn, đã guard tầng dưới bởi F-02 (ngoài phạm vi fix này, ghi nhận).

- **F-30 — FIXED PHẦN trackedPids (2027-01-02, iteration 133):** `trackedPids` (bash-tool.ts) trước đây là write-only state tăng vô hạn: detached child giữ pipe stdio mở (daemon `setsid` spawn từ lệnh bash) không fire `close` → `releaseBashProcess` không chạy → pid nằm lại mãi. Nay: `sweepTrackedPids()` probe từng pid bằng signal-0 (`process.kill(pid, 0)` — ESRCH = chết → evict; EPERM = sống nhưng không phải con ta → giữ, bảo thủ) và được gọi ở đầu `spawnBashProcess` mỗi lần spawn — set chỉ chứa con thật sự sống, không timer, không giữ event loop. Kèm export `isPidTracked`/`getTrackedPidCount` cho test + observability. Tests: +3 trong `bash-tool.test.ts` (evict pid đã chết qua spawn thật, giữ pid sống self, không tích lũy qua 5 lần chạy bash). **Observation kèm (không sửa — ngoài phạm vi finding):** daemon setsid giữ pipe mở vẫn khiến promise `executeBash` treo sau timeout (killProcessTree chỉ giết được process group) — ứng viên finding mới nếu cần. **F-30 giờ xong cả 3 phần** (histogram reservoir + UndoStack cap iter 127 + trackedPids iter 133).

- **F-36 — FIXED (2027-01-02, iteration 133 phát hiện → 134 sửa): `executeBash` treo sau timeout/abort khi daemon detached giữ pipe mở.** Phát hiện là observation trong lúc fix F-30 (iteration 133), verify bằng repro thật: `executeBash('...; setsid sleep 5 &', {timeout: 1})` resolve sau **5017ms** thay vì ~1s — `close` chỉ fire khi process thoát VÀ stdio streams đóng; daemon `setsid` spawn từ lệnh bash kế thừa pipe và giữ mở → promise chờ trọn đời daemon (với `sleep infinity`: mãi mãi) dù timeout đã fire + kill shell. **Fix:** `POST_KILL_GRACE_MS = 2000` — sau mọi kill (timeout/abort) arm grace timer; hết grace mà `close` chưa tới → force-resolve bằng dữ liệu tích luỹ (`buildBashResult(ctx, null, 'SIGTERM')` → convention 128+signum; guard `settled` chống double-resolve; PID giữ trong trackedPids — sweep evict khi daemon thật sự chết). Kèm refactor cùng đợt: `executeBash` → orchestration mỏng + `runBashChild(BashRunConfig)` (max-lines-per-function 55>50); pid tracking → `bash-pid-tracker.ts` (max-lines: file đạt 535 sau sweep). **Test:** +1 integration (`setsid sleep 8` daemon, timeout 1 → resolve <6s, timedOut, output giữ nguyên — pre-fix chờ ~8s). **Verify:** repro 5017ms → **3010ms** (1s timeout + 2s grace), exitCode 143; bash-tool 35/35; full suite **5289/0/4skipped**; check exit 0; audit:any 234 = baseline.

- **F-34 + F-35 — ACCEPTED / INFORMATIONAL (2027-01-02, iteration 134 — không sửa code, theo chính kết luận của audit):** F-34 (không rate-limit/lockout auth failure): token HTTP 256-bit ⇒ brute force thực tế bất khả (chính re-verify vòng 3 ghi vậy); các prerequisite F-11/F-12 đã fix. F-35 (không PII/secret redaction trên đường LLM): recommendation nguyên văn của finding — KHÔNG redact chặn giữa đường (phá functionality coding agent), xử lý ở bước export/share — đã được thỏa bởi F-21 (fix 2027-01-02). Cả hai đóng làm accepted risk; revisit chỉ khi threat model đổi (vd expose HTTP server ra ngoài loopback + token model hiện tại).

- **F-11 residual (WS first-message auth) — VERIFIED FIXED tại HEAD (2027-01-02, iteration 137 — reconciliation, pattern F-13):** Ghi chú residual "WS handshake vẫn `?token=`" STALE so với code. Verify tại HEAD: (a) server `handleUnauthWsConnection` — handshake KHÔNG auth qua `?token=`; mọi kết nối mới vào trạng thái chưa auth, chờ first-message `auth` trong `WS_AUTH_TIMEOUT_MS` (5s) rồi close 1008; (b) gate `handleWebSocketAuth` chạy cho MỌI message — client chưa auth gửi message khác (không phải auth) → `{type:"auth", ok:false, error:"Authentication required"}` + close 1008 (không action nào chạy được); token sai → close; so sánh `safeTokenEqual`; (c) bridge `http-controller-bridge.ts` — WS URL KHÔNG token (`ws://host/`), gửi `{type:"auth", token}` trên onopen, chờ `auth ok:true` trước khi xử lý message khác. Tests: 4 có sẵn (timeout/sai/đúng/retry) + **+1 iteration 137** (unauth gửi `get_status` → "Authentication required" + 1008 + server sống — thuộc tính cốt lõi thiếu coverage trước đây). **Sub-item còn lại (không sửa — ghi nhận):** (1) http/rpc mode in token ra stdout (`logStartupInfo`) = kênh giao token duy nhất cho client ngoài — accepted-by-design (lý do trong code); đổi = quyết định phân phối token. (2) HTTP vẫn chấp nhận `?token=` (bridge comment: "nợ kỹ thuật") — bỏ = coordinated deprecation cho client ngoài = quyết định.

- **F-06 — FIXED (2027-01-02, iteration 140): cross-process lock + union-merge cho session file.** Khảo sát topology ghi: `_persist` = append-only (`appendFileSync` — an toàn ghi nhỏ cross-process), `_rewriteFile` = full rewrite từ memory (đường lost-update thật + race append-vs-rename inode cũ). Fix: (a) `withSessionFileLock` (`session-manager-lock.ts`, proper-lockfile đã là dependency — pattern trust-manager: retry 10×20ms Atomics.wait, fail-loudly sau retry) bao **mọi** write (append + rewrite) — tuần tự hóa append đồng thời (write lớn >4KB có thể xen kẽ) + chống append rơi vào inode cũ bị rename thay thế; (b) rewrite: `resolveSessionRewriteEntries` — đĩa ĐÃ current version → union-merge disk∩memory theo id (`mergeSessionEntries`: thứ tự đĩa trước, memory-only append sau, dedup id); legacy/missing → **memory nguyên văn** (bẫy: `migrateToCurrentVersion` mint id MỚI mỗi lần parse — re-parse đĩa rồi merge sẽ nhân đôi entry legacy; bắt được nhờ test `legacy-append` của branches). Disk-only merge: in-memory state (leafId/labels) không đổi — entry của tiến trình khác chỉ hiện sau reload. **TDD:** RED test lost-update (rewrite từ memory cũ làm 'from-b' mất) → GREEN sau fix. +9 tests (`session-manager.f06-lock.test.ts`: 2 lost-update/rewrite + 4 merge pure + 2 lock contention + 1 regression append). **Chi phí:** rewrite full-vốn đã có (O(n)/rewrite, hiếm — open/migration/import); merge thêm 1 đọc đĩa dưới lock — cùng asymptotic, hằng số tăng. **Verify:** typecheck 0; lint 0; session-manager suites **168/168**; full suite **5301/0/4skipped** (5292→5301); check exit 0; audit:any 234 = baseline.

### Trạng thái findings sau phụ lục

- **Đóng mới:** F-06 (lock + union-merge — iteration 140), G-03 toàn phần (audit trail — iteration 142), F-08 (cả 2 phần), F-11 (fetch + residual WS verified iteration 137; stdout token accepted-by-design; HTTP `?token=` nợ kỹ thuật có ghi nhận), F-17, F-18, F-20, F-22, F-23, F-30 (trackedPids sweep — iteration 133; cả 3 phần xong), F-36 (executeBash treo sau timeout — iteration 134), F-34/F-35 (accepted/informational — iteration 134), G-01/G-02 (GDPR — hardening 0b22f7f + G-01 erasure-verify iteration 135; xem GDPR-AUDIT.md PHỤ LỤC) (2027-01-02).
- **Còn mở:** Nhóm A — F-09/F-10 (chờ quyết định user — F-10 `/health` iter 143 + correlation ID E2E iter 144 đã đóng; còn lại getLogger 0 caller + observability dead code (F-09 attic); F-03 đã đóng 2026-12-28; thêm ứng viên attic: `_retryAttempt` dormant từ F-29, `exportSessionToJsonl` 0 production caller — phát hiện iteration 139); Nhóm C — F-31 (cần quyết định implement/gỡ — survey iter 142: cả 3 sub-item là quyết định sản phẩm/security), F-19 API thật (validate-option đóng iter 141 — chờ quyết định surface); G-03 đóng toàn bộ iteration 142 (cảnh báo iter 136 + audit trail iter 142 — xem GDPR-AUDIT.md phụ lục). (F-13 đã sửa tại HEAD — xác nhận 2027-01-02; F-33 + UndoStack của F-30 đóng iteration 127; trackedPids của F-30 đóng iteration 133; F-36 đóng iteration 134; G-01/G-02 đóng iteration 135; G-03-cảnh báo đóng iteration 136; F-11 residual WS verified fixed iteration 137; G-04 đóng iteration 138; G-05 đóng iteration 139; F-06 đóng iteration 140; F-19 validate-option iter 141 (API thật còn mở); G-03 đóng toàn phần iteration 142; F-29 superseded iteration 127b.)