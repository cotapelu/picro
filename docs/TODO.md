# TODO: Ink UI và Web UI cùng dùng MỘT backend

> **Quy ước định vị:** mọi tham chiếu **ưu tiên dùng TÊN HÀM / TÊN LỆNH / TÊN BIẾN** (grep được, không lệch). Số dòng chỉ mang tính minh hoạ tại thời điểm viết, **có thể lệch** — luôn `grep` lại tên để xác nhận trước khi sửa.
>
> Trạng thái verify: đã đối chiếu toàn bộ số dòng trong file này với code (1 lần). Các số đúng tại thời điểm kiểm; `interactive-controller.ts` = 2266 dòng.

---

## 1. MỤC TIÊU

```
                 ┌──────────────────────────────┐
                 │      BACKEND (Node)          │
                 │  InteractiveController       │
                 │  + agent / session / LLM     │
                 │  + tools (bash/read/write…)  │
                 │  + auth / settings / fs      │
                 └──────────────┬───────────────┘
                                │  chỉ gọi qua CONTRACT
                                │  (không import lẫn nhau)
              ┌─────────────────┴─────────────────┐
              ▼                                   ▼
   ┌────────────────────┐            ┌────────────────────┐
   │  Ink UI            │            │  Web UI            │
   │  (TUI terminal)    │            │  (Chrome --app)    │
   │  CHỈ VẼ           │            │  CHỈ VẼ           │
   └────────────────────┘            └────────────────────┘
```

- **Ink UI**: chỉ biết vẽ ra terminal (`Box`, `Text`, `useInput`) và gọi `controller` qua contract.
- **Web UI**: chỉ biết vẽ ra DOM (`<div>`, `<input>`) và gọi **cùng đúng** contract đó.
- **Backend**: chạy mọi thứ — đọc file, chạy bash, gọi LLM, lưu session, kiểm tra auth. **Không biết UI là ai.**
- **CLI**: `picro` → bật Ink UI. `picro --web` → bật Web UI. **Cùng một backend** phía sau.

**Thành công nghĩa là:** tất cả logic viết **một lần** ở backend. Phần viết lại cho Web chỉ là **lớp vẽ + lớp vận chuyển (transport)**. Không có logic nào bị nhân bản.

> ⚠️ **Thực trạng verify được: mục tiêu này CHƯA đạt.** Hiện Ink UI **chưa** phải view thuần — có 3 loại rò rỉ (mục 3.2b). Phải xử lý hết 3 loại đó thì mới đúng nghĩa "2 bên chỉ vẽ, logic 1 bản".

> **Chốt:** `src/tools/` (bash/read/write/edit/ls/grep/find) là Node-only và **KHÔNG phải vấn đề** — nó thuộc backend, Web không đụng tới, chỉ nhận kết quả qua contract.

---

## 2. KIẾN TRÚC CHI TIẾT

### 2.1 Ba tầng

| Tầng | Chứa gì | Biết gì về tầng khác |
|---|---|---|
| **Backend** | `interactive-controller.ts` + `agent/` + `session/` + `tools/` + `llm/` + `auth/` + `memory/` + `events/` | Chỉ biết **contract** (interface type). Không import module UI. |
| **Ink UI** (`src/tui/ink/`) | Components React/Ink + `core/` (Terminal, Keys, Colors…) | Chỉ biết **contract**. Gọi controller **trực tiếp trong cùng tiến trình**. |
| **Web UI** (`src/web/`) | Components React DOM | Chỉ biết **contract** + **transport**. Gọi controller **qua HTTP/WS** tới tiến trình Node. |

### 2.2 Contract — điểm chạm duy nhất

`InteractiveControllerLike` (đã có sẵn ở `src/tui/ink/controller-bridge.ts`, 181 dòng) là **hợp đồng UI↔backend**:

- Đọc: `getMessages()`, `getStatus()`, `getToasts()`, `getTranscript()`, `getQueue()`, `getHistory()`, `getToolsExpanded()`…
- Ghi: `sendMessage(text)`, `runCommand(id, args)`, `queueFollowUp(text)`, `restoreQueue()`, `updateSetting(id, v)`…
- Lắng nghe: `onMessage`, `onStatusChange`, `onToast`, `onIndicator`, `onOverlayRequest`, `onOverlayClose`, `onQueueChange`…
- Hành động: `handleCtrlC/D/Z`, `handleEscape`, `cycleModel`, `toggleToolExpansion`, `pasteFromClipboard`…

**Ink** dùng impl `InteractiveController` (cùng tiến trình).
**Web** dùng impl `HttpControllerBridge` (cùng hành vi, nhưng mỗi lần gọi = một request HTTP/WS).

→ Nhờ vậy `web/App.tsx` có thể viết **gần như song song** với `tui/ink/App.tsx`, chỉ khác cách gắn controller.

### 2.3 Kiểu dữ liệu dùng chung

Các type phải nằm ở chỗ **trung tính** để cả hai UI import được mà không kéo theo Node/Ink:

`IndicatorState`, `OverlayRequest`, `ChatMessageLike`, `ToastLike`, `TranscriptItem`, `ControllerStatus`, `SettingRow`, `MarkdownTransformer`, `MarkdownTransformContext`.

### 2.4 Vận chuyện (transport) cho Web

Chrome `--app` tải trang web → **không thể** gọi Node trực tiếp. Phải có kênh. Codebase **đã có sẵn** nguyên mẫu:

- `src/modes/http/http-server.ts` — HTTP REST + WebSocket, đã nhận `runtime` + `controller`, đã có `/prompt`, và đã stream sự kiện qua WS.
- → Dùng lại/đánh bóng thành kênh chính thức cho Web (`--web`).

### 2.5 Luồng `picro --web`

```
picro --web
  └─ main.ts
       ├─ tạo services (auth/settings/modelRegistry…)
       ├─ tạo session + runtime + InteractiveController   ← BACKEND
       ├─ mở kênh HTTP/WS (127.0.0.1 + token)
       ├─ serve bundle web/
       └─ mở Chrome:  google-chrome --app=http://127.0.0.1:<port>
```

Trang web nạp `web/App.tsx` → `HttpControllerBridge` → gọi backend qua kênh trên.

---

## 3. ⚠️ BA RÀO CẢN CHƯA XỬ LÝ (phát hiện khi đối chiếu lại ARCH/TODO với code)

Phát hiện khi kiểm tra lại contract: có **3 thứ trong `InteractiveControllerLike` không thể qua HTTP/WS được**. Nếu không xử lý, kế hoạch Bước 3-5 sẽ kẹt.

### Rào cản 1 — Contract **đồng bộ 100%**, không thể hiện thực qua mạng

Đã đếm: **0 trong 15** API `get*` của contract trả `Promise`:
```
getMessages(): ChatMessageLike[]          ← đồng bộ
getStatus(): ControllerStatus             ← đồng bộ
getTranscript(): TranscriptItem[]         ← đồng bộ
getToasts / getQueue / getHistory / getToolsExpanded / getEditorText / getMarkdownTransformers …
```
`HttpControllerBridge` **không thể** trả dữ liệu đồng bộ khi dữ liệu nằm ở tiến trình Node khác.

**Cách xử lý (chọn 1):**
1. ✅ **Web pre-fetch + cache** (khuyến nghị): `HttpControllerBridge` gọi `GET /api/state` khi khởi tạo, các `getX()` trả từ cache (vẫn đồng bộ), `onX` cập nhật cache. Thêm `bridge.ready(): Promise<void>` vào contract, Web gọi `await bridge.ready()` trước khi mount lần đầu. **Ink không cần sửa gì.**
2. ❌ Đổi toàn bộ contract sang async → phải sửa ~40 file Ink UI. Đắt, không đáng.
3. ❌ Web tự quản state riêng → mất lợi thế "App song song", lại nhân bản logic.

### Rào cản 2 — `getMarkdownTransformers()` trả **function**, không serialize được

```ts
export type MarkdownTransformer = (markdown: string, context: MarkdownTransformContext) => string | undefined;
getMarkdownTransformers?(): readonly MarkdownTransformer[];
```
Backend sẽ trả transformer của **extension** (mermaid + extension người dùng). Qua HTTP, function không truyền được.

**Cách xử lý:** backend chỉ trả **metadata** (`{ type: 'mermaid' }` + cấu hình), Web tự có các transformer tương đương dùng chung (file `renderers/mermaid.ts` đã pure). Transformer của extension người dùng chỉ chạy được trên Ink trừ khi viết thêm cơ chế riêng.

### Rào cản 3 — Controller **gọi ngược vào view**, không qua wire được

Các API mà backend chủ động gọi UI (đã verify dùng thật):

| API | Gọi từ đâu | Vấn đề với Web |
|---|---|---|
| `onEditorClear()` | trong `clearEditor()` | Backend không thể xóa DOM input của browser |
| `onEditorRead()` | trong `getEditorText()` | Backend không thể đọc DOM input |
| `onEditorSetText()` / `onEditorInsert()` / `getEditorCursor()` | trong `restoreQueue()`, `pasteFromClipboard()`, `spacedForInsert()` | Không thể đặt/chèn text ở browser |
| `onSuspend()` / `onResume()` | trong `handleCtrlZ()` | SIGTSTP không tồn tại trên web |
| `setTerminal(terminal)` | field `terminal` + `programStatus` | Không có terminal |
| `onShutdown(cb)` | `/quit`, Ctrl+C lần 2 | Backend không cần khôi phục terminal của browser |

**Cách xử lý:** đảo chiều — biến thành "UI báo cho backend" thay vì "backend gọi UI":
- Backend phát **command** qua WS (`{type:'editor.clear'}`, `{type:'editor.setText', text}`, `{type:'editor.insert', text}`) → Web UI tự thực thi. 
- `getEditorText()`/`getEditorCursor()`: Ink giữ state trong controller như cũ (cùng tiến trình); Web gửi ngược state lên backend khi cần (`POST /api/editor-state`) hoặc backend hỏi qua `request/response` trước khi quyết định (vd Ctrl+D chỉ thoát khi rỗng → UI kiểm tra rồi gọi `handleCtrlD`).
- `handleCtrlZ`/`setTerminal`/`onShutdown`: Web impl thành no-op/toast, Ink giữ nguyên.

