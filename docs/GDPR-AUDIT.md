# AUDIT GDPR — `/delete` + `/export` (picro)

**Ngày:** 2026-12-28
**Yêu cầu:** AUDIT.md vòng 3 §11 mục 15 — 2 tính năng GDPR mới (`/delete` commit `591f2e7`; `/export` đã có sẵn từ trước, commit `6a02b39` chỉ là docs) chưa từng được audit, touches data integrity ⇒ audit riêng.
**Phương pháp:** đọc trực tiếp code hiện hành tại HEAD (sau Nhóm B `c2234f0`), trace data flow UI → runtime → fs cho cả 2 lệnh. KHÔNG sửa code trong vòng này (deliverable = findings).

**Đối tượng:**
- `/delete`: `InteractiveController.handleDelete` ([interactive-controller.ts:2225-2260](../src/modes/interactive/interactive-controller.ts)) + `SessionManager.deleteSession` ([session-manager.ts:257-274](../src/session/session-manager.ts)) + `PlatformAdapter.confirm`.
- `/export`: `InteractiveController.handleExportCommand` ([interactive-controller.ts:2606-2626](../src/modes/interactive/interactive-controller.ts)).
- Liên quan: `exportSessionToJsonl` ([session-export.ts:51](../src/session/session-export.ts)), `shareSession` ([session-share.ts](../src/session/session-share.ts)).

---

## Findings

### G-01 (MEDIUM — data integrity / kỳ vọng erasure) — `/delete` giữa lúc agent đang chạy ⇒ file "sống lại"

- **Vị trí:** `handleDelete` không kiểm tra trạng thái phiên đang xử lý; `deleteSession` chỉ làm `unlinkSync(file)` rồi `newSession()`.
- **Cơ chế:** agent loop append entry qua `_persist` **trong lúc chạy**. User gọi `/delete` khi agent đang chạy → file bị unlink → append kế tiếp **tạo lại file** với nội dung một phần. User nhận toast "Đã xóa phiên" nhưng dữ liệu vẫn còn trên đĩa — erasure sai kỳ vọng.
- **Tác hại:** tính năng xóa vĩnh viễn báo successful trong khi dữ liệu còn đó; user có thể tưởng đã scrub xong (GDPR erasure expectation).
- **Sửa:** từ chối `/delete` khi phiên đang processing (toast "agent đang chạy — Ctrl-C trước"), HOẶC abort run trước rồi mới xóa; sau khi unlink nên verify file không tồn tại.
- **Test:** chạy agent dài → `/delete` giữa chừng → assert file KHÔNG tái xuất hiện / toast báo rõ.

### G-02 (MEDIUM — data safety) — `/export` ghi đè đường dẫn tùy ý không xác nhận + permissions world-readable

- **Vị trí:** `handleExportCommand:2621` — `this.fs.writeFile(path, ...)` không check file tồn tại, không confirm; `writeFileSync` mặc định mode 0644.
- **Tác hại:** (a) gõ nhầm `/export ~/important.jsonl` → file khác **bị ghi đè không warning**; (b) file export chứa nguyên session (tool output có thể kèm secret — F-35) nhưng world-readable trên máy nhiều user.
- **Sửa:** nếu path đã tồn tại → confirm y/N (tái dùng `PlatformAdapter.confirm`) HOẶC từ chối; ghi với mode `0o600`.
- **Test:** export lên file có sẵn → bị chặn/hỏi; file mới sinh ra mode 0600.

### G-03 (LOW — erasure scope) — `/delete` không chạm bản export, không có audit log

- Xóa file session không xóa các bản đã export (`/export` ra file, `/share` lên gist) — vẫn chứa dữ liệu đã "xóa". Tối thiểu: cảnh báo user "các bản export khác vẫn còn".
- Không có log ghi nhận hành vi xóa (khi nào / xóa session nào) — GDPR erasure nên có audit trail.

### G-04 (LOW — edge) — `deleteSession`: hủy trước, reset sau

