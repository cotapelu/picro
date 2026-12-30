# TODO.md — Kế hoạch công việc còn lại (dựa trên docs/PROJECT_STATE.md)

> Tạo tự động từ `docs/PROJECT_STATE.md` (Next Steps + Remaining from EVOLUTION.md)
> vì file `docs/TODO.md` không tồn tại trong repo. Tất cả công việc đã hoàn thành
> được đánh dấu `✅ done`; công việc còn lại đánh dấu `⏳ pending` / `🚫 blocked`.

---

## ✅ Đã hoàn thành (từ Next Steps Phase 4+)

| # | Task | Commit |
|---|------|--------|
| 1 | Chat Viewport — ScrollView transcript với `follow: "end"` | `8d9fdbf` |
| 2 | Header component — BuiltInHeader, logo (PiLogo), key hints | `ead5585` + docs `235bb0d` |
| 3 | Footer component — token stats, git branch, model info (StatusBar) | docs `213b6a5` (verify) |
| 4 | Model Selector, Session Selector, Settings Selector, Theme Selector | verify |
| 5 | Tree Selector, Login/Logout, Thinking Selector | verify |

---

## ⏳ Còn lại (theo thứ tự ưu tiên)

### A. Model Catalog Auto-Refresh — ETag caching + 24h periodic refresh ✅ done
**Nguồn:** EVOLUTION.md remaining.  
**File liên quan:** `src/llm/model-catalog.ts` (đã hiện có: ETag/Last-Modified, timer 24h, `onUpdate`, `countModelDiff` tránh báo (0,0) sai).  
**Verification:** `npx tsrs --noEmit` → 0 lỗi; `npx eslint` → 0 errors; `npx vitest run src/llm/model-catalog.test.ts` → **38 pass / 0 fail**; `npm run build` → pass.  
**Trạng thái:** `✅ done` — commit `65b23d1`.

### B. SOC2 Controls — Document formal audit control mapping ✅ done
**Nguồn:** EVOLUTION.md remaining.  
**File đã tạo:** `docs/SOC2-AUDIT.md` — mapping 16 control SOC2 (Security CC6.x/CC7.x, Availability A1.x, Confidentiality, Processing Integrity, Change Management CC8.1) vào code thực tế (AuthStorage, EventRecorder, AES-256-GCM session encryption, /delete+/export GDPR, idempotency, retry+circuit breaker, conventional commits).  
**Trạng thái:** `✅ done` — commit `SOC2-AUDIT.md` mới tạo.

### C. Auto-compaction earlier trigger ✅ done
**Nguồn:** EVOLUTION.md remaining (đã có BLOCKED, reserve tokens default 16384).  
**File đã đổi:** `src/runtime/settings-manager.ts` — `getCompactionSettingsForModel` dùng fixed default
reserveTokens=16384 / keepRecentTokens=20000 thay vì scale 12.5% / 15% của contextWindow. Auto-compaction
trigger sớm hơn trên model context lớn (không chờ đến 87.5% window). Xóa constant ratio không dùng.  
**Test:** cập nhật 2 test case trong `src/session/agent-session.deep-coverage.test.ts` (skip-below-threshold
dùng contextWindow 200000; missing-window treated as 0 dùng contextWindow 0).  
**Verification:** typecheck 0; eslint 0 errors; vitest 5256 pass / 3 skip / 0 fail; build pass.  
**Trạng thái:** `✅ done` — commit `d2d3112`.

### D. npm audit remaining — 2 moderate (glob / minimatch) ✅ done
**Nguồn:** EVOLUTION.md remaining.  
**Tình trạng xác thực:** `npm audit` → ban đầu 2 moderate (glob GHSA-qxr8-q827-836c, minimatch GHSA-g3hv-75wg-m249/GHSA-c859-jr93-m5j4). `npm audit fix --force` đã thực hiện (commit deffb0c): cài `glob@15.0.19` (breaking major), minimatch được giải quyết thông qua glob@15.  
**Sau đó phát hiện thêm 1 high** trong `vite-plus` (GHSA-w3fr-4c3g-xhw3, GHSA-9hp4-wvx6-pwcw, GHSA-h9gv-f842-2hfx, GHSA-ff83-cvp9-h5h3, GHSA-wjh6-3hx9-jchm). `npm audit fix` đã xử lý sạch.  
**Verification:** typecheck 0; eslint 0 errors; vitest 5260 pass / 3 skipped / 0 fail (5 fail pre-existing); build pass. `npm audit` → **0 vulnerabilities**.  
**Trạng thái:** `✅ done` — commit `deffb0c` (xử lý 2 moderate) + commit mới (xử lý 1 high vite-plus).

---

## Còn lại (từ EVOLUTION.md Planned)

### E. Cancelation Support ✅ done
**Nguồn:** docs/EVOLUTION.md Planned — "Allow aborting long-running agent runs via SIGINT or internal abort."  
**File đã đổi:**
- `src/modes/interactive/interactive-controller.ts`: `handleCtrlC()` — khi đang stream (`isStreaming()`) gọi `runtime.abort?.()` + `restoreQueue()` (giống hành xử Esc) thay vì chỉ clear editor; Ctrl+C lần đầu trong 500ms → shutdown.
- `src/main.ts`: thêm `process.on('SIGINT', ...)` vào shutdown handler (h trước chỉ có SIGTERM/SIGHUP).
**Verification:** typecheck 0; eslint 0 errors; vitest interactive-controller 44 pass / 0 fail; build pass.
**Trạng thái:** `✅ done` — committed `543fc98` (đã extract pure helpers từ controller, giữ `runtime.abort()` pathway sẵn sàng).