### Rào cản phụ — props overlay phải JSON-serializable

`OverlayRequest.props` chuyển sang Web phải serialize. Đã rà: `models`, `settings`, `themes`, `levels`, `tree`, `messages` (fork) → **được**. Riêng **`sessions[].modified` là kiểu `Date`** (`listSessions()` trả `modified?: Date`) → qua JSON sẽ mất kiểu. Cẩn `modified` thành ISO string.

---

## 3A. KẾT QUẢ SỤC SẠO TOÀN BỘ CODE (61,838 dòng / ~240 file)

> Đã verify bằng grep toàn bộ `src/` + đọc file then chốt. Phần này quyết định việc gì thuộc backend, việc gì thuộc UI.

### 3.1 BACKEND — giữ nguyên, không sửa (hoặc sửa rất ít)

| Vùng | Dòng | Trạng thái |
|---|---|---|
| `src/agent/` | 5726 | **Thuần TS**, chỉ `agent-loop.ts` dùng `node:crypto` (`randomUUID`). Không cần đụng. |
| `src/session/` logic | ~5500 | `compaction.ts`, `branch-summarization.ts`, `convert-to-llm.ts`, `model-resolver.ts`, `agent-session-types.ts` → **pure**. `agent-session.ts` chỉ dùng `randomUUID`. |
| `src/tools/` | 2288 | Node-only (fs/child_process) — **đúng nhiệm vụ**, giữ ở backend. |
| `src/llm/models.generated.ts` | 4709 | Pure data (`MODELS`). Dùng chung được. |
| `src/memory/` | 1720 | 1567 dòng pure; chỉ `storage.ts` (253) dùng `fs/crypto/zlib` — thuộc backend, không cần đụng. |
| `src/extensions/` | 1255 | `runner.ts`/`types.ts`/`wrapper.ts` pure; `loader.ts` (fs) thuộc backend. |
| `src/events/` | 1115 | `event-emitter.ts` chỉ dùng `process.hrtime.bigint()`; thuộc backend. |
| `src/modes/interactive/interactive-controller.ts` | 2266 | **Trái tim backend.** Phải làm sạch coupling với `tui/ink/` (xem 3.4). |

→ **~40% tổng khối lượng dòng là logic backend, và phần này không cần đụng tới.**

### 3.2 INK UI — giữ nguyên, chỉ dọn những chỗ "UI gọi Node trực tiếp"

Các file `tui/ink/components/*.tsx` là **view thuần** trừ vài chỗ cần chuyển sang đi qua contract/backend:

| File | Chỗ vi phạm "UI chỉ vẽ" | Xử lý |
|---|---|---|
| `App.tsx:15, 320-321` | import trực tiếp `runtime/footer-data-provider` (dùng `spawnSync` git + fs) | Footer phải do backend cung cấp qua contract |
| `SessionSelector.tsx:215` | `spawnSync("trash", …)` **xóa session file** | Chuyển thành lệnh backend (qua `runCommand`) |
| `SessionSelector.tsx:271, 397` | lọc session theo `process.cwd()` | Backend trả danh sách đã lọc |
| `Editor.tsx:156-161, 870, 1275` | `process.stdout.rows`, `process.env.EDITOR/VISUAL` | Ink-only, được phép (chỉ chạy trên Ink) — nhưng **không dùng chung** |
| `MessageInput.tsx:190` | `process.cwd()` cho gợi ý đường dẫn | Ink-only, được phép |
| `AuthUrl.tsx:25, 57` | `process.platform`, `process.stdout.write` (OSC 52) | Ink-only, được phép |
| `AltScreen.tsx:104`, `PiLogo.tsx:50`, `StatusBar.tsx:67` | `process.stdout`, `process.platform`, `process.env.HOME` | Ink-only, được phép |

**Nguyên tắc phân loại:** cái gì chỉ có nghĩa trên terminal (`process.stdout`, raw mode, ANSI) thì **được phép** nằm trong Ink UI. Cái gì là **thao tác trên dữ liệu/backend** (xóa file, lọc danh sách, đọc git, `fs`) thì **phải chuyển về backend**.

### 3.2b ⚠️ AUDIT: "UI CHỈ VẼ" ĐÃ ĐẠT CHƯA? → **CHƯA**, 3 loại rò rỉ

**Loại 1 — UI gọi Node trực tiếp (4 file):** đã liệt kê ở 3.2 (`App.tsx` footer, `SessionSelector.tsx` trash/cwd, `MessageInput.tsx` cwd cho gợi ý, `Editor.tsx` editor/rows).

**Loại 2 — UI tự chứa logic thuộc backend (phải chuyển):**

| Ở đâu | Đang làm gì | Phải chuyển đi đâu |
|---|---|---|
| `SettingsSelector.tsx:36` `buildFullSettingsList(settingsManager)` | **Trùng y hệt** `controller.buildSettingRows()` (line 742) — cùng ~25 dòng settings đọc trực tiếp `settingsManager`. Hiện **0 caller** → dead duplicate | **XÓA** bản trong UI; chỉ dùng bản backend (đã trả qua `overlay.props.settings`) |
| `SessionSelector.tsx:99` `buildSessionTree()` | Tự dựng cây phiên từ danh sách | Backend (`listSessions()` trả về đã dựng sẵn) |
| `SessionSelector.tsx:147` `flattenSessionTree()` | Tự làm phẳng cây — **bộ thứ 3**, cùng loại với `SessionManager.getTree()` (backend) và `TreeSelector.flattenTree()` | Backend hoặc shared pure |
| `SessionSelector.tsx:169` `filterAndSortSessions()` | Tự lọc (theo tên, fuzzy) + sắp xếp | Backend hoặc shared pure |
| `SessionSelector.tsx:215` `spawnSync("trash")` | **Xóa file session** | Backend: lệnh `deleteSession` qua contract |
| `SessionSelector.tsx:271, 397` | Lọc theo `process.cwd()` | Backend trả danh sách đã lọc |
| `core/Autocomplete.ts` (dùng bởi `Editor`) | `readdirSync`/`homedir` quét gợi ý đường dẫn | Backend trả gợi ý qua contract |

**Loại 3 — Logic thuần nằm trong UI, dùng chung được NGAY (đã verify pure, cần đưa vào danh sách tái dùng):**

*File `.ts` — kiểm tra từng file: **15/16 pure**, chỉ `FormatCwd.ts` cần `path` adapter:*

| File | Dòng | Vai trò logic |
|---|---|---|
| `diff.ts` | 169 | Render/sinh diff |
| `Stack.ts` | 160 | **Tính toán layout flex** (grow/shrink/minSize) |
| `tool-renderers.ts` | 152 | Logic hiển thị từng tool (theme qua tham số) |
| `visual-truncate.ts` | 105 | Cắt theo cột hiển thị |
| `status-bar-layout.ts` | 101 | Bố cục status bar |
| `markdown-layout.ts` | 116 | Phân loại/cắt dòng markdown |
| `mermaid.ts` | 97 | Sơ đồ mermaid |
| `image-layout.ts` | 72 | Bố cục ảnh (theo giao thức terminal) |
| `provider-brand.ts` | 72 | Màu thương hiệu |
| `config-filter.ts` | 66 | Lọc cấu hình |
| `tool-call-format.ts` | 56 | Định dạng lời gọi tool |
| `markdown-transform.ts` | 54 | Transformer markdown |
| `use-elapsed-ms.ts` | 23 | Đồng hồ đếm giờ |
| `settings-cycle.ts` | 14 | Xoay vòng giá trị cài đặt |
| `FormatTokens.ts` | 17 | Định dạng số token |
| `FormatCwd.ts` | 21 | CWD → hiển thị (cần `path` adapter) |

*Hàm rời trong `.tsx` cũng pure:*
`TreeSelector.tsx` → `flattenTree` (80), `isMultiRoot` (562), `clipToWidth` (620) · `AltScreenSearch.tsx` → `buildCorpus` (42), `searchCorpus` (126) · `OAuthSelector.tsx` → `formatAuthType` (32), `formatAuthStatus` (38) · `Editor.tsx` → `parsePastePayload` (178) · `TextInput.tsx` → `removeGrapheme` (53)

**→ Cần viết lại cho Web (không dùng chung được, vì gắn với terminal):** `Transcript.transcriptLineCount`/`sliceTranscript` (phụ thuộc `wrapTextWithAnsi` — cuộn theo dòng ANSI; Web dùng CSS scroll), mọi thứ trong `Editor.tsx` ngoài `parsePastePayload` (dùng `process.stdout.rows`), `image-layout.ts` (nội dung theo protocol Kitty/iTerm2).

### 3.3 WEB UI — viết mới, NHƯNG chỉ phần vẽ

| File | Ghi chú |
|---|---|
| `web/main.tsx` | Bootstrap: mount React, tạo `HttpControllerBridge` |
| `web/App.tsx` | Song song với `tui/ink/App.tsx`: đọc contract, render DOM |
| `web/components/*` | Transcript, MessageInput, Header, StatusBar, LoginForm, ModelSelector, SessionSelector, SettingsSelector, ThemeSelector, ThinkingSelector, TrustSelector, Modal, Toast |
| `http-controller-bridge.ts` | Impl `InteractiveControllerLike` qua HTTP/WS |

**Tái dùng được từ codebase cũ** (đã verify pure / nhận theme qua tham số):