- `unlinkSync` thành công nhưng `newSession()` throw ⇒ manager giữ sessionId cũ, file đã mất; append kế tiếp tái tạo file với id cũ. Cửa sổ cực nhỏ (thao tác in-memory) nhưng thứ tự nên là reset-trước-hủy-sau hoặc xử lý nhánh lỗi tường minh.

### G-05 (LOW — maintainability) — `/export` tự dựng JSONL, trùng logic `exportSessionToJsonl`

- Controller:2613-2620 build header+entries inline thay vì dùng `exportSessionToJsonl` (session-export.ts) — 2 nơi giữ 2 bản serialize, dễ lệch (share flow có trailing entry, export thì không). Không phải security; nên gộp về một đường.

---

## Điểm làm tốt (không phá khi sửa)

1. **Confirm fail-closed:** `platform?.confirm?.(...)` trả undefined (không platform) ⇒ falsy ⇒ hủy. Mặc định `(y/N)` — enter là cancel. Đúng chuẩn blast-radius.
2. **In-memory session bị từ chối** với error rõ ràng ("Cannot delete an in-memory session").
3. **Error wrapping `{ cause }`** + toast cho mọi nhánh (hủy / lỗi / thành công).
4. `/delete` **không nhận path từ user** — chỉ xóa `sessionFile` do SessionManager quản lý ⇒ không có path traversal từ input.
5. `/export` có usage message + try/catch + toast lỗi.

## Quan sát liên quan (ngoài scope 2 lệnh — thuộc Nhóm A)

- `src/tui/ink/core/SessionShare.ts` là bản share THỨ HAI — **chết** (0 importer) và hỏng: upload HTML **placeholder không chứa session** (dữ liệu không bao giờ được upload), URL giả `gist.picro.dev/<id>`, Radius gateway `.example` (domain placeholder). Nếu wire bản TUI này mà không sửa = tính năng share hỏng hoàn toàn. Đưa vào quyết định attic/wire của F-09.

## Kết luận

- 2 MEDIUM (G-01, G-02) + 3 LOW (G-03, G-04, G-05). **Không có critical** — cả 2 lệnh đều fail-safe mặc định, không path traversal, confirm đúng chuẩn.
- Điểm audit vòng 3 (71/100) **không đổi** — đây là findings mới, không nằm trong 35 findings cũ.
- **Đề xuất:** G-01 + G-02 sửa trước khi production (data integrity là ưu tiên số 1 của governance — cả 2 fix nhỏ, ~30 dòng + test); G-03 P2; G-04/G-05 P3.

*Viết bởi lead agent — audit GDPR, 2026-12-28, đọc trực tiếp code tại HEAD sau commit `c2234f0`.*
---

## PHỤ LỤC — Reconciliation (2027-01-02, iteration 135)

> Audit này (2026-12-28) ghi G-01/G-02 là findings mở, nhưng commit `0b22f7f` **cùng ngày đã harden cả 2** (PROJECT_STATE.md ghi "G-01/G-02 hardened (commit 0b22f7f)") — tài liệu này + AUDIT.md chưa được reconcile. Đối chiếu lại tại HEAD (iteration 135):

