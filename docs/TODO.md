# TODO.md — Kế hoạch công việc còn lại của Picro

> Theo ARCH.md §10.2: "Tài liệu liên quan: TODO.md — kế hoạch tách UI khỏi backend cho Web mode."  
> Theo PROJECT_STATE.md: "Tạo docs/TODO.md với danh sách full công việc còn lại (fix 420 lint errors + refactor 7 God Object class)."  
> Theo ORDRE §21.6: File này phải tồn tại và được cập nhật sau mỗi task.

---

## 1. KẾ HOẠCH TÁCH UI KHÔNG BACKEND (Web mode unification)

Từ ARCH.md §10.3 (3 rào cản kiến trúc):

| # | Rào cản | Trạng thái | Hướng xử lý |
|---|---------|-----------|-------------|
| 1 | Contract đồng bộ 100% — 0/15 API `get*` trả `Promise` | ⏳ Chưa làm | Thêm `ready?(): Promise<void>` vào contract; `GET /api/state` pre-fetch + cache. Ink không sửa gì. |
| 2 | `getMarkdownTransformers()` trả **function** | ⏳ Chưa làm | Backend trả metadata; Web dùng `renderers/mermaid.ts` dùng chung. Transformer extension chỉ báo "không khả dụng". |
| 3 | Controller gọi ngược vào view | ⏳ Đang làm (phần import tui/ink ✅ xong) | Đảo chiều: backend phát WS command (`editor.clear/setText/insert`), Web tự thực thi. `handleCtrlZ`/`setTerminal`/`onShutdown` → no-op trên Web. Phần import tui/ink (getTheme, ProgramStatusReporter) đã tách ra neutral types + program-status.ts. Còn WS command inversion. |

**Bước 2d→6 (đã hoàn tất Iteration 37-40):**
- ✅ Contract trung tính: `modes/interactive/types.ts`, `controller-bridge.ts`, `renderers/`
- ✅ Backend nhận adapter env/fs/platform
- ✅ ui-shared extraction (11 nhóm, độc lập tui/ink)
- ✅ `--mode web` trong main.ts, Web UI components
- ✅ Build + build:web pass, Chrome --app
- ✅ 8 selector đã có (model/session/settings/theme/tree/fork/help/trust)
- ✅ Login overlay thật cho cả 2 UI

**Còn lại Web:**
- [~] Ảnh Kitty/iTerm2, alt-search trên Web — alt-search logic (✅ pure functions + tests, ⏳ Web UI integration)
- [✅] OSC52 clipboard (pure functions + tests + PlatformAdapter.wire)
- [ ] Markdown renderer nâng cấp (table, task list, syntax highlight)
- [ ] Controller còn 2 import tui/ink (getTheme, ProgramStatusReporter)
- [ ] `ws` transitive dep chưa khai báo trong package.json (đã thêm trong Iteration 38, kiểm tra lại)

---

## 2. GIẢM LINT ERRORS (2814 → ~1980, mục tiêu 0)

Theo PROJECT_STATE.md: các nhóm lỗi còn lại:
- `no-magic-numbers` (141)
- `no-console` (131)
- `max-lines-per-function` (60)
- `no-control-regex` (38)
- `complexity` (31)
- `max-statements` (10)
- `eqeqeq` (4)
- `TS4114` (4)

### Ưu tiên cao (God Object + complexity cao):

| File | Vấn đề | Độ phức tạp | Trạng thái |
|------|--------|-------------|------------|
| `src/modes/interactive/interactive-controller.ts` | `runCommand` complexity 120 | ✅ Done | ✅ ~1 (dispatch map) |
| `src/modes/interactive/interactive-controller.ts` | `refreshStatusFromSession` complexity 30 | ✅ Done | ✅ ≤10 (6 helpers) |
| `src/modes/interactive/interactive-controller.ts` | `sendMessage` complexity 20 | ✅ Done | ✅ ~1 (5 helpers) |
| `src/modes/interactive/interactive-controller.ts` | `loadTranscriptFromSession` complexity 18 | ✅ Done | ✅ ≤10 (3 helpers) |
| `src/modes/interactive/interactive-controller.ts` | `getTranscript` complexity 18 | ✅ Done | ✅ ≤10 (4 item helpers) |
| `src/modes/interactive/interactive-controller.ts` | `buildSettingRows` complexity 11 | ✅ Done | ✅ ≤10 (8 group helpers + pick/boolLabel) |
| `src/modes/interactive/interactive-controller.ts` | `loadTranscriptFromSession` complexity 18 | ⚠️ Trung bình | ⏳ Chưa làm |
| `src/modes/interactive/interactive-controller.ts` | `getTranscript` complexity 18 | ⚠️ Trung bình | ⏳ Chưa làm |
| `src/modes/interactive/interactive-controller.ts` | `buildSettingRows` complexity 11 | ⚠️ Thấp | ⏳ Chưa làm |
| `src/modes/interactive/interactive-controller.ts` | File-level max-lines 2646 > 300 | ❌ God Object | ⏳ Chưa làm |
| `src/session/session-manager.ts` | ~25 warnings (any/complexity/non-null/strict-boolean-expressions) | ⚠️ Trung bình | ⏳ Đang làm (bước 1: tách 3 utility mã hóa → session-manager-helpers, -45 lines) |
| `src/session/session-manager.ts` | File-level max-lines ~924 → ~880 > 300 | ⚠️ God Object | ⏳ Đang làm |

