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

### A. Model Catalog Auto-Refresh — ETag caching + 24h periodic refresh
**Nguồn:** EVOLUTION.md remaining.  
**File liên quan:** `src/llm/model-catalog.ts` (đã hiện có: ETag/Last-Modified, timer 24h, `onUpdate`).  
**Công việc còn lại:** Verify test coverage, có thể bổ sung test cho `refreshProvider` / `304 not modified` / timer start/stop.  
**Trạng thái:** `⏳ pending` — verify + test.

### B. SOC2 Controls — Document formal audit control mapping ✅ done
**Nguồn:** EVOLUTION.md remaining.  
**File đã tạo:** `docs/SOC2-AUDIT.md` — mapping 16 control SOC2 (Security CC6.x/CC7.x, Availability A1.x, Confidentiality, Processing Integrity, Change Management CC8.1) vào code thực tế (AuthStorage, EventRecorder, AES-256-GCM session encryption, /delete+/export GDPR, idempotency, retry+circuit breaker, conventional commits).  
**Trạng thái:** `✅ done` — commit `SOC2-AUDIT.md` mới tạo.

### C. Auto-compaction earlier trigger
**Nguồn:** EVOLUTION.md remaining — BLOCKED.  
**Chờ:** Reserve tokens default 16384; cần multi-file test updates.  
**Trạng thái:** `🚫 blocked`.

### D. npm audit remaining — 2 moderate (glob / minimatch) 🚫 deferred
**Nguồn:** EVOLUTION.md remaining.  
**Tình trạng xác thực:** `npm audit` → 2 moderate (glob GHSA-qxr8-q827-836c, minimatch GHSA-g3hv-75wg-m249/GHSA-c859-jr93-m5j4). `npm audit fix` (không force) không thay đổi gì; chỉ có thể sửa qua `npm audit fix --force` → cài `glob@15.0.19` (**breaking major**).  
**Chờ:** Cần bạn chốt việc nâng `glob@15` (breaking change, có thể ảnh hưởng workflow) trước khi tôi thực hiện.  
**Trạng thái:** `🚫 deferred` (waiting user decision).

---

## Quy tắc
- Mỗi task khi làm xong: verify (typecheck/eslint/test/build) → commit → cập nhật `docs/AGENT_METRICS.md` → cập nhật status trong file này.
- Không tự ý tạo task mới ngoài danh sách trên nếu không có yêu cầu từ user.