- **G-01 — FIXED (0b22f7f + iter 135):** (a) `handleDelete` từ chối khi `isStreaming()` + toast rõ — hiện ở `src/modes/interactive/interactive-commands-session.ts` (vị trí di chuyển do God-Object split iter 131; §Findings tham chiếu bản trước refactor). (b) **Phần còn thiếu của đề xuất audit — "sau khi unlink nên verify file không tồn tại" — fix iter 135:** `deleteSession()` (session-manager-core.ts) kiểm tra `existsSync(file)` sau unlink+newSession; file tái xuất hiện (prompt/append race — TOCTOU dù đã có guard isStreaming) → ném lỗi "erasure incomplete (concurrent write?)" thay vì báo thành công sai kỳ vọng GDPR. Tests: +1 `session-manager.test.ts` (spy `newSession` ghi file lại → throw `/erasure incomplete/`); guard isStreaming +1 test có sẵn từ 0b22f7f (flows-coverage).
- **G-02 — FIXED (0b22f7f, verify iter 135):** `confirmExportOverwrite` (interactive-commands-io.ts): readFile probe → file tồn tại → bắt buộc `platform.confirm` (nền tảng không có confirm ⇒ từ chối, fail-safe); decline ⇒ hủy. `nodeFs.writeFile` ghi `mode: 0o600` (utils/fs.ts) thay mặc định 0644. Tests: +2 (confirm decline/accept) có sẵn từ 0b22f7f.
- **G-03 / G-04 / G-05 — vẫn mở** (LOW, theo đề xuất audit P2/P3): erasure scope (bản export/share + audit trail), thứ tự hủy/reset trong `deleteSession` (lưu ý: erasure-verify iter 135 đặt SAU `newSession()` nên không thay đổi cửa sổ G-04), dedup export JSONL.
- **Kết luận sau reconcile:** 2 MEDIUM đã đóng (G-01 cả 2 phần); còn mở 3 LOW. Số liệu 35 findings vòng 3 của AUDIT.md không đổi (G-findings nằm ngoài).

### Update (iteration 136 — 2027-01-02): G-03 phần 1 — cảnh báo erasure-scope

- **G-03 phần 1 (cảnh báo — đề xuất tối thiểu của audit) — FIXED:** `/delete` thành công nay thêm toast `'warning'`: "Lưu ý: các bản đã export hoặc share trước đó vẫn chứa dữ liệu của phiên này — xóa thủ công nếu cần." (`handleDelete`, interactive-commands-session.ts). Không thể dò tự động các bản export (path tùy ý từ `/export` + gist remote từ `/share`) nên cảnh báo chung là mức tối thiểu đúng. Tests: mở rộng 2 test trong `interactive-controller.test.ts` (thành công → có warning toast chứa 'export'; hủy → không có warning). Suite interactive 328/328, full 5290/0.
- **G-03 phần 2 (audit trail — log hành vi xóa) — vẫn mở, cần quyết định vận hành:** log bền vững (khi nào / xóa session nào) để phục vụ GDPR erasure trail. Options: (a) structured log qua logger hiện có (rẻ nhưng ephemeral); (b) file chuyên dụng `~/.picro/deletion-audit.jsonl` (bền vững, đúng nghĩa audit trail — nhưng thêm storage + chính sách retention); (c) event-recorder (đã ghi disk — ARCH §7.7, nhưng record mọi event, không riêng erasure). Chọn theo chính sách retention/PII → chờ quyết định.
- **G-04/G-05 — vẫn mở** (P3: thứ tự hủy/reset trong deleteSession; dedup export JSONL — cả hai có 2 hướng sửa nên cần chốt).

### Update (iteration 138 — 2027-01-02): G-04 — nhánh lỗi tường minh khi reset fail sau unlink

- **G-04 — FIXED (iteration 138, hướng "xử lý nhánh lỗi tường minh" trong 2 phương án audit — chọn vì an toàn hơn đảo thứ tự unlink/reset):** `deleteSession()` (session-manager-core.ts) bọc `newSession()` trong try/catch — trước fix, `newSession()` throw sau khi unlink đã thành công để lại manager giữ state cũ (sessionId/fileEntries của phiên vừa xóa); append kế tiếp tái tạo file với id cũ = **zombie session sau "xóa"** (tệ hơn G-01 vì erasure đã thành công nhưng state cũ hồi sinh dữ liệu). Nay: throw lỗi kèm đủ ngữ cảnh ("deleted but resetting the manager failed — do not reuse this manager (append would recreate the file)" + cause) để caller (UI/runtime) báo cáo chính xác. Erasure-verify G-01 (iter 135) chạy sau — không đổi thứ tự.
- **Test:** +1 `session-manager.test.ts` (spy `newSession` throw → deleteSession throw `/deleted but resetting the manager failed/` + file thực sự đã mất). Suite session-manager 45/45.
- **Kèm theo (lint-driven, file đạt 510 > 500 sau fix):** nén comment G-04/G-01 của chính iteration này; xóa 2 comment mồ côi từ God-Object split ("Ghi lại file để import..." trên `getHeader` — mô tả hành vi importSession sai chỗ; và để nguyên comment "Reset về session mới..." vì còn ngữ cảnh); gộp 2 double-blank. File về đúng 500 (lint pass).
- **G-05 — vẫn mở** (P3: dedup export JSONL — cần chốt shape output giữa 2 serializer).