---

## 3. CẢI THIỆN TEST COVERAGE

Theo PROJECT_STATE.md:
- Coverage: Statements ~80%, Branches ~71% (dưới ngưỡng 80%)
- Target files coverage thấp:
  - `find-tool.ts` (10.71%) — ✅ Đã làm (Iteration 47, coverage 100%)
  - `grep-tool.ts` (6.66%) — ✅ Đã làm (Iteration 48, coverage 100%)
  - `session-share.ts` (29.48%) — đã cải thiện trong Iteration 26
  - `clipboard-image.ts` (28.78%)
  - `truncate.ts`
  - `clipboard.ts`

| Task | Trạng thái |
|------|-----------|
| Viết test cho `find-tool.ts` | ✅ Đã làm (Iteration 47, coverage 100%) |
| Viết test cho `grep-tool.ts` | ✅ Đã làm (Iteration 48, coverage 100%) |
| Viết test cho `clipboard-image.ts` | ✅ Đã làm (coverage 98.5% > 80% gate) |
| Viết test cho `truncate.ts` | ✅ Đã làm (Iteration 49, coverage 82.0% statements) |
| Viết test cho `clipboard.ts` | ✅ Đã làm (pure functions osc52 encode/decode, write/read OSC52 tested; dynamic import('clipboardy') paths covered manually) |
| Tăng branch coverage từ 71% → ≥80% | ✅ Đã làm (88.59% >= 80%) |

---

## 4. GOD OBJECT REFACTOR (ORDER.md §4 Anti-pattern #1)

Theo PROJECT_STATE.md: refactor 7 God Object class.

| File | Dòng | Methods | Trạng thái |
|------|------|---------|------------|
| `src/modes/interactive/interactive-controller.ts` | ~2907 | >10 | ⏳ Đang làm (bước 3: tách theme/tools → interactive-theme-tools-helpers.ts, -20 lines) |
| `src/session/session-manager.ts` | ~500 | >10 | ✅ Hoàn tất (6 bước, 924 → ~500 lines, 5 helper files) |
| `src/agent/agent-loop.ts` | ~1700 | >10 | ⏳ Đang làm (bước 2: tách _buildAssistantContent/_buildToolContent → agent-loop-pure.ts, -50 lines) |

---

## 5. GDPR & SOC2 (EVOLUTION.md Planned)

| Task | Trạng thái |
|------|-----------|
| Thêm `/export` slash command (GDPR) | ✅ Done | ✅ handleExportCommand đã có: xuất phiên ra JSONL qua /export <path> |
| Thêm `/delete` slash command (GDPR) | ✅ Done | ✅ confirm y/N qua platform.confirm, xóa file JSONL, reset session mới |
| Document formal audit control mapping (SOC2) | ⏳ Chưa làm |

---

## 6. PERFORMANCE & RESILIENCE (EVOLUTION.md Planned)

| Task | Trạng thái |
|------|-----------|
| Cache TTL cho ToolExecutor (hiện chỉ LRU) | ✅ Done | ✅ cacheTtlMs config + expiry check |
| Model Catalog Auto-Refresh (ETag caching, 24h periodic) | ✅ Done | ✅ Fixed added/updated bug (countModelDiff before merge) + existing ETag/24h timer |
| Auto-compaction earlier trigger (BLOCKED: 4 settings-manager test files hard-assert 16384) | 🚫 BLOCKED |
| `/metrics` HTTP endpoint (Prometheus) | ✅ Done | ✅ GET /metrics (auth required), Prometheus text format từ globalRetryMetrics |

---

## 7. BLOCKED TASKS

| Task | Lý do block | File affected |
|------|-------------|---------------|
| Auto-compaction earlier trigger | 4 settings-manager test files hard-assert 16384 default | `settings-manager.test.ts`, `settings-manager.branches.test.ts`, `settings-manager-methods.branches.test.ts`, `settings-manager.extra.test.ts` |

---

## 8. DOCS UPDATE (ORDRE §21.6)

Sau mỗi task hoàn thành, cập nhật:
- [ ] `docs/AGENT_METRICS.md` — số liệu thực (format: Iteration N, Focus, Status, Tasks Completed, Verification, Rollbacks/Regressions/MTTR, Lesson)
- [ ] `docs/AGENT_PROFILE.md` — weakness/fragile module mới phát hiện
- [ ] `docs/EVOLUTION.md` — trajectory/roadmap thay đổi
- [ ] `docs/PROJECT_STATE.md` — trạng thái task done/next

---

## 9. DEFINITION OF DONE (ORDER.md §20)

Mỗi task = DONE khi ALL applicable met:
- [ ] Code implemented
- [ ] Scope preserved
- [ ] Existing behavior preserved
- [ ] Code review + diff review complete
- [ ] Unit tests pass
- [ ] Integration tests pass
- [ ] Security review pass (when applicable)
- [ ] Data integrity verified (when applicable)
- [ ] No new warnings beyond accepted baseline
- [ ] Build + artifact verified
- [ ] Docs updated (AGENT_METRICS.md, AGENT_PROFILE.md, EVOLUTION.md, PROJECT_STATE.md, TODO.md)

---

*Tạo bởi: Pi coding agent (ORDRE-compliant)*  
*Cập nhật lần đầu: 2026-12-17*
