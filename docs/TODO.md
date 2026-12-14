# TODO: Ink UI và Web UI cùng dùng MỘT backend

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

## 3. KẾT QUẢ SỤC SẠO TOÀN BỘ CODE (61,816 dòng / ~240 file)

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
| `src/modes/interactive/interactive-controller.ts` | 2262 | **Trái tim backend.** Phải làm sạch coupling với `tui/ink/` (xem 3.4). |

→ **~80% khối lượng code thuộc backend và không cần đụng tới.**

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
- `core/Latex.ts` (685 dòng), `core/Fuzzy.ts`, `core/KillRing.ts`, `core/UndoStack.ts`, `core/WordNavigation.ts`, `core/TextPredicates.ts`, `core/TerminalColors.ts`, `core/sgr-mouse.ts`, `core/select-window.ts`, `core/ModelSearch.ts`, `core/Keybindings.ts`
- `theme/theme-tokens.ts` (tên token + màu) — Web render bằng `colorToHex()` từ `core/Colors.ts`, **không** dùng `Theme.fgAnsi`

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
- **3 inline annotation** `import('../../tui/ink/core/Terminal.js').Terminal` tại **line 163, 1059, 1065** → phải sửa cả 3, không phải 1 dòng import.
- **Dead import khác**: `readCrashLog` (line 15), `serializeSessionBranch` (line 16), `createShareTrailingEntries` (line 17) — **không dùng**, xóa.
- **Side-effect Node trong controller** (không phải business logic): `changelog` (1706-1710 đọc `node:fs/url/path`), `/export` (2041 `node:fs`), `/bug` (2103-2116 ghi file + `process.cwd()`), `handleCtrlZ` (1134-1153 signal), `shutdown` (1969 `process.exit`), `copyText` (1945, 2127 `writeClipboardText`), `openExternalEditor` (1195 + `process.env` 1197), `applyTheme` (2182-2185 `theme.js` + `RenderBus`) → đưa qua adapter.

**B. `src/runtime/agent-session-interfaces.ts:9`** — runtime type import từ UI:
```ts
import type { MarkdownTransformer } from "../tui/ink/components/markdown-transform.js";
```
→ Lỗi kiến trúc (runtime phụ thuộc UI). Sửa để import từ chỗ trung tính.

**C. Seam ĐÃ TỒN TẠI — tái dùng, KHÔNG tạo song song:**