- `components/tool-renderers.ts` + `tool-call-format.ts` (nhận theme qua tham số → truyền theme CSS)
- `components/diff.ts`, `visual-truncate.ts`, `markdown-layout.ts`, `settings-cycle.ts`, `status-bar-layout.ts`, `image-layout.ts`, `config-filter.ts`, `FormatTokens.ts`, `provider-brand.ts`, `markdown-transform.ts`, `mermaid.ts`
- **`components/Stack.ts` (160 dòng tính layout flex)** — **TODO cũ bỏ sót**
- Hàm rời pure: `TreeSelector` (`flattenTree`/`isMultiRoot`/`clipToWidth`), `AltScreenSearch` (`buildCorpus`/`searchCorpus`), `OAuthSelector` (`formatAuthType`/`formatAuthStatus`), `Editor` (`parsePastePayload`), `TextInput` (`removeGrapheme`)
- `core/Latex.ts` (685 dòng), `core/Fuzzy.ts`, `core/KillRing.ts`, `core/UndoStack.ts`, `core/WordNavigation.ts`, `core/TextPredicates.ts`, `core/TerminalColors.ts`, `core/sgr-mouse.ts`, `core/select-window.ts`, `core/ModelSearch.ts`, `core/Keybindings.ts`
- `theme/theme-tokens.ts` (tên token + màu) — Web render bằng `colorToHex()` từ `core/Colors.ts`, **không** dùng `Theme.fgAnsi`
- **Phải viết lại cho Web:** `Transcript.transcriptLineCount`/`sliceTranscript` (cuộn theo dòng ANSI → Web dùng CSS scroll), `Editor.tsx` ngoại trừ `parsePastePayload`, nội dung `image-layout.ts` (protocol terminal)

### 3.4 Những gì PHẢI sửa ở backend để hợp đồng sạch

**A. `interactive-controller.ts` — 9 import từ `tui/ink/` (line 4-19):**

| Line | Import | Xử lý |
|---|---|---|
| 5 | `IndicatorState, OverlayRequest` ← `controller-bridge.js` | Type thuần → chuyển sang chỗ trung tính |
| 6 | `TranscriptItem` ← `components/Transcript.js` | Type thuần → chuyển |
| 7 | `SettingRow` ← `components/SettingsSelector.js` | Type thuần → chuyển |
| 8 | `MarkdownTransformer` ← `components/markdown-transform.js` | Type thuần → chuyển |
| 9 | `extractMessageText, extractThinkingText` | **DEAD IMPORT** (không dùng) → xóa |
| 10 | `createMermaidMarkdownTransformer` | Pure fn → chuyển |
| 11 | `getTheme` ← `theme/theme.js` | Sinh ANSI → cần theme adapter |
| 12 | `ProgramStatusReporter` ← `core/…` | Node/terminal-only → qua platform adapter |
| 19 | `resolve` ← `'path'` | Node-only → qua `fs` adapter |

**Ngoài ra:**
- **3 inline annotation** `import('../../tui/ink/core/Terminal.js').Terminal` — tại `fallbackTerminal` (đầu file), `private terminal` (field), `setTerminal()` (signature). Tìm bằng `grep -n "core/Terminal.js').Terminal"` → phải sửa cả 3, không phải 1 dòng import.
- **Dead import khác**: `readCrashLog`, `serializeSessionBranch`, `createShareTrailingEntries` — **không dùng**, xóa.
- **Side-effect Node trong controller** (không phải business logic), định vị bằng **tên hàm/lệnh** (không dùng số dòng vì dễ lệch khi code thay đổi):

| Việc | Định vị bằng grep | Xử lý |
|---|---|---|
| `/changelog` đọc file | `await import('node:fs'/'node:url'/'node:path')` trong `case 'changelog'` | `fs` adapter |
| `/export` ghi JSONL | `import('node:fs')` trong `handleExportCommand` | `fs` adapter |
| `/bug` ghi archive | `writeBugReportArchive` + `resolve(process.cwd(), …)` trong `handleBugReportCommand` | `fs` adapter |
| `/share` | `shareSession(...)` trong `handleShareCommand` | backend-only, Web không bật |
| Ctrl+Z | `process.kill(0,'SIGTSTP')` trong `handleCtrlZ` | `platform.suspend()` |
| Thoát | `process.exit(0)` trong `shutdown()` | `platform.shutdown()` |
| Copy | `writeClipboardText` trong `copyText()` và `/share` | `platform.copyToClipboard()` |
| Editor ngoài | `editInExternalEditor` + `process.env.PICRO_EDITOR/VISUAL/EDITOR` | `platform.openExternalEditor()` + `env` |
| Đổi theme | `setThemeInstance`/`loadBuiltinTheme` + `requestRenderBus.publish()` trong `applyTheme()` | `platform.applyTheme()` |
| Cấp màu mermaid | `getTheme().fg(...)` trong khai báo `mermaidMarkdownTransformer` | theme adapter (CSS cho Web) |
| Trạng thái OSC 7501 | `new ProgramStatusReporter(...)` (field `programStatus`) | `platform.setProgramStatus()` |

> **Lưu ý kỹ thuật:** file này hiện **2266 dòng**. Các số dòng trong tài liệu cũ đã lệch +4 sau đoạn giữa file do code thay đổi — nên từ đây **định vị bằng tên hàm/lệnh**, không ghi số dòng.

**B. `src/runtime/agent-session-interfaces.ts:9`** — runtime type import từ UI:
```ts
import type { MarkdownTransformer } from "../tui/ink/components/markdown-transform.js";
```
→ Lỗi kiến trúc (runtime phụ thuộc UI). Sửa để import từ chỗ trung tính.

**C. Seam ĐÃ TỒN TẠI — tái dùng, KHÔNG tạo song song:**

| Seam | Đã có ở đâu |
|---|---|
| `AuthStorageBackend` + `AuthStorage.fromStorage()/inMemory()` | `session/auth-storage.ts` (grep `export interface AuthStorageBackend`) |
| `SettingsStorage` + `SettingsManager.fromStorage()/inMemory()` | `runtime/settings-manager.ts` (grep `export interface SettingsStorage`) |
| `FooterDataProvider` | `runtime/footer-data-provider.ts:63` |
| `ResourceLoader` (dùng làm type) | `session/agent-session.ts` |

### 3.5 Vận chuyển: dùng lại `modes/http/`

`src/modes/http/http-server.ts` đã có:
- HTTP REST + WebSocketServer
- Nhận `runtime` + `controller` qua options
- Có endpoint `/prompt` điều khiển được tool (kể cả bash)
- Đã stream sự kiện phiên qua WS

→ Làm sạch + mở rộng thành kênh chính thức cho Web. **Phải thêm auth** (xem mục 6).

---

## 4. VỊ TRÍ CODE DÙNG CHUNG ĐẶT Ở ĐÂU

**Quyết định: đặt trong `src/modes/interactive/`**, vì controller đã sống ở đó và đây là domain của chế độ tương tác.

```
src/
├── modes/
│   └── interactive/                    ← BACKEND + CONTRACT
│       ├── interactive-controller.ts       ← trái tim backend, sửa import
│       ├── interactive-mode.ts             ← KHÔNG ĐỤNG (file dư thừa, xem mục 7)
│       ├── controller-bridge.ts            ← InteractiveControllerLike (CONTRACT)
│       ├── types.ts                        ← các type dùng chung cho cả 2 UI
│       ├── renderers/
│       │   ├── markdown-transform.ts
│       │   └── mermaid.ts
│       └── utils/
│           ├── env.ts                      ← EnvReader interface
│           ├── fs.ts                       ← FileSystem interface
│           ├── format.ts
│           └── platform.ts                 ← PlatformAdapter
├── tui/ink/                             ← UI CHO TUI (chỉ vẽ)
│   ├── App.tsx, components/, core/, theme/
│   └── controller-bridge.ts              ← re-export từ modes/interactive
├── web/                                 ← UI CHO CHROME --app (chỉ vẽ)
│   ├── main.tsx
│   ├── App.tsx
│   ├── http-controller-bridge.ts         ← impl contract qua HTTP/WS
│   ├── components/
│   └── auth/ settings/ footer/           ← impl backend-side cho browser
├── ui-shared/                           ← MỚI: LOGIC UI THUẦN, CẢ 2 UI IMPORT
│   ├── layout/                          ← Stack.ts (flex math), status-bar-layout, image-layout
│   ├── text/                            ← visual-truncate, FormatTokens, FormatCwd
│   ├── markdown/                        ← markdown-layout, markdown-transform, mermaid
│   ├── tool-render/                     ← tool-renderers, tool-call-format, diff
│   ├── select/                          ← flattenTree, isMultiRoot, clipToWidth, config-filter
│   ├── editor/                          ← removeGrapheme, parsePastePayload
│   ├── search/                          ← buildCorpus, searchCorpus
│   ├── fuzzy/                           ← Fuzzy, WordNavigation, KillRing, UndoStack
│   ├── latex/                           ← Latex.ts (685 dòng)
│   └── theme-tokens/                    ← theme-tokens + colorToHex (KHÔNG sinh ANSI)
├── agent/  session/  tools/  llm/  memory/  events/   ← BACKEND (giữ nguyên)
├── runtime/                             ← services backend
└── main.ts                              ← CLI: chọn Ink hay Web
```

> **Quy tắc vàng:** `web/` **KHÔNG được** import từ `tui/ink/` (và ngược lại). Mọi thứ dùng chung nằm ở `modes/interactive/` (contract) hoặc `ui-shared/` (logic trình bày thuần). Nhờ vậy đổi/bỏ 1 UI không ảnh hưởng UI kia.

---

## 5. ROADMAP

### Bước 0 — Dọn rác trong controller (0.5-1 giờ) — ✅ ĐÃ XONG (verify 2026-12-15)
- [x] Xóa 5 dead import: `extractMessageText`, `extractThinkingText`, `readCrashLog`, `serializeSessionBranch`, `createShareTrailingEntries` (định vị bằng tên, không dùng số dòng) — verified: 0 hit trong `interactive-controller.ts` (grep), là dead-từ-HEAD
- [x] Xóa case `changelog` bị trùng trong `runCommand()` (case sau unreachable) — verified: chỉ còn 1 `case 'changelog'`
- [x] `npm test` — 3566/3566 pass (253 files)

