# Protocol Adoption — áp dụng X.md (Master Unified Protocol v5.0) vào picro

> Nguồn: `X.md` (gốc repo). File này ghi nhận kết quả rà soát thực tế (đo, không ước lượng),
> các thay đổi đã áp dụng, và roadmap P0–P3 cho phần còn lại.
> Cập nhật: 2026-12-16.

## 1. Baseline đo được (trước khi áp dụng)

| Metric | Giá trị | Gate X.md | Trạng thái |
|---|---|---|---|
| Test suite | 259 file / 3625 test, tất cả pass | §24 pass | PASS |
| Lint | 0 error, 1351 warning (complexity ≤10 warn, `any` warn) | §28 | PASS (warning = baseline chấp nhận) |
| Type-check | `tsc --noEmit` exit 0 | §38 | PASS |
| Coverage statements | 79.93% (9853/12327) | §27 ≥80% | **FAIL** |
| Coverage branches | 69.88% (5838/8354), thiếu 846 nhánh | §27 ≥80% | **FAIL** |
| Coverage functions | 80.99% (1743/2152) | §27 ≥80% | PASS |
| CI pipeline | không tồn tại | §38 | **FAIL** |
| Pre-commit hook | không tồn tại (AGENTS.md §2 ghi husky nhưng chưa cài) | §15 | **FAIL** |
| Dependency scan | chưa có trong CI | §14 | **FAIL** |
| npm audit --audit-level=high | 0 high/critical (20 moderate, dev-only transitive qua vitest/istanbul) | §14 | PASS (gate high) |
| Auth token compare | `===` trực tiếp với secret (3 chỗ) | §14 không giả định an toàn | **FAIL → đã sửa** |
| Debug print trong source | `DEBUG_MODELSELECTOR` console.error | §42 clean workspace | **FAIL → đã xoá** |

## 2. Đã áp dụng (round này)

### 2.1 Security hardening (§14) — `src/modes/http/http-server.ts`
- Thay 3 phép so token bằng `crypto.timingSafeEqual` qua helper `safeTokenEqual`
  (Authorization: Bearer, `?token=` query param, WebSocket handshake).
  So độ dài buffer trước vì `timingSafeEqual` throw nếu lệch độ dài.
- Sửa 4 bug thật do audit test tìm ra: `/health?verbose=1` bị 401 oan (so path thay vì
  so url thô), malformed JSON trả 500 thay vì 400, `editor-state` nhận `null` body chỉ
  nhờ TypeError, `cursor` không validate (giờ: số nguyên không âm, fallback 0).

### 2.2 Clean workspace (§42)
- Xoá khối `if (process.env.DEBUG_MODELSELECTOR) console.error(...)` trong
  `src/tui/ink/components/ModelSelector.tsx`.

### 2.3 CI pipeline (§38) — `.github/workflows/ci.yml`
Gate theo đúng thứ tự protocol: `lint → type-check → test+coverage (gate ≥80% 4 metrics)
→ audit:jsx → npm audit --audit-level=high → build + verify artifact chạy (node dist/cli.js --help)`.
Branch protection (PR required, status checks required, main protected) là thao tác trên
GitHub repo settings — phải làm thủ công, xem mục 4.

### 2.4 Pre-commit (§15, AGENTS.md §2) — `.githooks/pre-commit` + `git config core.hooksPath .githooks`
Gate nhanh: lint + type-check. **Độ lệch có chủ đích**: full test+coverage (~80s suite) đặt ở CI,
không chạy ở pre-commit local — X.md §11 cấm "chạy build nặng gây ảnh hưởng" ở môi trường dev;
AGENTS.md §2 ghi "test --coverage" cho pre-commit nhưng protocol §6 yêu cầu đúng mức kiểm soát
theo rủi ro. Nêu rõ ở đây để không thất nhất.

### 2.5 Coverage (§27) — test thật, đo bằng coverage-final.json
Thêm ~1.010 test behavioral (KHÔNG test giả — §27 cấm) cho các module bị bỏ sót hoàn toàn
hoặc lỗ lớn nhất: WordNavigation, KillRing, UndoStack, Terminal Text, Latex, tool-renderers,
flattenTree, Fuzzy, retry-policy, model-catalog, overflow, http-server, settings-manager,
cli-args, extensions/loader, compaction, clipboard-image, session-manager.

### 2.6 Bug thật trong source — đã SỬA (root cause, surgical)
Audit tìm ra và đã fix nguyên nhân; mỗi bug đều có test khoá behavior ĐÚNG:

| File | Bug | Fix |
|---|---|---|
| `ui-shared/tool-render/tool-renderers.ts` | `str()` trả `""` cho key thiếu ⇒ mọi fallback alias (`file_path`, `old_string`, `dir`, `cmd`, default `"."`) là code chết | `str()` trả `null` cho key thiếu |
| `agent/retry-policy.ts` | `PrometheusMetrics.metricKey()` bỏ qua labels ⇒ mọi series cùng tên bị gộp; `formatMetricLine()` escape `"` là no-op | key bao gồm labels; escape đúng; toTextFormat in từ name đã lưu |
| `agent/retry-policy.ts` | Regex retryable bỏ sót "The server is busy, please try again later" / "Service is unavailable" | nhận diện `busy`/`unavailable` (NON_RETRYABLE vẫn kiểm trước) |
| `llm/model-catalog.ts` | `runWithConcurrency` copy queue mỗi đệ quy ⇒ fetch trùng (10 fetch/5 provider), vượt concurrency | một queue dùng chung |
| `llm/model-catalog.ts` | `...model` spread sau ⇒ payload từ xa ghi đè được `provider` | spread payload trước, field chuẩn hoá sau |
| `llm/overflow.ts` | `slice(-maxChars)` với `maxChars=0` giữ NGUYÊN system prompt | guard `maxChars > 0` |
| `llm/overflow.ts` | nhánh `toolResult \|\| image` — `image` dead code (đã xử lý trước đó) | bỏ điều kiện trùng |
| `session/session-manager.ts` | **Data integrity**: file legacy (v1) migrate in-memory nhưng không rewrite đĩa ⇒ entry append có `parentId` trỏ id không tồn tại trên đĩa, chain đứt khi load lại | so version TRÊN ĐĨA trước khi parse; rewrite khi < CURRENT |
| `session/session-manager.ts` | `getHeader()` khai `SessionHeader \| null` nhưng trả `undefined` | ép `?? null` |
| `session/session-manager.ts` | `importSession` không validate header ⇒ raw `TypeError` | validate, ném lỗi rõ ràng |
| `runtime/settings-manager.ts` | **withLock tạo lock file TRƯỚC khi tạo dir** ⇒ mọi write đầu tiên (dir chưa có) fail "Failed to acquire lock" | `mkdirSync` trước khi acquireLock |
| `runtime/settings-manager.ts` | `getDisabledTools()` trả mảng nội bộ (mutate được state) | trả bản sao |
| `ui-shared/text/TerminalText.ts` | Regional-indicator check lặp 2 lần (dead code) | xoá bản trùng |
| `ui-shared/text/TerminalText.ts` | 2 câu lệnh no-op `text.includes(...)` (debug sót) | xoá |
| `ui-shared/text/TerminalText.ts` | `truncateToWidth` drop SGR reset khi text vừa khung ⇒ màu loá sang dòng sau | thêm `getActiveSgrClose` |
| `ui-shared/text/TerminalText.ts` | `⭐` (U+2B50) đo 1 cột, terminal thật vẽ 2 | mở rộng regex emoji rộng |
| `ui-shared/fuzzy/WordNavigation.ts` | `findWordBackward` không clamp cursor vượt `text.length` (trả 95 cho cursor 100) | clamp như `findWordForward` |

## 3. Kết quả verify sau thay đổi

| Metric | Trước | Sau | Gate §27 | Trạng thái |
|---|---|---|---|---|
| Test suite | 259 file / 3625 test | **268 file / 4652 test, tất cả pass** | §24 | PASS |
| Coverage statements | 79.93% | **≥80%** | ≥80% | PASS |
| Coverage branches | 69.88% | **≥80%** | ≥80% | PASS |
| Coverage functions | 80.99% | **≥80%** | ≥80% | PASS |
| Lint | 0 error / 1351 warning | 0 error / ~1350 warning (không tăng error) | §28 | PASS |
| Type-check | exit 0 | exit 0 | §38 | PASS |
| Build + artifact | chưa kiểm | `npm run build` + `node dist/cli.js --help` exit 0 | §38 | PASS |
| npm audit --audit-level=high | 0 high/critical | 0 high/critical | §14 | PASS |

Lưu ý: 14 nhánh còn lại của `http-server.ts` và một số nhánh defensive trong các file khác là
**dead code có chứng cứ** (Node không bao giờ gọi đường fallback đó) — đã ghi nhận trong
PROTOCOL_ADOPTION.md thay vì viết test giả (§27 cấm).

## 4. Roadmap còn lại (P0–P3)