### Update (iteration 139 — 2027-01-02): G-05 — thống nhất serialize JSONL về một đường

- **G-05 — FIXED (iteration 139):** thêm `serializeSessionLines(entries, header): string[]` trong `session-export.ts` — nguồn DUY NHẤT cho expression `[JSON.stringify(header), ...entries.map(JSON.stringify)]` từng lặp ở **4 nơi**: `exportSessionToJsonl` + `serializeSessionBranch` (session-export.ts), private `exportSessionToJSONL` (session-share.ts — share flow), `buildExportLines` (interactive-commands-io.ts — /export, giữ fallback header riêng của nó). Cả 4 đi qua hàm chung; expression move verbatim → **hành vi byte-identical mọi input** (gồm quirk header undefined → phần tử undefined y như cũ). Safe default đã chốt: không đổi output user.
- **Phát hiện khi reconcile:** `exportSessionToJsonl` có **0 production caller** (chỉ test) — dead code (thuộc F-09). Theo rule "mention, don't delete" (F-09 chờ quyết định) → KHÔNG xóa, chỉ dedup (hàm giờ là thin wrapper). Share flow (`session-share.ts`) vốn không dùng hàm này mà có private implementation riêng — nay cũng đi qua hàm chung.
- **Verify (lệnh chạy thật):** typecheck 0; lint 0; session-export + session-share + bug-report **45/45**; interactive **328/328**; full suite **5292/0/4skipped** (số lượng không đổi — pure refactor); `npm run check` exit 0; audit:any 234 = baseline. 0 test sửa.
- **GDPR còn lại:** G-03 audit trail (quyết định retention/PII) — item GDPR mở cuối cùng.

### Update (iteration 142 — 2027-01-02): G-03 phần 2 — deletion audit trail (GDPR accountability)

- **G-03 — ĐÓNG TOÀN PHẦN (iteration 142):** `session-deletion-audit.ts` — `appendDeletionAuditEntry(sessionId, sessionFile)` ghi một dòng JSON `{timestamp, sessionId, sessionFile, action:"delete"}` mỗi lần xóa thành công — **metadata-only** (data minimization, không nội dung session); mode 0600; **best-effort** (lỗi audit không block erasure — ý định tường minh của user; warn to stderr khi fail). Path: `PI_DELETION_AUDIT_FILE ?? ~/.pi/agent/deletion-audit.jsonl` (pattern crash-log.ts `PI_CRASH_LOG_DIR`). **Retention: vĩnh viễn** (một dòng mỗi lần xóa — rất nhỏ; judgment call có ghi chú + reversible).
- **Wiring:** `deleteSession()` (session-manager-core.ts) — capture `sessionId` **trước** khi `newSession()` reset (dòng audit phải mang id phiên bị xóa, không phải id mới); chỉ ghi audit sau khi verify erasure G-01 pass (erasure thành công). HTTP/RPC mode không có delete path (xác nhận ở G-03 phần 1) → `/delete` TUI là đường duy nhất, coverage trọn vẹn.
- **Known limitation (ghi trong module header):** edge G-04 (reset fail sau unlink) / G-01 (file tái xuất hiện) throw trước khi audit ghi → erasure edge-case không có trail; error message caller-side đã nói rõ sự thật, gap gần-bất-khả nên chấp nhận.
- **Tests:** +4 `session-deletion-audit.test.ts` (unit: metadata-only + 0600 / best-effort + stderr warn; integration: sessionId đúng bị xóa + failed delete không ghi trail). session-manager suite **172/172**; full suite **5310/0/4skipped**.
- **GDPR: TOÀN BỘ G-01…G-05 ĐÓNG** (G-03 = phần 1 cảnh báo iter 136 + phần 2 trail iter 142).