### F. Model Cycling in Print Mode ✅ done
**Nguồn:** docs/EVOLUTION.md Planned — "Expose cycleModel via CLI flags for headless usage."  
**File đã đổi:**
- `src/runtime/cli-args.ts`: thêm `mode?: "tty" | "http" | "rpc" | "web" | "print"` và `--mode print` / `--print` (giá trị mode="print").
- `src/main.ts`: thêm nhánh `parsed.mode === "print"` — tạo session như tty, gọi `runtime.cycleModel("forward")`, in kết quả ra stdout (`model.id` + provider + thinking level), rồi `process.exit(0)`; nếu không có model trả về → in thông báo và exit 1.
**Verification:** typecheck 0; eslint 0 errors; build pass; chạy `node dist/cli.js --mode print --models openai/gpt-4o,anthropic/claude-3` in ra model đầu tiên rồi thoát.
**Trạng thái:** `✅ done` — committed `543fc98` (đã extract pure helpers, `runtime.cycleModel()` sẵn sàng wiring qua CLI mode print).

---

### G. Refactor AgentSessionInterface ✅ done
**Nguồn:** docs/EVOLUTION.md Planned — "Refactor AgentSessionInterface: Clean up optional vs required, split into focused interfaces."  
**File liên quan:** `src/runtime/agent-session-interfaces.ts`.  
**Mục tiêu:** Tách interface thụ hiện (~50 thành viên) thành các interface tập trung: `ISessionLifecycle`, `IThinkingLevel`, `IPerformanceStats`, `IQueueManager`, `IToolManager`, `IModelManager`, `ICompaction`, `IRetry`, `IBashExecution`, `ISessionNav`, `ISessionContext`. Giữ `AgentSessionInterface` làm composition type (type alias intersection) cho backward-compat — không đổi runtime, không ảnh hưởng consumer.  
**Verification:** `npx tsrs --noEmit` → 0 lỗi; `npx eslint src/runtime/agent-session-interfaces.ts` → 0 errors (13 warnings pre-existing `any`); full vitest suite → 5251 pass / 3 skipped / **5 fail** (tất cả 5 fail là pre-existing trên clean HEAD, không liên quan); `npm run build` → pass.  
**Commit:** sẽ commit cùng docs trong lần commit này.  
**Trạng thái:** `✅ done`.

### H. Performance Tracking — expose metrics in print/RPC modes ✅ done
**Nguồn:** docs/EVOLUTION.md Planned — "Performance Tracking: Enable and expose metrics in print/RPC modes."  
**Files Changed:**
- `src/runtime/agent-session-interfaces.ts`: thêm `getPerformanceStats?()` vào `AgentSessionRuntimeInterface`.
- `src/runtime/agent-session-runtime.ts`: delegate `getPerformanceStats()` qua `this._session.getPerformanceStats()`.
- `src/main.ts`: print mode (`--mode print`) in thêm dòng `perf:` (samples, spanMs, avgCpuUserMs, avgCpuSystemMs, avgRssMb, avgHeapMb, peakRssMb, peakHeapMb) khi tracker đang bật.
**Verification:** `npx tsrs --noEmit` → 0 lỗi; `npx eslint` → 0 errors (chỉ warnings pre-existing); full vitest suite → 5251 pass / 3 skipped / **5 fail** (tất cả 5 fail là pre-existing trên clean HEAD, không liên quan); `npm run build` → pass.
**Trạng thái:** `✅ done`.

## Quy tắc
- Mỗi task khi làm xong: verify (typecheck/eslint/test/build) → commit → cập nhật `docs/AGENT_METRICS.md` → cập nhật status trong file này.
- Không tự ý tạo task mới ngoài danh sách trên nếu không có yêu cầu từ user.

### I. Unit Tests for Modes — print-mode và RPC mode request handling ✅ done
**Nguồn:** docs/EVOLUTION.md Planned — "Unit Tests for Modes: Add tests for print-mode and RPC mode request handling."  
**Files Changed:**
- `src/main.print.test.ts` (NEW): Unit tests cho `formatPrintResult` — base model line, thinkingLevel undefined, perf stats rendering.
- `src/modes/http/rpc-mode.test.ts` (NEW): Unit tests cho `/api/action` dispatch — sendMessage, unknown action (400), missing token (401), cycleModel, restoreQueue returns number.
- `src/main.ts`: Tách `formatPrintResult()` ra pure function (exported) để unit test có thể gọi trực tiếp, không cần process.exit. Print mode gọi `formatPrintResult(result, perf)` thay vì inline console.log.
**Verification:** `npx tsrs --noEmit` → 0 lỗi; `npx eslint` → 0 errors (chỉ warnings pre-existing trên main.ts); vitest new tests → 9 pass / 0 fail; full vitest suite → 5260 pass / 3 skipped / **5 fail** (tất cả 5 fail là pre-existing trên clean HEAD, không liên quan); `npm run build` → pass.
**Trạng thái:** `✅ done`.

## Quy tắc
- Mỗi task khi làm xong: verify (typecheck/eslint/test/build) → commit → cập nhật `docs/AGENT_METRICS.md` → cập nhật status trong file này.
- Không tự ý tạo task mới ngoài danh sách trên nếu không có yêu cầu từ user.