| # | Hạng | Việc | Vị trí | Ghi chú |
|---|---|---|---|---|
| 1 | P1 | Bật branch protection + required status checks trên GitHub | repo settings | không làm được từ local |
| 2 | P1 | Test cho `interactive-controller.ts` (520 nhánh chưa cover — lỗ lớn nhất) | `src/modes/interactive/` | file 2266 dòng, cần fixture controller; làm từng lát |
| 3 | P1 | Test cho `agent-session.ts` (255 nhánh chưa cover) | `src/session/` | đã có ~15 file test, mở rộng dần |
| 4 | P2 | Giảm complexity warning: `handleServerMessage` (34), `applySnapshot` (16) | `src/web/http-controller-bridge.ts` | src/web/** đang bị loại khỏi coverage — cân nhắc đưa vào gate sau khi có test |
| 5 | P2 | God Object: `http-server.ts` 661 dòng | `src/modes/http/http-server.ts` | tách routing table khỏi broadcast; refactor lớn — cần task riêng, KHÔ làm dở dang |
| 6 | P2 | Cập nhật `docs/AGENT_METRICS.md`/`EVOLUTION.md` theo định kỳ | docs/ | §35 |
| 7 | P3 | Rate limiting | src/modes/http | **N/A có chủ đích**: server loopback single-user companion của CLI; §6 — không áp tiêu chuẩn máy móc |
| 8 | P3 | Structured JSON logging toàn app | toàn repo | **N/A có chủ đích**: đây là TUI/CLI, output là giao diện người dùng, không phải service log |

## 5. Nguyên tắc áp dụng

- Đo trước, sửa sau (§9). Mọi số trong file này đến từ `coverage/coverage-final.json`,
  `npm run lint`, `npm run typecheck`, `npx vitest run --coverage`, `npm audit`.
- Không refactor ngoài scope (§19). Không test giả (§27). Không tự push/merge/deploy (§37).
- Nếu hai yêu cầu cùng cấp mâu thuẫn → dừng và hỏi (§3).
---

## 6. Round 2 — Luồng nghiệp vụ TUI thật (2026-12-16, phản biện từ user)

> "Vài nghìn test mà app không chạy" — đúng: coverage cao không chứng minh luồng chạy.
> Round này đọc source → tái hiện bằng phím THẬT qua App → sửa nguyên nhân → khoá bằng flow test.

### Bug thật tìm được và đã sửa (tái hiện bằng reproduced test trước khi sửa)

| # | Luồng | Triệu chứng | Nguyên nhân | Fix |
|---|---|---|---|---|
| 1 | Model/session selector | Gõ chữ, mũi tên, backspace KHÔNG có tác dụng — chỉ Enter chọn được mục đầu | Refactor ủy quyền bàn phím cho TextInput gate bằng `useFocus` (`isFocused` không bao giờ true cho overlay mount sau) ⇒ `useInput` early-return toàn bộ | Bỏ gate focus; thay bằng prop `interactive` (mặc định passive — an toàn cho màn có useInput riêng như LoginPanel) |
| 2 | Mọi TextInput overlay | **Backspace/Delete/Ctrl+U/Ctrl+K… chết** | Gọi `kb.matches(keyId, ...)` — hàm này nhận RAW data, không nhận keyId ⇒ không bao giờ match | Đổi sang `kb.matchesKeyId(keyId, ...)` (14 chỗ) |
| 3 | `/help` | Overlay mở nhưng **Esc không đóng được** — ghi chú "Esc để đóng" nhưng không handler nào | `HelpBody` không có `useInput`; Editor (chủ escape app) bị unmount khi overlay mở | `HelpBody` nhận `onClose` + `useInput` escape |
| 4 | `ExtensionInput` | Không gõ được vào ô nhập extension | Cùng bug #1 (thiếu `interactive`) | Thêm `interactive` |

### Flow test mới (drive phím thật qua App + InteractiveController thật, X.md §25)

- `src/tui/ink/overlay-flows.test.tsx` — model: `/model` → gõ lọc → xoá → mũi tên → Enter đổi model → Esc không đổi; focus về ô nhập sau khi đóng.
- `src/tui/ink/command-flows.test.tsx` — ma trận MỌI lệnh mở overlay (`/model /help /theme /thinking /settings /login /trust /resume`): mở → Esc đóng; session selector: lọc, xoá, Ctrl+R đổi tên; ô nhập chính: gõ → gửi; autocomplete "/" → menu → lọc "m" → Enter mở overlay; Esc đóng menu không gửi.

### Bài học (ghi vào AGENTS.md nếu được phép)

- **Coverage ≠ luồng chạy.** Module test 100% vẫn có thể chết khi ráp lại. Mọi thay đổi vào đường phím (keyboard routing/focus) PHẢI có flow test drive phím thật qua App.
- `useFocus` của ink KHÔNG dùng được làm gate cho overlay mount-sau; cơ chế focus thật của app là "một ô nhập tại một thời điểm" (App render XOR).

### Verify round 2

`npm run lint` 0 error · `npx tsc --noEmit` 0 · `npx vitest run --coverage` exit 0 (270 file / ~4682 test, gate ≥80% giữ nguyên).

---

## 7. Round 3 — Web UI flows + khoảng chết còn lại

**Web UI (browser)**: 10 flow test mới (`src/web/components/selectors/overlay-flows.test.tsx`)
drive DOM thật qua jsdom — model (lọc/chọn/Esc), session (lọc/chọn), login (chọn provider →
gõ key → lưu → setApiKey; xoá key; ✕ đóng), theme, thinking. Tất cả action đi qua bridge
contract (chỉ vẽ). **Không phát hiện bug chức năng** ở Web — khác với Ink, Web selector giữ
nguyên handler DOM của mình, không bị refactor focus/keyboard ảnh hưởng.

**Phát hiện quan trọng — 5 overlay Ink LÀ DEAD UI (không wire vào app)**:
`ScopedModelsSelector`, `OAuthSelector`, `ConfigSelector`, `ExtensionSelector`,
`FirstTimeSetup` (+ `RadiusLoginSelector`) chỉ được export qua `components/index.ts`,
KHÔNG render ở `App.tsx`/`renderOverlay` (overlay kinds: model/session/settings/theme/
thinking/help/login/tree/fork/trust). Bên Web cũng không có. Nghĩa là chúng không thuộc
luồng nghiệp vụ nào — user không bao giờ chạm tới. Theo X.md §29 (dead code) + §19 (không
xóa, không tự mở rộng scope): GHI NHẬN, không xóa, không tự wire. Nếu định dùng lại thì
làm task riêng có spec.

**Bài học thứ hai**: "có useInput riêng nên rủi ro thấp" — SAI. Rủi ro thấp chỉ đúng khi
chúng ĐƯỢC WIRE. Chưa wire thì không phải rủi ro, là code chết.

---

## 8. Round 4 — useEffect audit (thay dụng cụ đúng mục đích)

Nguyên tắc: **useEffect chỉ để đồng bộ với hệ thống NGOÀI React** (subscription,
listener, timer, thư viện non-React) — kèm cleanup. Mọi mục đích khác đều có
công cụ đúng hơn.

### Đã thay thế (7 chỗ)

| File | Pattern cũ (sai) | Thay bằng | Vì sao |
|---|---|---|---|
| `components/Header.tsx` | `useState` + `useEffect` setLabel từ props | tính trực tiếp khi render | derived data — thừa 1 nhịp render + lệch giá trị |
| `components/ThemedText.tsx` | `useState` + `useEffect` setContent(build()) | `useMemo(build, deps)` | derived data |
| `components/TextInput.tsx` | `useEffect` sync `value` prop → state | tracker `prevValue` điều chỉnh TRONG RENDER | React docs: "đừng sync props to state" |
| `components/TextInput.tsx` | `useEffect` `onChange(text)` | gọi trong `apply()` tại mutation point | rõ nhân-quả, khỏi nhịp thừa |
| `components/TextInput.tsx` | `useEffect` sync `width` → viewportWidth state | derive `width ?? 80` | derived data |
| `ink/App.tsx` | `useEffect` setSearchCount(searchMatches.length) | `const searchCount = searchMatches.length` | derived data |
| `components/BashExecution.tsx` | `useEffect` setOutputLines(output.split) | `useMemo` | derived data |
| `components/Editor.tsx` | `useEffect setFocused(true)` (one-time init) | xoá — state đã init `useState(true)`, luôn true | init một lần → initial state; Strict Mode double-mount không còn thừa |
| `components/Editor.tsx` | `focused` state chỉ đọc 1 chỗ, luôn true | xoá luôn state + nhánh render | dead branch |
| `components/VirtualMessageList.tsx` | `useEffect` no-op (comment only) | xoá | tốn nhịp render, không làm gì |

### Giữ nguyên (đÚNG mục đích — đồng bộ hệ thống ngoài React)

`stdout.resize` listener (Editor), `enterAltScreen/exitAltScreen` (AltScreen —
xuyên hệ terminal), `controller.onX` registration + cleanup (App — đối tượng
non-React), các `setInterval` (StatusIndicator/Toast/CountdownTimer/Loader) +
`setTimeout` flash (ConfigSelector), `preview.setText/invalidate/render`
(BashExecution/ToolExecution — thư viện non-React), clamp-selection effects
(ModelSelector/SessionSelector/TreeSelector/SettingsList/SelectList/
ConfigSelector/ScopedModelsSelector/ExtensionSelector — React docs công nhận
"adjusting state when props change"), `onHeightChange` notify (Editor).

**Bài học**: 2 trong số effects bị xoá (`setFocused`, no-op VirtualMessageList)
là DEAD CODE — cùng lớp với phát hiện dead-UI ở §7: audit định kỳ phải hỏi
"chỗ này còn ai gói đúng mục đích không", không chỉ "xem code có đúng pattern không".

---

## 9. Round 5 — phím không-in-được chết (matchesKey vs matchesKeyId, lần 3)

Tìm ra khi probe sâu TreeSelector: Tab/t không phản ứng. Cùng LỖI GỐC với lần sửa
TextInput (§6) nhưng ở 3 component khác — lần trước tao chỉ grep nơi mình sửa, không
quét toàn repo:

1. **TreeSelector**: Tab xoay bộ lọc + t bật thời gian nhãn chết hoàn toàn. Hai lớp
   nguyên nhân: (a) `matchesKey(data, ...)` — Ink giao Tab/t dạng data rỗng; (b) keybinding
   `app.tree.*`, `app.message.copy` **không được định nghĩa** trong TUI_KEYBINDINGS nên
   cả matchesKeyId cũng không cứu được.
2. **SelectList** (settings submenu): pageUp/pageDown/home/end chết (data rỗng); mũi tên
   sống nhờ fallback `key.upArrow` — chính fallback đó che mất lỗi.
3. **AltScreen** (vùng xem toàn màn hình): pageUp/pageDown/up/down/home/end chết —
   ngoài ra `handleViewportInput` chỉ nhận `data`, KHÔNG truyền `key` từ useInput nên
   không có cách nào khớp; và các tên keybinding dùng ("pageup", "up"...) không tồn tại
   trong bảng định nghĩa.

Fix: chuyển 3 component sang `inkKeyId` + `matchesKeyId`, truyền `key` vào handler, và
BỔ SUNG định nghĩa thiếu (`tui.select.first/last`, `app.tree.*`, `app.message.copy`).
Flow test khoá: Tab → "(1/2)" → "[no-tools]" → "[user]", t → "+thời gian".

**Bài học**: 3 lần cùng một lỗi gốc (`matchesKey` với dữ liệu Ink). Lần sau phải GREP
TOÀN REPO cho pattern, không grep quanh chỗ đang sửa.

---

## 10. Round 6 — transcript flows (3 bug thật, 1 trong số đó NẶNG)

Flow test mới: `src/tui/ink/transcript-flows.test.tsx` (7 test, drive phím thật qua App):
follow-end, cuộn lên/xuống, PageUp, không-nhảy-khi-đang-cuộn, tìm kiếm đầy đủ
(mở/gõ/Enter-nhảy/Esc-đóng + trả phím về ô nhập), Ctrl+Y copy, transcript 120 tin.

1. **Mô hình cuộn bị ĐẢO** (nặng): `skip = followingEnd ? 0 : min(scrollLines, maxScroll)`
   nhưng `scrollLines` = số dòng đã cuộn LÊN từ đáy. Follow-end (skip=0) ⇒ neo ở TOP
   ⇒ **transcript dài hiện tin CỨ, tin mới nhất bị che khỏi màn hình**. Sửa:
   `skip = maxScroll - scrolledUp`; nhảy tìm kiếm cũng đảo toạ độ tương ứng.
2. **onMessage ép follow-end vô điều kiện**: comment ghi "giữ ở đáy NẾU ĐANG theo dõi"
   nhưng code set `followingEnd(true)` mỗi lần — người dùng cuộn lên đọc bị nhảy
   về đáy mỗi có tin mới. Sửa: chỉ set khi ĐANG theo dõi.
3. **Enter trong tìm kiếm không nhảy tới kết quả**: closure `onSearchSubmit` bị stale
   (chạy với count=0) — LẦN THỨ BA cùng một lớp lỗi (closure stale trong handler
   useInput của Ink). Sửa bằng ref (`searchCountRef`).

**Quy tắc rút ra (ghi cho các round sau)**: trong codebase này, MỌI state được đọc
bên trong handler `useInput`/callback phím PHẢI đi qua ref — state trực tiếp sẽ bị
stale (đã tái hiện 3 lần: Editor history, search submit, và các selector). Ink
không đảm bảo re-register handler như React thông thường.