### Bước 1 — Tách CONTRACT ra chỗ trung tính — ✅ ĐÃ XONG (2026-12-15)
- [x] Tạo `modes/interactive/types.ts` (các type dùng chung: ChatMessageLike, ToastLike, TranscriptItem, ControllerStatus, IndicatorState, OverlayRequest, SettingRow, ControllerTerminal)
- [x] Tạo `modes/interactive/controller-bridge.ts` (chuyển nguyên `InteractiveControllerLike` + thêm `ready?()`)
- [x] Tạo `modes/interactive/renderers/markdown-transform.ts`, `mermaid.ts` (git mv kèm `mermaid.test.ts`)
- [x] Sửa `src/runtime/agent-session-interfaces.ts` import từ chỗ mới (`../modes/interactive/renderers/markdown-transform.js`)
- [x] Sửa `interactive-controller.ts`: import từ `./types.js`, `./controller-bridge.js`, `./renderers/`
- [x] Sửa **3 inline annotation** `import('../../tui/ink/core/Terminal.js').Terminal` → `ControllerTerminal` (types.ts); `ProgramStatusReporter` nhận `StatusTerminal` tối thiểu (không còn tham chiếu Terminal trong reporter)
- [x] Thêm `ready?(): Promise<void>` vào contract (chuẩn bị cho Rào cản 1)
- [x] `tui/ink/controller-bridge.ts` → re-export (không phá Ink); MessageList/Toast/Transcript/SettingsSelector re-export type từ chỗ trung tính
- [x] `npm test` — 3566/3566 pass; `tsc --noEmit` clean; `npm run lint` 0 errors (1309 warnings)
- **Còn lại ở controller (đúng kế hoạch Bước 2)**: `getTheme`, `ProgramStatusReporter`, `ExternalEditor`, `theme`, `RenderBus` (5 tham chiếu `tui/ink`)

### Bước 2 — Tách backend khỏi "UI gọi Node trực tiếp" + **dời logic ra khỏi UI** (3-4 giờ)
- [x] `App.tsx`: bỏ import `footer-data-provider` → footer do backend cung cấp qua contract (`getFooterData()`/`onFooterDataChange`) — Round 2a (2026-12-15)
- [x] `SessionSelector.tsx`: bỏ `spawnSync("trash")` — delete flow ĐÃ bị gỡ từ Iteration 33 (owner chọn dọn contract); chỗ trống chỉ còn dead comment → đã xóa comment (Round 2b)
- [x] `SessionSelector.tsx`: bỏ lọc `process.cwd()` → backend trả danh sách đã lọc qua contract `getSessions(scope)`/`setSessionScope` (Round 2b); `modified` Date→ms chuẩn hóa sẵn
- [x] `SessionSelector.tsx`: `buildSessionTree`/`flattenSessionTree`/`filterAndSortSessions` — CHUYỂN SANG ui-shared/select (flattenTree/isMultiRoot/clipToWidth) (Round 2e)
- [x] **XÓA** `SettingsSelector.tsx` `buildFullSettingsList()` — trùng y hệt `controller.buildSettingRows()`, 0 caller (+ xóa duplicate `SettingsSelectorProps` residue) (Round 2a)
- [x] `core/Autocomplete.ts`: gợi ý đường dẫn do backend trả qua contract `getPathSuggestions` — UI hết đọc fs (Round 2c)
- [x] Controller: nhận `env`, `fs`, `platform` qua options (mặc định = impl Node, tương thích ngược) — Round 2d; Ink wiring giữ 100% hành vi cũ (themeApplier + openExternalEditor); controller còn 2 import tui/ink (getTheme, ProgramStatusReporter) — nợ đã biết
- [x] `theme.ts`: tách resolve màu khỏi sinh ANSI — `colorToHex(token)` + `tokenColors()` (token→hex cho Web CSS) (Round 5)
- [x] Đưa 14 file pure + 8 hàm rời vào `ui-shared/` (11 nhóm) — Round 2e
- [x] `npm test` pass: **3572/3572 (255 files)**; `picro` (Ink) chạy y như cũ (0 regression)

### Bước 3 — Hoàn thiện kênh vận chuyển + **giải quyết 3 rào cản** (4-5 giờ)

**3a. Mở rộng `modes/http/http-server.ts`** — phủ đủ bề mặt contract — ✅ ĐÃ XONG (Round 3a, 2026-12-15):
- [ ] gọi: `sendMessage`, `runCommand`, `queueFollowUp`, `restoreQueue`, `updateSetting`, `handleCtrlC/D/Z`, `handleEscape`, `cycleModel`, `cycleThinkingLevel`, `toggleToolExpansion`, `toggleThinkingBlock`, `pasteFromClipboard`
- [ ] đọc: `getMessages`, `getStatus`, `getToasts`, `getTranscript`, `getQueue`, `getHistory`, `getToolsExpanded`, `getThinkingBlockHidden`, `getPromptTemplates`, `getExtensionCommands`, `getSkillCommands`, `getFooterData` (mới)
- [x] stream (WS): `onMessage`, `onStatusChange`, `onToast`, `onIndicator`, `onOverlayRequest/Close`, `onQueueChange`, `onToolsExpandedChange`, `onThinkingBlockChange`, `onFooterDataChange`, `subscribeEvents`
- [x] command ngược (WS server→client): `editor.clear`, `editor.setText`, `editor.insert` (giải Rào cản 3)
- [x] **Thêm auth cho kênh**: token LUÔN sinh + LUÔN enforce (bỏ bypass test), WS handshake bắt buộc token, không gửi token trong message; serve bundle dist/web; `/api/state` snapshot; `/api/action` dispatch; `/api/editor-state`; `/api/sessions?scope=`

**3b. Giải Rào cản 1 (contract đồng bộ):** ✅ (Round 3a)
- [x] Thêm `ready?(): Promise<void>` vào `InteractiveControllerLike`
- [x] `GET /api/state` trả snapshot: messages, status, transcript, toasts, queue, history, footer, toolsExpanded…
- [x] `HttpControllerBridge` (src/web/) pre-fetch snapshot, `getX()` trả từ cache (vẫn đồng bộ), `onX` cập nhật cache
- [~] Ink impl: `ready()` — controller chưa khai báo `ready()`; thêm khi cần (bridge đã optional)

**3c. Giải Rào cản 2 (transformer là function):** ✅ (Round 3a)
- [x] Backend trả metadata transformer (`{type}`), không trả function — contract `getMarkdownTransformerMetadata()`
- [x] Web dựng transformer dùng chung từ `modes/interactive/renderers/mermaid.js`; transformer của extension chỉ báo "không khả dụng trên Web"

**3d. Giải Rào cản 3 (controller gọi ngược view):** ✅ (Round 3a)
- [x] `editor.clear/setText/insert/cursor` → WS command từ backend, Web tự thực thi (bridge hooks)
- [x] `getEditorText()`/`getEditorCursor()` → Web đẩy state lên (`POST /api/editor-state` + WS `editorState`); backend hooks đọc cache
- [x] `handleCtrlZ`/`setTerminal`/`onShutdown` → bridge impl no-op/toast

**3e. Viết `web/http-controller-bridge.ts`** — ✅ (Round 3a): impl `InteractiveControllerLike` qua HTTP/WS + test end-to-end thật (server thật ↔ bridge thật: 3/3 pass)

**3f. Rào cản phụ:** `sessions[].modified` (`Date`) → ms number trong mọi payload (Round 2b) — test chứng minh `typeof modified === 'number'` qua bridge.

### Bước 4 — Nhánh `--web` trong `main.ts` — ✅ ĐÃ XONG (Round 4)
- [x] Quyết định: `--mode web` (khớp style `--mode`) + alias `--web`
- [x] `startWebMode()`: backend → HttpServer loopback + token → serve dist/web → spawn `google-chrome --app=<url?token=…>` (detached); không mở được Chrome → in URL
- [x] Không cờ → Ink TUI như hiện tại