| Seam | Đã có ở đâu |
|---|---|
| `AuthStorageBackend` + `AuthStorage.fromStorage()/inMemory()` | `session/auth-storage.ts:37` |
| `SettingsStorage` + `SettingsManager.fromStorage()/inMemory()` | `runtime/settings-manager.ts:156` |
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
├── agent/  session/  tools/  llm/  memory/  events/   ← BACKEND (giữ nguyên)
├── runtime/                             ← services backend
└── main.ts                              ← CLI: chọn Ink hay Web
```

---

## 5. ROADMAP

### Bước 0 — Dọn rác trong controller (0.5-1 giờ)
- [ ] Xóa 5 dead import: `extractMessageText`, `extractThinkingText` (line 9), `readCrashLog` (15), `serializeSessionBranch` (16), `createShareTrailingEntries` (17)
- [ ] Xóa case `changelog` bị trùng trong `runCommand()` (case sau unreachable)
- [ ] `npm test` — phải pass

### Bước 1 — Tách CONTRACT ra chỗ trung tính (2-3 giờ)
- [ ] Tạo `modes/interactive/types.ts` (các type dùng chung)
- [ ] Tạo `modes/interactive/controller-bridge.ts` (chuyển nguyên `InteractiveControllerLike`)
- [ ] Tạo `modes/interactive/renderers/markdown-transform.ts`, `mermaid.ts`
- [ ] Sửa `src/runtime/agent-session-interfaces.ts` import từ chỗ mới
- [ ] Sửa `interactive-controller.ts`: import từ `./types.js`, `./controller-bridge.js`, `./renderers/`
- [ ] Sửa **3 inline annotation** Terminal (line 163, 1059, 1065)
- [ ] `tui/ink/controller-bridge.ts` → re-export (không phá Ink)
- [ ] `npm test` — toàn bộ pass

### Bước 2 — Tách backend khỏi "UI gọi Node trực tiếp" (2-3 giờ)
- [ ] `App.tsx`: bỏ import `footer-data-provider` → footer do backend cung cấp qua contract
- [ ] `SessionSelector.tsx`: bỏ `spawnSync("trash")` + lọc `process.cwd()` → thành lệnh backend
- [ ] Controller: nhận `env`, `fs`, `platform` qua options (mặc định = impl Node, tương thích ngược)
- [ ] `theme.ts`: tách resolve màu (`colorToHex`) khỏi sinh ANSI

### Bước 3 — Hoàn thiện kênh vận chuyển (2-3 giờ)
- [ ] Mở rộng `modes/http/http-server.ts`: phủ đủ bề mặt contract cho Web
  - gọi: `sendMessage`, `runCommand`, `queueFollowUp`, `restoreQueue`, `updateSetting`, `handleCtrlC/D/Z`, `cycleModel`, `toggleToolExpansion`…
  - đọc: `getMessages`, `getStatus`, `getToasts`, `getTranscript`, `getQueue`, `getHistory`
  - stream: `onMessage`, `onStatusChange`, `onToast`, `onIndicator`, `onOverlayRequest/Close`, `onQueueChange`
- [ ] **Thêm auth cho kênh** (xem mục 6)
- [ ] Viết `web/http-controller-bridge.ts` — impl `InteractiveControllerLike` qua HTTP/WS

### Bước 4 — Nhánh `--web` trong `main.ts` (1-2 giờ)
- [ ] Quyết định: cờ `--web` riêng hay `--mode web` (`--mode` hiện nhận `tty|http|rpc`)
- [ ] `startWebMode()`: tạo backend → mở kênh → serve bundle → mở Chrome `--app`
- [ ] Không cờ → Ink TUI như hiện tại

### Bước 5 — Viết Web UI (4-8 giờ)
- [ ] Bundler: thêm `vite` hoặc dùng `tsup` đã có
- [ ] `web/main.tsx` + `web/App.tsx` (song song Ink App)
- [ ] Components: Transcript, MessageInput, Header, StatusBar, LoginForm, ModelSelector, SessionSelector, SettingsSelector, ThemeSelector, ThinkingSelector, TrustSelector, Modal, Toast
- [ ] Tái dùng phần pure ở 3.3 (tool-renderers, diff, markdown, Latex…)
- [ ] Tách `src/tui/ink/test-setup.ts` nếu Web test dùng chung
- [ ] Quyết định coverage cho `src/web/**` trong `vitest.config.ts`

### Bước 6 — Build & Chrome `--app` (1 giờ)
- [ ] Script build/run web trong `package.json`
- [ ] `google-chrome --app=http://127.0.0.1:<port>` (hoặc `file://` nếu bundle tĩnh)

---

## 6. BẢO MẬT (bắt buộc trước khi chạy được)

Codebase **đã tự cảnh báo** ở `modes/http/http-server.ts:58-68`:

> `/prompt` cho phép chạy bash trên máy, **không có auth**. Bind ra ngoài loopback = **RCE cho toàn mạng**.

Do đó kênh Web↔backend phải có:
- [ ] Bind **chỉ** `127.0.0.1` (không `0.0.0.0`)
- [ ] Token ngẫu nhiên sinh mỗi lần khởi động, nhúng vào URL khi mở Chrome `--app`
- [ ] Kiểm tra token trên mọi request/WS handshake
- [ ] Không log token; đóng kênh khi tiến trình thoát
- [ ] Nếu sau này muốn truy cập từ xa: bắt buộc auth thật + HTTPS, không nới loopback

---

## 7. LƯU Ý QUAN TRỌNG PHÁT HIỆN KHI SỤC SẠO

1. **`interactive-mode.ts` là FILE DƯ THỪA** — `runInteractiveMode()` 0 caller; `dist/main.js` chứa 0 lần `"InteractiveMode"` nhưng 2 lần `"InteractiveController"`. Comment trong controller (line 1037-1038) xác nhận chức năng đã dồn về controller. **Không xóa tự ý**, chỉ ghi chú. **Cấm tạo barrel `modes/interactive/index.ts`** export file này — sẽ kéo `tui/ink/core/` vào Web bundle.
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
8. `src/web/main.tsx`
9. `src/web/App.tsx`
10. `src/web/http-controller-bridge.ts`
11. `src/web/components/*` (Transcript, MessageInput, Header, StatusBar, LoginForm, ModelSelector, SessionSelector, SettingsSelector, ThemeSelector, ThinkingSelector, TrustSelector, Modal, Toast)
12. Config bundler cho web (`vite.config.ts` hoặc cấu hình `tsup`)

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

## 11. KIỂM TRA SAU MỖI BƯỚC

- [ ] `npm test` — pass toàn bộ (6 test controller + app-integration + suite)
- [ ] `npm run build` — không lỗi TypeScript
- [ ] `picro` (mặc định) — Ink TUI chạy như cũ
- [ ] `picro --web` — Chrome `--app` mở, UI chạy, mọi thao tác thực chạy ở backend
- [ ] Không có UI nào tự đọc `fs`/spawn process cho thao tác backend