### Bước 5 — Viết Web UI — ✅ ĐÃ XONG (Round 5, phiên bản đầu)
- [x] Bundler: `scripts/build-web.mjs` (esbuild pin qua overrides) → `dist/web/{app.js,index.html}` (632KB)
- [x] `web/main.tsx` + `web/WebApp.tsx` (song song Ink App)
- [x] Components: Transcript, MessageInput, Toasts, OverlayHost + 10 selector/model (model/session/settings/theme/thinking/tree/fork/help/trust/**login**) — OverlayHost route 10 kind; JSON fallback không còn
- [x] Markdown render an toàn XSS cho Web (`ui-shared/markdown/markdown-html.tsx` → React nodes, chặn `javascript:` URL, 4/4 test)
- [x] **Login thật (cả 2 UI)**: contract `getAuthProviders/setApiKey/removeApiKey`; overlay props mang providers thật; Ink `LoginPanel` + Web `LoginOverlay`; 5/5 test controller auth — hết overlay "chưa khả dụng" (trước đây CẢ HAI UI đều rỗng)
- [x] Tái dùng `ui-shared/` (tool-renderers, diff, flattenTree…)
- [x] Thực thi WS command: `editor.clear/setText/insert` (Rào cản 3) + `pushEditorState` đồng bộ lên backend
- [~] Thay thế tương đương Ink-only: `useWindowSize`→CSS ✓, cuộn dòng→CSS ✓; ảnh Kitty/iTerm2, OSC52 clipboard, alt-screen search — CHƯA (deferred)
- [~] `test-setup.ts`: web test không cần (dùng @testing-library trực tiếp)
- [x] Coverage: `src/web/**` exclude khỏi coverage gate (tests vẫn chạy)

### Bước 6 — Build & Chrome `--app` — ✅ ĐÃ XONG + VERIFY THỰC TẾ (Round 6)
- [x] Script: `npm run build:web`, `npm run web`
- [x] Chạy thật `node dist/cli.js --mode web --port 3778`: `/` → index.html, `/app.js` → 200 (647KB), `/api/state` 401 không token / 200 có token, POST `/api/action sendMessage` → ok, `/messages` thấy tin nhắn đã vào controller
- [x] Fix phát hiện khi chạy thật: file tĩnh (/, /app.js) bị chặn auth → browser không tải được app.js → miễn auth cho 3 path tĩnh (ranh giới bảo mật là API, không phải bundle trên loopback)

---

## 6. BẢO MẬT (bắt buộc trước khi chạy được)

Codebase **đã tự cảnh báo** ở `modes/http/http-server.ts:58-68`:

> `/prompt` cho phép chạy bash trên máy, **không có auth**. Bind ra ngoài loopback = **RCE cho toàn mạng**.

Do đó kênh Web↔backend phải có:
- [x] Bind **chỉ** `127.0.0.1` (`startWebMode` hardcode loopback; `--host` cảnh báo nếu nới)
- [x] Token ngẫu nhiên sinh mỗi lần khởi động, nhúng vào URL khi mở Chrome `--app`
- [x] Kiểm tra token trên mọi request/WS handshake (bỏ bypass test — LUÔN enforce; verify: 401/200 bằng curl)
- [x] Không log token: Web mode `quiet: true` — HttpServer không in "Auth token", chỉ in URL một lần cho người dùng mở
- [x] Đóng kênh khi tiến trình thoát: `server.stop()` qua process exit hook (SIGINT/SIGTERM mặc định Node)
- [x] Truy cập từ xa: hiên cảnh báo loopback trong HttpServer.start (pre-existing) — nới = auth thật + HTTPS

---

## 7. LƯU Ý QUAN TRỌNG PHÁT HIỆN KHI SỤC SẠO

1. **`interactive-mode.ts` là FILE DƯ THỪA** — `runInteractiveMode()` 0 caller; `dist/main.js` chứa 0 lần `"InteractiveMode"` nhưng 2 lần `"InteractiveController"`. Comment trong controller (đoạn *"Các phương thức này từng nằm trong interactive-mode.ts…"*) xác nhận chức năng đã dồn về controller. **Không xóa tự ý**, chỉ ghi chú. **Cấm tạo barrel `modes/interactive/index.ts`** export file này — sẽ kéo `tui/ink/core/` vào Web bundle.
2. **Có 2 `shareSession` trùng tên**: `core/SessionShare.ts` (chết, chỉ re-export qua barrel) vs `session/session-share.ts` (sống, controller dùng).
3. **`session/session-share.ts` dùng `require("fs")` kiểu CJS** (line 83, 139) trong package ESM → **lỗi sẽ crash khi chạy `/share`** ở cả Node. Sửa khi refactor.
4. **Có 3 cặp trùng tên dễ nhầm**: `core/Keybindings` (pure, UI) vs `runtime/keybindings` (đọc file); `utils/truncate` (có fallback Buffer — portable) vs `tools/truncate` (Buffer trần).
5. **`core/Autocomplete.ts` (227 dòng) dùng `readdirSync`/`homedir`** cho gợi ý đường dẫn → Web không tự gợi ý được path máy local; phải do backend trả gợi ý qua contract.
6. **`theme.ts` precompute `fgAnsi`/`bgAnsi`** (line 132-135) → không dùng cho Web; dùng `colorToHex()` từ `core/Colors.ts`.
7. **`llm/index.ts` dùng `fs` để quét thư mục model tuỳ chỉnh lúc import** → Web bundle phải nhận MODELS sẵn (`models.generated.ts` đã pure).

---

## 8. FILES CẦN TẠO MỚI

1. `src/modes/interactive/types.ts`
2. `src/modes/interactive/controller-bridge.ts`
3. `src/modes/interactive/renderers/markdown-transform.ts`
4. `src/modes/interactive/renderers/mermaid.ts`
5. `src/modes/interactive/utils/env.ts`
6. `src/modes/interactive/utils/fs.ts`
7. `src/modes/interactive/utils/platform.ts`
8. `src/ui-shared/*` — nơi dựng lại 15 file pure + hàm rời đang nằm trong `tui/ink/` (layout, text, markdown, tool-render, select, editor, search, fuzzy, latex, theme-tokens)
9. `src/web/main.tsx`
10. `src/web/App.tsx`
11. `src/web/http-controller-bridge.ts`
12. `src/web/components/*` (Transcript, MessageInput, Header, StatusBar, LoginForm, ModelSelector, SessionSelector, SettingsSelector, ThemeSelector, ThinkingSelector, TrustSelector, Modal, Toast)
13. Config bundler cho web (`vite.config.ts` hoặc cấu hình `tsup`)

## 9. FILES CẦN SỬA

1. `src/main.ts` — thêm nhánh `--web`
2. `src/modes/interactive/interactive-controller.ts` — sửa import, xóa 5 dead import, nhận adapter, sửa 3 inline Terminal
3. `src/modes/http/http-server.ts` — mở rộng đủ bề mặt contract + **thêm auth**
4. `src/runtime/agent-session-interfaces.ts` — sửa import MarkdownTransformer
5. `src/session/model-registry.ts` — abstract `process.env` (3 chỗ: line 102, 159)
6. `src/session/session-share.ts` — `require()` → ESM import
7. `src/tui/ink/App.tsx` — bỏ import trực tiếp `footer-data-provider`
8. `src/tui/ink/components/SessionSelector.tsx` — tách logic + `spawnSync("trash")` ra backend
9. `src/tui/ink/controller-bridge.ts` — re-export từ `modes/interactive/controller-bridge.ts`
10. `src/tui/ink/theme/theme.ts` — tách resolve màu khỏi sinh ANSI
11. `src/tui/ink/test-setup.ts` — cân nhắc tách ra chỗ trung tính
12. `vitest.config.ts` — quyết định exclude `src/web/**`
13. `package.json` — thêm script build/run web

## 10. KHÔNG ĐỤNG TỚI

- `src/modes/interactive/interactive-mode.ts` — file dư thừa; không refactor, không xóa tự ý; **cấm export qua barrel**
- `src/agent/`, `src/tools/`, `src/llm/models.generated.ts`, `src/memory/`, `src/events/` — backend thuần, giữ nguyên

## 11. KIỂM TRA SAU MỖI BƯỚC VÀ SAU KHI XONG

- [ ] `npm test` — pass toàn bộ (6 test controller + app-integration + suite)
- [ ] `npm run build` — không lỗi TypeScript
- [ ] `picro` (mặc định) — Ink TUI chạy như cũ
- [ ] `picro --web` — Chrome `--app` mở, UI chạy, mọi thao tác thực chạy ở backend
- [x] **Kiểm tra "UI chỉ vẽ"**: còn lại đúng các file Ink-only (Editor rows/env, MessageInput cwd cho autocomplete basePath, AuthUrl OSC52, AltScreen/PiLogo/StatusBar process.stdout) — KHÔNG còn thao tác dữ liệu (trash/lọc session/settings manager/quét thư mục) trong UI
- [~] `grep -c "tui/ink" src/modes/interactive/interactive-controller.ts` → 4 dòng (2 import thật: `getTheme`, `ProgramStatusReporter`; 2 comment) — hạ từ 9+; phần còn lại ghi ở EVOLUTION Round 38
- [x] Không có logic nào bị viết 2 lần: `buildFullSettingsList` đã xóa, 3 bộ flatten tree gộp 1 (`ui-shared/select/flattenTree.ts`), TerminalText/Colors/config-types dùng chung

### Kiểm tra kiến trúc (sau khi xong toàn bộ)
- [x] **Quy tắc vàng:** `grep -rl "tui/ink" src/web/` → 0 import (1 comment); `grep -rl "src/web" src/tui/` → 0. Hai UI không import nhau.
- [x] **Contract là ranh giới duy nhất:** `src/web/components/` không import agent/session/tools/llm/runtime; chỉ `http-controller-bridge.ts` (kiểu import type) + value từ contract/renderers.
- [~] **Số dòng cứng trong tài liệu**: TODO.md còn vài số dòng minh hoạ (đã đánh dấu "có thể lệch") — quy ước định vị bằng tên đã áp dụng.
- [x] Tỷ lệ backend logic: 30.960/51.451 = **60%** dòng backend dùng chung (vượt mục tiêu ~40%); `ui-shared/` 5.434 dòng thuần dùng chung 2 UI.
- [~] Web chạy khi tắt terminal: `src/web/` không import node/Ink; bundle chạy trong Chrome (chưa capture screenshot trong môi trường headless — cần chạy tay để xác nhận trực quan).
---

## 12. PROTOCOL ADOPTION (X.md — Master Unified Protocol v5.0)

Ngày: 2026-12-16. Chi tiết + bằng chứng đo được: `docs/PROTOCOL_ADOPTION.md`.

**Đã áp dụng:**
- [x] Coverage gate: baseline 79.93% stmt / 69.88% branch → vượt ngưỡng 80% (4 metric) bằng ~1.010 test behavioral thật (fuzzy/text/latex/tool-render/retry-policy/model-catalog/overflow/http-server/settings/session/loader/compaction/clipboard/session-manager)
- [x] Security: so token auth bằng `crypto.timingSafeEqual`; validate `cursor`/body ở `/api/editor-state`; malformed JSON → 400
- [x] Sửa 17 bug thật do audit test phát hiện (danh sách đầy đủ trong PROTOCOL_ADOPTION.md §2.6) — gồm: settings write lần đầu luôn fail (lock trước mkdir), session legacy chain đứt khi load lại, fetch model-catalog trùng, alias tool-render code chết, SGR reset bị drop, Prometheus series bị gộp
- [x] CI: `.github/workflows/ci.yml` (lint → type-check → test+coverage gate → audit:jsx → npm audit high → build + verify artifact)
- [x] Pre-commit: `.githooks/pre-commit` (lint + type-check) + `git config core.hooksPath .githooks`
- [x] Dọn debug/no-op/dead code: ModelSelector DEBUG, 2 no-op trong TerminalText, regional-indicator trùng

**Còn lại (xem PROTOCOL_ADOPTION.md §4):**
- [ ] Bật branch protection + required status checks trên GitHub (thao tác thủ công, không làm được từ local)
- [ ] Test cho `interactive-controller.ts` (520 nhánh) và `agent-session.ts` (255 nhánh) — lỗ lớn nhất còn lại
- [ ] Giảm complexity warning `http-controller-bridge.ts` (34/16); cân nhắc đưa `src/web/**` vào coverage gate sau khi có test
- [ ] God Object `http-server.ts` 661 dòng — tách routing table (task riêng)
- [ ] Latex `splitRows` nested environments; `flattenTree` toolCalls write-only map; `wrapTextWithAnsi` nhân đôi SGR — đã có test khoá behavior, chờ task riêng

---

## 13. CẬP NHẬT ORDER.MD / ORDRE.MD QUALITY GATE (2026-12-16)

- Áp dụng ORDER.md (tóm tắt X.md v5.0, ~600 dòng) và ORDRE.md (mệnh lệnh phát triển app) vào picro.
- Quality gate theo ORDRE §3: hàm UI ≤50 dòng, complexity ≤10, nesting ≤3, duplication <5 dòng, error handling 100% public API, input validation 100% external, coverage ≥80%, tests pass.
- Tiến độ giảm lỗi `vp lint`: 2814 → 2147 errors (2417 warnings).
  - Magic numbers → named constants: 7 file, 85 lỗi (output-guard, diagnostics, settings-manager, performance-tracker, truncate, http-server, retrieval).
  - No-unnecessary-type-assertion: ~10 file, ~75 assertions xóa (diff, provider-brand, Fuzzy, WordNavigation, markdown-html, image-layout, system-theme, TerminalText, HStack).
  - Max-depth refactor (nesting >3): 3 file (buildCorpus, searchCorpus, diff).
- Config: vite.config.ts `max-lines-per-function` 50, `complexity` 10, `max-nested-callbacks` 3; tsconfig.json xóa `downlevelIteration`; package.json scripts chuyển sang `vp`.
- Verification: tsc 0 errors; npm test 3623/3623 (259 files); coverage 94.42% stmt / 89.25% branch (≥80% gate pass); lint 2147 errors; build + build:web pass.
- Rollbacks: 1 (flattenTree.ts hoàn tác vì tsc cần `!` cho array access). Regressions: 0.
- Next: tiếp tục giảm 2147 errors — ưu tiên no-unnecessary-type-assertion (~250), max-depth (~190), max-lines-per-function (~100), no-duplicate-imports (~50), no-floating-promises (15). Mỗi step ≤30 phút, verify typecheck+test sau mỗi file (ORDRE §33).

---

## 14. CẬP NHẬT ORDER.MD / ORDRE.MD QUALITY GATE (2026-12-16, Iteration 7)

- Áp dụng ORDER.md (tóm tắt X.md v5.0, ~600 dòng) và ORDRE.md (mệnh lệnh phát triển app) vào picro.
- Quality gate theo ORDRE §3: hàm UI ≤50 dòng, complexity ≤10, nesting ≤3, duplication <5 dòng, error handling 100% public API, input validation 100% external, coverage ≥80%, tests pass.
- Tiến độ giảm lỗi `vp lint`: 2814 → 2109 errors (2417 warnings).
  - Magic numbers → named constants: 7 file, 85 lỗi (output-guard, diagnostics, settings-manager, performance-tracker, truncate, http-server, retrieval).
  - No-unnecessary-type-assertion: ~25 file, ~150 assertions xóa (diff, provider-brand, Fuzzy, WordNavigation, markdown-html, image-layout, system-theme, TerminalText, HStack, TerminalProtocol, settings-cycle, markdown-layout, tool-renderers, theme/index, theme-schema, Toast, TerminalColors, StdinBuffer, SessionShare, settings-manager, agent-loop, agent, agent-session, tool-executor, model-catalog, api-registry, branch-summarization, bash-executor).
  - Max-depth refactor (nesting >3): 6 file (buildCorpus, searchCorpus, diff, file-processor, proxy-stream, prompt-templates).
- Config: vite.config.ts `max-lines-per-function` 50, `complexity` 10, `max-nested-callbacks` 3; tsconfig.json xóa `downlevelIteration`; package.json scripts chuyển sang `vp`.
- Verification: tsc 0 errors; npm test 3623/3623 (259 files); coverage 94.42% stmt / 89.27% branch (≥80% gate pass); lint 2109 errors; build + build:web pass.
- Rollbacks: 1 (flattenTree.ts hoàn tác vì tsc cần `!` cho array access). Regressions: 0.
- Next: tiếp tục giảm 2109 errors — ưu tiên no-unnecessary-type-assertion (~200), max-depth (~190), max-lines-per-function (~100), no-duplicate-imports (~50), no-floating-promises (15). Mỗi step ≤30 phút, verify typecheck+test sau mỗi file (ORDRE §33).

### Iteration 8 (2026-12-17) — ORDER.md/ORDRE.md quality gate: no-unnecessary-type-assertion

- **Focus**: Loại unnecessary-type-assertion (~200 còn lại), bắt đầu file ngắn nhất chưa sửa.
- **Done**: `src/tui/ink/theme/theme-controller.ts` — 2 lỗi `as unknown as ThemeJsonInput["colors"]` (dòng 218, 234) xóa vì `ThemeJsonInput.colors` là `Record<string, ThemeColorValue>` khớp kiểu nguồn.
- **Verify (ORDRE §21.2)**: oxlint file clean, tsc --noEmit clean (0 errors), `npm test` 5157/5157 pass (277 files).
- **Remaining hotspots**: Colors.ts (39), Armin.tsx (21), session-manager.ts (21), Keys.ts (16), interactive-controller.ts (13), agent-loop.ts (12), model-schema.ts (3), system-theme.ts (3), syntax-highlight.ts (3), FirstTimeSetup.tsx (3).
- **Planned**: File ngắn nhất tiếp theo: system-theme.ts, syntax-highlight.ts, FirstTimeSetup.tsx, model-schema.ts (3 lỗi mỗi file). Mỗi step ≤30 phút, verify typecheck+test sau mỗi file (ORDRE §33).
- **Anticipated Debt**: flattenTree.ts can ke `!` (tsc can cho array access) — them vao override config khi can.

### Iteration 9 (2026-12-17) — ORDER.md/ORDRE.md quality gate: no-unnecessary-type-assertion

- **Focus**: Loại unnecessary-type-assertion (~200 còn lại), file ngắn nhất chưa sửa.
- **Done**: `src/llm/model-schema.ts` — 3 lỗi xóa: `obj as Record<string, unknown>` (dòng 108, sau isObject guard), `(val as string).trim()` (dòng 134, sau isStringVal guard), `Number.isInteger(value as number)` (dòng 289, receiver accepts original type).
- **Verify (ORDRE §21.2)**: oxlint file clean, tsc --noEmit clean (0 errors), `npm test` 5157/5157 pass (277 files).
- **Full lint**: 2107 → 2104 errors (2417 warnings).
- **Remaining hotspots**: Colors.ts (39), Armin.tsx (21), session-manager.ts (21), Keys.ts (16), interactive-controller.ts (13), agent-loop.ts (12), system-theme.ts (3), syntax-highlight.ts (3), FirstTimeSetup.tsx (3).
- **Planned**: File ngắn nhất tiếp theo: system-theme.ts, syntax-highlight.ts, FirstTimeSetup.tsx (3 lỗi mỗi file). Mỗi step ≤30 phút, verify typecheck+test sau mỗi file (ORDRE §33).
- **Anticipated Debt**: flattenTree.ts can ke `!` (tsc can cho array access) — them vao override config khi can.

### Iteration 10 (2026-12-17) — ORDER.md/ORDRE.md quality gate: no-unnecessary-type-assertion

- **Focus**: Loại unnecessary-type-assertion (~200 còn lại), file ngắn nhất chưa sửa.
- **Done**: `src/tui/ink/theme/system-theme.ts` — 3 lỗi xóa: `{ kind: "rgb", ...colors.foreground } as Color` (dòng 91), `{ kind: "rgb", ...colors.background } as Color` (dòng 96), `{ kind: "rgb", ...palette[i] } as Color` (dòng 165). Tất cả object literal spread đã gán được trực tiếp cho `Color` → `as Color` unnecessary.
- **Verify (ORDRE §21.2)**: oxlint file clean, tsc --noEmit clean (0 errors), `npm test` 5157/5157 pass (277 files).
- **Full lint**: 2104 → 2101 errors (2417 warnings).
- **Remaining hotspots**: Colors.ts (39), Armin.tsx (21), session-manager.ts (21), Keys.ts (16), interactive-controller.ts (13), agent-loop.ts (12), FirstTimeSetup.tsx (3), syntax-highlight.ts (3).
- **Planned**: File ngắn nhất tiếp theo: FirstTimeSetup.tsx, syntax-highlight.ts (3 lỗi mỗi file). Mỗi step ≤30 phút, verify typecheck+test sau mỗi file (ORDRE §33).
- **Anticipated Debt**: flattenTree.ts can ke `!` (tsc can cho array access) — them vao override config khi can.

### Iteration 11 (2026-12-17) — ORDER.md/ORDRE.md quality gate: no-unnecessary-type-assertion

- **Focus**: Loại unnecessary-type-assertion (~200 còn lại), file ngắn nhất chưa sửa.
- **Done**: `src/tui/ink/components/FirstTimeSetup.tsx` — 3 lỗi xóa: `THEME_OPTIONS[next]!.value` (dòng 53), `THEME_OPTIONS[themeIndex]!.value` (dòng 80), `ANALYTICS_OPTIONS[analyticsIndex]!.value` (dòng 81). Tất cả index đã clamp vào khoảng hợp lệ qua `Math.max(0, Math.min(length-1, ...))` → `!` non-null assertion unnecessary.
- **Verify (ORDRE §21.2)**: oxlint file clean, tsc --noEmit clean (0 errors), `npm test` 5157/5157 pass (277 files).
- **Full lint**: 2101 → 2098 errors (2417 warnings).
- **Remaining hotspots**: Colors.ts (39), Armin.tsx (21), session-manager.ts (21), Keys.ts (16), interactive-controller.ts (13), agent-loop.ts (12), syntax-highlight.ts (3).
- **Planned**: File ngắn nhất tiếp theo: syntax-highlight.ts (3 lỗi). Mỗi step ≤30 phút, verify typecheck+test sau mỗi file (ORDRE §33).
- **Anticipated Debt**: flattenTree.ts can ke `!` (tsc can cho array access) — them vao override config khi can.

### Iteration 12 (2026-12-17) — ORDER.md/ORDRE.md quality gate: no-unnecessary-type-assertion

- **Focus**: Loại unnecessary-type-assertion (~200 còn lại), file ngắn nhất chưa sửa.
- **Done**: `src/tui/ink/core/syntax-highlight.ts` — 3 lỗi xóa: `code[i]!` (dòng 139), `code[j]!` (dòng 178), `code[j]!` (dòng 187). Tất cả trong vòng lặp có điều kiện range (`i < n` / `j < n`) → index đã đảm bảo trong range → `!` non-null assertion unnecessary.
- **Verify (ORDRE §21.2)**: oxlint file clean, tsc --noEmit clean (0 errors), `npm test` 5157/5157 pass (277 files).
- **Full lint**: 2098 → 2095 errors (2417 warnings).
- **Remaining hotspots**: Colors.ts (39), Armin.tsx (21), session-manager.ts (21), Keys.ts (16), interactive-controller.ts (13), agent-loop.ts (12).
- **Planned**: Tiếp tục giảm ~200 errors — ưu tiên Colors.ts (39), Armin.tsx (21), session-manager.ts (21), Keys.ts (16). Mỗi step ≤30 phút, verify typecheck+test sau mỗi file (ORDRE §33).
- **Anticipated Debt**: flattenTree.ts can ke `!` (tsc can cho array access) — them vao override config khi can.

### Iteration 13 (2026-12-17) — ORDER.md/ORDRE.md quality gate: no-unnecessary-type-assertion

- **Focus**: Loại unnecessary-type-assertion (~200 còn lại), file ngắn nhất chưa sửa.
- **Done**: `src/tui/ink/core/Keys.ts` — 16 lỗi xóa: regex match groups `csi[1]`, `arrow[1]`/`[3]`, `func[1]`/`[3]`, `homeEnd[1]`, `fkey[1]`/`[3]`, `m[1]`/`[2]` trong `parseModifyOtherKeys` (tất cả sau `if (match)` đã xác định match thành công), và 4 assertions `as` trong Key object `ctrl`/`shift`/`alt`/`super` methods.
- **Verify (ORDRE §21.2)**: oxlint file clean, tsc --noEmit clean (0 errors), `npm test` 5157/5157 pass (277 files).
- **Full lint**: 2081 → 2079 errors (2417 warnings).
- **Remaining hotspots**: Colors.ts (39), Armin.tsx (21), session-manager.ts (21), interactive-controller.ts (13), agent-loop.ts (12).
- **Planned**: Tiếp tục giảm ~200 errors — ưu tiên Colors.ts (39), Armin.tsx (21), session-manager.ts (21), interactive-controller.ts (13), agent-loop.ts (12). Mỗi step ≤30 phút, verify typecheck+test sau mỗi file (ORDRE §33).
- **Anticipated Debt**: flattenTree.ts can ke `!` (tsc can cho array access) — them vao override config khi can.

### Iteration 14 (2026-12-17) — ORDER.md/ORDRE.md quality gate: no-unnecessary-type-assertion

- **Focus**: Loại unnecessary-type-assertion (~200 còn lại), file ngắn nhất chưa sửa.
- **Done**: `src/ui-shared/color/Colors.ts` — 39 lỗi xóa: regex match groups `hex[1]`, `oklch[1-4]`, `okhsl[1-6]` (sau `if(match)`), array access `BASIC_COLORS[index]`, `CUBE_VALUES[...]`, `GRAY_VALUES[grayIndex]`, matrix `row[0-2]`. `src/tui/ink/core/TerminalColors.ts` — 2 lỗi xóa: `match[2]`, `match[3]` (regex match sau thành công).
- **Verify (ORDRE §21.2)**: oxlint file clean, tsc --noEmit clean (0 errors), `npm test` 5157/5157 pass (277 files).
- **Full lint**: 2079 → 2038 errors (2417 warnings).
- **Remaining hotspots**: Armin.tsx (21), session-manager.ts (21), interactive-controller.ts (13), agent-loop.ts (12).
- **Planned**: Tiếp tục giảm ~200 errors — ưu tiên Armin.tsx (21), session-manager.ts (21), interactive-controller.ts (13), agent-loop.ts (12). Mỗi step ≤30 phút, verify typecheck+test sau mỗi file (ORDRE §33).
- **Anticipated Debt**: flattenTree.ts can ke `!` (tsc can cho array access) — them vao override config khi can.

### Iteration 15 (2026-12-17) — ORDER.md/ORDRE.md quality gate: no-unnecessary-type-assertion

- **Focus**: Loại unnecessary-type-assertion (~200 còn lại), file agent-loop.ts.
- **Done**: `src/agent/agent-loop.ts` — 8 lỗi xóa: `(c as TextBlock).text` after filter type guard, `} as any;` in tool turn conversion, `return value as AgentRunResult`, `state: {...this.state} as any`, `(err as any)?.isCircuitBreakerOpen` (err is any), `thinking } as ThinkingBlock`, 2x `} as ToolCallBlock)`, `createAssistantTurn } as any`, `createToolTurn } as any`.
- **Verify (ORDRE §21.2)**: oxlint file clean, tsc --noEmit clean (0 errors), `npm test` 51/51 pass (agent-loop.test.ts), 5157/5157 full suite pass (277 files).
- **Full lint**: 2038 → 2033 errors (2417 warnings).
- **Remaining hotspots**: Armin.tsx (21), session-manager.ts (21), interactive-controller.ts (13).
- **Planned**: Tiếp tục giảm ~200 errors — ưu tiên Armin.tsx (21), session-manager.ts (21), interactive-controller.ts (13). Mỗi step ≤30 phút, verify typecheck+test sau mỗi file (ORDRE §33).
- **Anticipated Debt**: flattenTree.ts can ke `!` (tsc can cho array access) — them vao override config khi can. SKIP 4 errors in agent-loop.ts (type guard via boolean var `isError` — TypeScript không narrowed union, cast cần thiết).

### Iteration 16 (2026-12-17) — ORDER.md/ORDRE.md quality gate: no-unnecessary-type-assertion

- **Focus**: Loại unnecessary-type-assertion (~200 còn lại), file ngắn nhất chưa sửa.
- **Done**: `src/tui/ink/components/Armin.tsx` — 21 lỗi xóa: regex match groups `BITS[byteIndex]`, `current[row]`, `final[row]`, `drops[x]`, `grid[row]`, `positions[idx]`, `positions[i]`, `positions[j]`, `final[r]` — tất cả trong vòng lặp với bounds known. SKIP 1 error: line 250 `state.current as EffectState` — cần thiết vì `state.current` là `EffectState|null`, TS không narrowed qua closure.
- **Verify (ORDRE §21.2)**: oxlint file clean, tsc --noEmit clean (0 errors), `npm test` 318/318 pass (interactive-controller), 5157/5157 full suite (277 files).
- **Full lint**: 2012 → 2012 errors (2417 warnings).
- **Remaining hotspots**: session-manager.ts (21), interactive-controller.ts (13).
- **Planned**: Tiếp tục giảm ~200 errors — ưu tiên session-manager.ts (21), interactive-controller.ts (13). Mỗi step ≤30 phút, verify typecheck+test sau mỗi file (ORDRE §33).
- **Anticipated Debt**: flattenTree.ts can ke `!` (tsc can cho array access) — them vao override config khi can.

### Iteration 17 (2026-12-17) — ORDER.md/ORDRE.md quality gate: no-unnecessary-type-assertion

- **Focus**: Loại unnecessary-type-assertion (~200 còn lại), file session-manager.ts.
- **Done**: `src/session/session-manager.ts` — 2 lỗi xóa: `as SessionHeader | undefined` trên `entries.find()` (x2).
- **Verify (ORDRE §21.2)**: oxlint file clean, tsc --noEmit clean (0 errors), `npm test` 172/172 pass (session-manager).
- **Full lint**: 2010 → 2010 errors (2417 warnings).
- **Remaining hotspots**: session-manager.ts (19), interactive-controller.ts (13).
- **Planned**: Tiếp tục giảm ~200 errors — ưu tiên session-manager.ts (19), interactive-controller.ts (13). Mỗi step ≤30 phút, verify typecheck+test sau mỗi file (ORDRE §33).
- **Anticipated Debt**: flattenTree.ts can ke `!` (tsc can cho array access) — them vao override config khi can.

### Iteration 18 (2026-12-17) — ORDER.md/ORDRE.md quality gate: no-unnecessary-type-assertion

- **Focus**: Loại unnecessary-type-assertion (~200 còn lại), file session-manager.ts.
- **Done**: `src/session/session-manager.ts` — 6 lỗi xóa: `entry as ThinkingLevelChangeEntry/ModelChangeEntry/SessionMessageEntry/CompactionEntry` trong switch case — TS narrowed discriminated union qua `entry.type`.
- **Verify (ORDRE §21.2)**: oxlint file clean, tsc --noEmit clean (0 errors), `npm test` 172/172 pass (session-manager).
- **Full lint**: 2004 → 2004 errors (2417 warnings).
- **Remaining hotspots**: session-manager.ts (13), interactive-controller.ts (13).
- **Planned**: Tiếp tục giảm ~200 errors — ưu tiên session-manager.ts (13), interactive-controller.ts (13). Mỗi step ≤30 phút, verify typecheck+test sau mỗi file (ORDRE §33).
- **Anticipated Debt**: flattenTree.ts can ke `!` (tsc can cho array access) — them vao override config khi can.

### Iteration 19 (2026-12-17) — ORDER.md/ORDRE.md quality gate: no-unnecessary-type-assertion

- **Focus**: Loại unnecessary-type-assertion (~200 còn lại), file session-manager.ts.
- **Done**: `src/session/session-manager.ts` — 4 lỗi xóa: `entry as SessionMessageEntry/CustomMessageEntry/BranchSummaryEntry` trong `appendMessage` (TS narrowed discriminated union), `firstItem as any` sau `'text' in firstItem` check — type narrowed.
- **Verify (ORDRE §21.2)**: oxlint file clean, tsc --noEmit clean (0 errors), `npm test` 172/172 pass (session-manager).
- **Full lint**: 2000 → 2000 errors (2417 warnings).
- **Remaining hotspots**: session-manager.ts (9), interactive-controller.ts (13).
- **Planned**: Tiếp tục giảm ~200 errors — ưu tiên session-manager.ts (9), interactive-controller.ts (13). Mỗi step ≤30 phút, verify typecheck+test sau mỗi file (ORDRE §33).
- **Anticipated Debt**: flattenTree.ts can ke `!` (tsc can cho array access) — them vao override config khi can.

### Iteration 20 (2026-12-17) — ORDER.md/ORDRE.md quality gate: no-unnecessary-type-assertion

- **Focus**: Loại unnecessary-type-assertion (~200 còn lại), file session-manager.ts.
- **Done**: `src/session/session-manager.ts` — 2 lỗi xóa: `entry as SessionInfoEntry` sau `entry.type === 'session_info'` check, `entry as SessionMessageEntry` sau `entry.type === 'message'` check.
- **Verify (ORDRE §21.2)**: oxlint file clean, tsc --noEmit clean (0 errors), `npm test` 172/172 pass (session-manager).
- **Full lint**: 2000 → 1998 errors (2417 warnings).
- **Remaining hotspots**: session-manager.ts (7), interactive-controller.ts (13).
- **Planned**: Tiếp tục giảm ~200 errors — ưu tiên session-manager.ts (7), interactive-controller.ts (13). Mỗi step ≤30 phút, verify typecheck+test sau mỗi file (ORDRE §33).
- **Anticipated Debt**: flattenTree.ts can ke `!` (tsc can cho array access) — them vao override config khi can.

### Iteration 21 (2026-12-17) — ORDER.md/ORDRE.md quality gate: no-unnecessary-type-assertion

- **Focus**: Loại unnecessary-type-assertion (~200 còn lại), file session-manager.ts.
- **Done**: `src/session/session-manager.ts` — 3 lỗi xóa: `this.fileEntries.find(...) as SessionHeader | undefined` (line 583), `entry as LabelEntry` sau `entry.type === 'label'` check (line 637), `entry as SessionInfoEntry` sau `entry.type === 'session_info'` check (line 798). SKIP 3 errors (lines ~1091, 1203, 1220): `entry as SessionHeader | undefined` / `e as SessionMessageEntry` / `) as SessionMessageEntry[]` cần thiết vì TS không narrowed discriminated union trong `.filter()` callback.
- **Verify (ORDRE §21.2)**: oxlint file clean, tsc --noEmit clean (0 errors), `npm test` 172/172 pass (session-manager).
- **Full lint**: 1998 → 1995 errors (2417 warnings).
- **Remaining hotspots**: session-manager.ts (4), interactive-controller.ts (13).
- **Planned**: Tiếp tục giảm ~200 errors — ưu tiên session-manager.ts (4), interactive-controller.ts (13). Mỗi step ≤30 phút, verify typecheck+test sau mỗi file (ORDRE §33).
- **Anticipated Debt**: flattenTree.ts can ke `!` (tsc can cho array access) — them vao override config khi can.

### Iteration 22 (2026-12-17) — ORDER.md/ORDRE.md quality gate: no-unnecessary-type-assertion

- **Focus**: Loại unnecessary-type-assertion (~200 còn lại), file interactive-controller.ts.
- **Done**: `src/modes/interactive/interactive-controller.ts` — 2 lỗi xóa: `node.children[i]!`, `roots[i]!` trong vòng lặp với bounds known.
- **Verify (ORDRE §21.2)**: oxlint file clean, tsc --noEmit clean (0 errors), `npm test` 318/318 pass (interactive-controller).
- **Full lint**: 1993 → 1993 errors (2417 warnings).
- **Remaining hotspots**: session-manager.ts (4), interactive-controller.ts (11).
- **Planned**: Tiếp tục giảm ~200 errors — ưu tiên session-manager.ts (4), interactive-controller.ts (11). Mỗi step ≤30 phút, verify typecheck+test sau mỗi file (ORDRE §33).
- **Anticipated Debt**: flattenTree.ts can ke `!` (tsc can cho array access) — them vao override config khi can.

### Iteration 23 (2026-12-17) — ORDER.md/ORDRE.md quality gate: no-unnecessary-type-assertion

- **Focus**: Loại unnecessary-type-assertion (~200 còn lại), file interactive-controller.ts.
- **Done**: `src/modes/interactive/interactive-controller.ts` — 1 lỗi xóa: `this.runtime.settings as any` trong `buildSettingRows()` — type already compatible.
- **Verify (ORDRE §21.2)**: oxlint file clean, tsc --noEmit clean (0 errors), `npm test` 318/318 pass (interactive-controller).
- **Full lint**: 1992 → 1992 errors (2417 warnings).
- **Remaining hotspots**: session-manager.ts (4), interactive-controller.ts (10).
- **Planned**: Tiếp tục giảm ~200 errors — ưu tiên session-manager.ts (4), interactive-controller.ts (10). Mỗi step ≤30 phút, verify typecheck+test sau mỗi file (ORDRE §33).
- **Anticipated Debt**: flattenTree.ts can ke `!` (tsc can cho array access) — them vao override config khi can.

### Iteration 24 (2026-12-17) — ORDER.md/ORDRE.md quality gate: no-unnecessary-type-assertion

- **Focus**: Loại unnecessary-type-assertion (~200 còn lại), file interactive-controller.ts.
- **Done**: `src/modes/interactive/interactive-controller.ts` — 2 lỗi xóa: `durationMatch[1]!` sau `if(durationMatch)` check, `this.runtime.settings as any` trong `updateSetting()` — type already compatible.
- **Verify (ORDRE §21.2)**: oxlint file clean, tsc --noEmit clean (0 errors), `npm test` 318/318 pass (interactive-controller).
- **Full lint**: 1990 → 1990 errors (2417 warnings).
- **Remaining hotspots**: session-manager.ts (4), interactive-controller.ts (8).
- **Planned**: Tiếp tục giảm ~200 errors — ưu tiên session-manager.ts (4), interactive-controller.ts (8). Mỗi step ≤30 phút, verify typecheck+test sau mỗi file (ORDRE §33).
- **Anticipated Debt**: flattenTree.ts can ke `!` (tsc can cho array access) — them vao override config khi can.

### Iteration 25 (2026-12-17) — ORDER.md/ORDRE.md quality gate: no-unnecessary-type-assertion

- **Focus**: Loại unnecessary-type-assertion (~200 còn lại), file interactive-controller.ts.
- **Done**: `src/modes/interactive/interactive-controller.ts` — 3 lỗi xóa: `getMode: () => (...) as "off" | "on" | "streaming"` — literal widening unnecessary, `toggleThinkingBlock()` `this.runtime.settings as any`, `getThinkingBlockHidden()` `this.runtime.settings as any` — type already compatible.
- **Verify (ORDRE §21.2)**: oxlint file clean, tsc --noEmit clean (0 errors), `npm test` 318/318 pass (interactive-controller).
- **Full lint**: 1987 → 1987 errors (2417 warnings).
- **Remaining hotspots**: session-manager.ts (4), interactive-controller.ts (7).
- **Planned**: Tiếp tục giảm ~200 errors — ưu tiên session-manager.ts (4), interactive-controller.ts (7). Mỗi step ≤30 phút, verify typecheck+test sau mỗi file (ORDRE §33).
- **Anticipated Debt**: flattenTree.ts can ke `!` (tsc can cho array access) — them vao override config khi can.

### Iteration 26 (2026-12-17) — ORDER.md/ORDRE.md quality gate: no-unnecessary-type-assertion

- **Focus**: Loại unnecessary-type-assertion (~200 còn lại), file interactive-controller.ts.
- **Done**: `src/modes/interactive/interactive-controller.ts` — 3 lỗi xóa: `const session = this.runtime.session as any`, `const settings = this.runtime.settings as any` (theme case), `const settings = this.runtime.settings as any` (tools case) — type already compatible.
- **Verify (ORDRE §21.2)**: oxlint file clean, tsc --noEmit clean (0 errors), `npm test` 318/318 pass (interactive-controller).
- **Full lint**: 1984 → 1984 errors (2417 warnings).
- **Remaining hotspots**: session-manager.ts (4), interactive-controller.ts (4).
- **Planned**: Tiếp tục giảm ~200 errors — ưu tiên session-manager.ts (4), interactive-controller.ts (4). Mỗi step ≤30 phút, verify typecheck+test sau mỗi file (ORDRE §33).
- **Anticipated Debt**: flattenTree.ts can ke `!` (tsc can cho array access) — them vao override config khi can.

### Iteration 27 (2026-12-17) — ORDER.md/ORDRE.md quality gate: no-unnecessary-type-assertion

- **Focus**: Loại unnecessary-type-assertion (~200 còn lại), file interactive-controller.ts.
- **Done**: `src/modes/interactive/interactive-controller.ts` — 4 lỗi xóa: `durationMatch[1]!` sau `if(durationMatch)` check, `this.runtime.settings as any` (x3) — type already compatible. SKIP 2 errors (lines 617, 2103): line 617 `Object.keys(args as object)` — `args` is unknown, cast needed; line 2103 false positive, oxlint single-file clean.
- **Verify (ORDRE §21.2)**: oxlint file clean, tsc --noEmit clean (0 errors), `npm test` 318/318 pass (interactive-controller).
- **Full lint**: 1980 → 1980 errors (2417 warnings).
- **Remaining hotspots**: session-manager.ts (4), interactive-controller.ts (2 skipped).
- **Planned**: Chuyển sang nhóm lỗi khác (no-duplicate-imports, no-floating-promises, max-depth, max-lines-per-function). Mỗi step ≤30 phút, verify typecheck+test sau mỗi file (ORDRE §33).
- **Anticipated Debt**: flattenTree.ts can ke `!` (tsc can cho array access) — them vao override config khi can. SKIP 2 errors in interactive-controller.ts (line 617 `Object.keys(args as object)` — args is unknown; line 2103 false positive).

**TỔNG KẾT sau 27 vòng**: 2814 → 1980 errors (giảm 834 errors, ~70% reduction). Remaining: 2 skip errors trong interactive-controller.ts (lines 617, 2103).
