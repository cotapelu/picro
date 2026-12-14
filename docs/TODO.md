# TODO: Chia sẻ logic giữa Ink TUI và Web Chrome `--app`

## Mục tiêu
- CLI mặc định (`picro` không cờ): chạy **TUI Ink** như hiện tại.
- CLI với cờ `--web` (`picro --web`): chạy **Web mode**, render React DOM, mở Chrome `--app`.
- **Toàn bộ business logic dùng chung 100%**: `interactive-controller.ts`, auth, session, LLM, slash commands, settings.
- Chỉ phần **UI components** và **terminal framework** mới tách riêng (Ink vs React DOM).

---

## PHÂN TÍCH HIỆN TẠI (đã đọc full code)

### Entry point: `src/main.ts` (438 dòng)
- Parse CLI args → tạo `createAgentSessionServices()` → `createAgentSessionFromServices()` → `new AgentSessionRuntime` → `new InteractiveController({ runtime })` → nhánh:
  - `parsed.mode === "http" || parsed.mode === "rpc"` → `startHttpServer()`
  - ngược lại → `startInteractiveApp()` (Ink TUI, line 425)
- **Chưa có cờ `--web`.** Lưu ý: `--mode` hiện nhận `"tty" | "http" | "rpc"` (`src/runtime/cli-args.ts`), nên `--web` có thể là cờ riêng HOẶC thêm giá trị `--mode web`. **Cần quyết định thiết kế trước khi code.**

### Trung tâm business logic: `src/modes/interactive/interactive-controller.ts` (2262 dòng)
Làm: `sendMessage()`, `runCommand()` (**33 case label, 32 lệnh unique** — `changelog` bị trùng), `queueFollowUp()`, `restoreQueue()`, `getTranscript()`, lắng nghe session events, quản lý status/toasts/modal/overlay, auth check, `shutdown()`, `dispose()`.

### `src/modes/interactive/interactive-mode.ts` (345 dòng) — **FILE DƯ THỪA**

> **Lưu ý: "app chạy được" KHÔNG mâu thuẫn với điểm này — ngược lại, app chạy được chính là BẰNG CHỨNG cho thấy nó không dùng `InteractiveMode`.** App đi theo đường khác (xem trace bên dưới).

**Bằng chứng (verify trực tiếp trên `dist/` build thật):**
- `grep -c "InteractiveMode" dist/main.js` → **0**
- `grep -c "startInteractiveApp" dist/main.js` → **3**
- `grep -c "InteractiveController" dist/main.js` → **2**
- `runInteractiveMode` (line 344) **không được gọi ở bất kỳ đâu trong `dist/`**
- **MỌI method của class đều 0 caller ngoài file** — đã đếm từng method: `getUserInput`, `handleSubmit`, `handleTerminalInput`, `drainStatus`, `refreshCatalogs`, `checkShutdownRequested`, `handleCtrlC/D/Z` → tất cả **0**
- Chuỗi `"interactive-mode"` chỉ xuất hiện ở **2 dòng comment** trong dist: `agent-session.js:1352` và `interactive-controller.js:905` — không phải import
- Không test nào tham chiếu `InteractiveMode`; `StatusEntry`, `InteractiveModeOptions` không ai dùng

**Trace thực tế khi chạy `picro`:**
```
node dist/cli.js
  → import("./main.js")
    → dist/main.js
      → new InteractiveController({ runtime })              (main.ts:386)
      → startInteractiveApp({ runtime, controller, ... })   (main.ts:425)
        → ink render(<App runtime controller initialMessages />)
```
→ Chuỗi này **không có `InteractiveMode`**.

#### InteractiveController đã THAY THẾ những gì của InteractiveMode?

**Có — đã thay gần hết.** Mapping method-by-method:

| `InteractiveMode` | Đã được thay bởi | Trùng? |
|---|---|---|
| `start()` (tạo runtime + controller) | `main.ts:376-386` | ✅ |
| `init()` (terminal.start + subscribe) | `interactive-app.tsx` (Ink render) | ✅ |
| `run()` (vòng REPL) | `startInteractiveApp` + Ink UI | ✅ |
| `getUserInput()` / `handleSubmit()` | `startFallbackRepl` (readline) trong `interactive-app.tsx` | ✅ |
| `handleCtrlC/handleCtrlD/handleCtrlZ` | Controller line 1114-1155 | ✅ |
| *(không có `handleEscape`)* | Controller line 1163 | controller có **thêm** |
| `clearEditor()` / `getEditorText()` | Controller line 994 / 999 | ✅ |
| `programStatus` (OSC 7501) | Controller line 1053 | ✅ |
| `subscribeToSession()` / `handleEvent()` | Controller line 296 (giàu hơn nhiều: compaction, retry, truncation, tool partial…) | ✅ |
| `showStatus/showError/showWarning` | Controller `addToast()` | ✅ |
| `stop()` / `shutdown()` | `interactive-app.tsx` unmount + `main.ts` signal | ✅ |
| `registerSignalHandlers()` | `main.ts:412-418` | ✅ |

#### Còn lại phần nào KHÔNG trùng (độc nhất của file này)?

| Thành phần | Trạng thái thực tế |
|---|---|
| `drainStatus()` + `pendingStatus[]` hàng đợi trạng thái | **Độc nhất nhưng 0 caller.** Ink đọc `controller.getToasts()` thay thế. |
| `refreshCatalogs(signal)` | **Độc nhất, 0 caller, và là NO-OP ngay cả khi gọi**: đọc `runtime.services?.modelRuntime` nhưng `AgentSessionServices` **không có field `modelRuntime`** (chỉ có: cwd, agentDir, sessionDir, authStorage, settingsManager, modelRegistry, resourceLoader, diagnostics, extensionRunner). `modelRuntime` chỉ tồn tại trong **mock của test** `bug-report.test.ts` / `session-share.test.ts`. → luôn return sớm. |
| `handleTerminalInput()` (OSC 10/11 color reply) | **Độc nhất, 0 caller.** |
| `checkShutdownRequested()` | **Độc nhất, 0 caller.** |
| `InteractiveModeOptions` / `StatusEntry` types | **Không ai dùng.** |

→ Tức là: **~85% nội dung trùng** (controller/main.ts/interactive-app.tsx đã làm tốt hơn), **~15% độc nhất nhưng chết** (hoặc 0 caller, hoặc no-op).

**Hệ quả khác:**
- `tsc` vẫn compile + ship file này vào `dist/` (11.5KB) → dead weight.
- **`src/tui/ink/core/ModelCatalogRefresh.ts` cũng là collateral dead code**: chỉ `interactive-mode.ts` import nó, không ai khác.
- File couple nặng với `tui/ink/core/`: `ProcessTerminal`, `ProgramStatusReporter`, `ModelCatalogRefresh`, `RenderBus` + `process.exit`, `process.kill`, `process.platform`.
- Vì không ai import nó, nó **không chặn Web port** — nhưng là **bẫy coupling**: nếu sau này ai tạo `modes/interactive/index.ts` barrel, sẽ vô tình kéo `tui/ink/core/` vào browser bundle.
- Comment trong chính controller (line 1037-1038) xác nhận: *"Các phương thức này từng nằm trong interactive-mode.ts, nhưng startInteractiveApp không bao giờ khởi tạo InteractiveMode"*.

#### Hành động đề xuất (chờ owner quyết định — KHÔNG tự xóa)
Theo quy tắc dự án **không xóa code**, có 3 lựa chọn:
1. **Xóa hẳn** `interactive-mode.ts` (và `core/ModelCatalogRefresh.ts` nếu đồng ý) — vì `InteractiveController` đã thay toàn bộ, phần độc nhất đều chết.
2. **Giữ** như API dự phòng — chấp nhận 11.5KB dead weight + rủi ro coupling.
3. **Cứu phần `refreshCatalogs`** — nhưng phải thêm `modelRuntime` vào `AgentSessionServices` trước (hiện đang no-op).

Trong mọi trường hợp: **CẤM tạo barrel `modes/interactive/index.ts` export file này.**

---

## COUPLING CHÍNH XÁC (đã verify bằng grep, kèm số dòng)

### A. Import coupling trong `interactive-controller.ts` (line 4-19)

| Dòng | Import | Loại | Xử lý |
|------|--------|------|-------|
| 5 | `IndicatorState, OverlayRequest` từ `controller-bridge.js` | Type thuần | **Tách** ra shared |
| 6 | `TranscriptItem` từ `components/Transcript.js` | Type thuần | **Tách** ra shared |
| 7 | `SettingRow` từ `components/SettingsSelector.js` | Type thuần | **Tách** ra shared |
| 8 | `MarkdownTransformer` từ `components/markdown-transform.js` | Type thuần | **Tách** ra shared |
| 9 | `extractMessageText, extractThinkingText` từ `components/Transcript.js` | Pure fn **NHƯNG KHÔNG DÙNG** | **XÓA** — dead import |
| 10 | `createMermaidMarkdownTransformer` từ `components/mermaid.js` | Pure fn | **Tách** ra shared |
| 11 | `getTheme` từ `theme/theme.js` | **ANSI-dependent** | Cần **theme adapter**, không chỉ di chuyển |
| 12 | `ProgramStatusReporter, BlockedStatus` từ `core/ProgramStatusReporter.js` | **Node-only** | Cần **adapter/no-op** cho Web |
| 13 | `buildBugReportBundle, writeBugReportArchive` từ `session/bug-report.js` | Keo: `bug-report.ts` dùng `fs`, `path`, `crypto` | **Tách backend** (`/bug` ghi ra disk) |
| 14 | `shareSession` từ `session/session-share.js` | Kéo: `session-share.ts` dùng `fs`, `os`, `child_process`, `spawnSync`, và **`require("fs")` kiểu CJS ở line 83 & 139** | **Tách backend** + lỗi ESM sẵn có |
| 15 | `readCrashLog, clearCrashLog` từ `session/crash-log.js` | `readCrashLog` **KHÔNG DÙNG** (dead); `clearCrashLog` dùng ở line 2116. `crash-log.ts` dùng `fs`, `os`, `homedir()` | **XÓA** `readCrashLog`; **tách backend** cho `clearCrashLog` |
| 16 | `serializeSessionBranch` từ `session/session-export.js` | **KHÔNG DÙNG** (dead import) | **XÓA** |
| 17 | `createShareTrailingEntries` từ `session/bug-report.js` | **KHÔNG DÙNG** (dead import) | **XÓA** |
| 18 | `formatContextPercent, formatTokensUsage, formatContextUsageLine` từ `utils/context-usage.js` | **Thuần, không import gì** | Giữ nguyên, dùng chung được ngay |
| 19 | `resolve` từ `'path'` | **Node-only** (`node:path`) | **Tách** qua `pathAdapter`; dùng ở line 2106 |

> **Lưu ý quan trọng:** file **KHÔNG** có top-level `import type { Terminal }`. Thay vào đó là **3 inline annotation** `import('../../tui/ink/core/Terminal.js').Terminal` tại **line 163, 1059, 1065**. Sửa phải sửa cả 3 chỗ, không phải xóa 1 dòng import.
>
> `import type { AgentSessionRuntimeInterface }` (line 4) là **type-only** nên bị erase lúc compile — an toàn cho browser bundle.

### B. Node-only side-effects trong controller (đã verify đủ)

| Vị trí (line) | Code | Vấn đề cho Web |
|--------------|------|----------------|
| 1197 | `process.env.PICRO_EDITOR \|\| VISUAL \|\| EDITOR` trong `openExternalEditor()` | Env var |
| 1134-1153 | `process.platform`, `process.kill(0,'SIGTSTP')`, `process.on/once/removeListener('SIGINT'/'SIGCONT')` trong `handleCtrlZ()` | Process signal |
| 1706-1710 | `await import('node:fs'/'node:url'/'node:path')` trong `case 'changelog'` | Đọc file disk |
| 1969 | `process.exit(0)` trong `shutdown()` | Process exit |
| 2041 | `await import('node:fs')` trong `/export` | **Ghi file disk** |
| 2103-2116 | `buildBugReportBundle` + `writeBugReportArchive(bundle, archivePath)` trong `/bug` | Ghi file disk |
| 2106 | `resolve(process.cwd(), 'pi-bug-report-...jsonl')` | Node path + cwd |
| 2116 | `clearCrashLog()` | `crash-log.ts` dùng `fs`/`os` |
| 2123 | `shareSession(...)` → `session-share.ts` | `fs`/`child_process`/`require()` CJS |
| 1059-1072 | `setTerminal()`, `ProgramStatusReporter`, OSC 7501 | Terminal-only |
| 1078-1081 | `getTheme().fg(...)` dựng **chuỗi ANSI** cho `createMermaidMarkdownTransformer` | **Cần CSS theme cho Web, không phải bỏ qua** |
| 2180-2185 | `applyTheme()`: dynamic import `theme/theme.js` + `RenderBus.publish()` | Ink theme bus |
| 1945, 2127 | `writeClipboardText` từ `utils/clipboard.js` (file đó dùng `execSync`, `process.platform`) | Native clipboard |

### C. Lỗi kiến trúc: `src/runtime/agent-session-interfaces.ts` (167 dòng)
```ts
import type { MarkdownTransformer } from "../tui/ink/components/markdown-transform.js";
```
Runtime type import từ UI component → **phải tách `MarkdownTransformer` ra khỏi `tui/ink/`**.

---

## SẴN CÓ TRONG MÔI TRƯỜNG (đã verify `package.json` / config)

| Thành phần | Trạng thái |
|-----------|-----------|
| `vite` | **CHƯA CÓ** — chỉ có `vitest`, `tsup`. Có thể dùng `tsup` thay Vite. |
| `react-dom` ^19.2.6 | ✅ ĐÃ CÓ (devDeps) |
| `@types/react-dom` ^19.0.0 | ✅ ĐÃ CÓ |
| `jsdom` ^29.1.1 | ✅ ĐÃ CÓ |
| `@testing-library/react` ^16.3.2 | ✅ ĐÃ CÓ |
| `@testing-library/jest-dom` ^6.4.2 | ✅ ĐÃ CÓ |
| `tsconfig.json` → `lib: ["ES2022","dom"]`, `jsx: "react-jsx"` | ✅ ĐÃ HỢP LỆ cho Web |
| `vitest.config.ts` → `environment: 'jsdom'`, `setupFiles: ['./src/tui/ink/test-setup.ts']` | ⚠️ Setup file nằm trong `tui/` — Web test cần setup riêng hoặc tách setup ra chỗ trung tính |
| `vitest.config.ts` → coverage `exclude: ['src/tui/**','src/cli/**']`` | ⚠️ `src/web/**` sẽ bị tính vào coverage (phải quyết định exclude hay giữ) |
| Build hiện tại | `tsc && node scripts/copy-assets.mjs && chmod +x dist/cli.js` — Web cần script build riêng |

---

## CẤU TRÚC MỤC TIÊU

```
src/
├── modes/
│   ├── interactive/                 ← LOGIC DÙNG CHUNG (100% pure TS)
│   │   ├── interactive-controller.ts   ← Sửa import + nhận adapter qua options
│   │   ├── interactive-mode.ts         ← KHÔNG dùng khi chạy app (xem phần chứng minh). Ghi chú + chờ owner quyết định, không refactor, không xóa
│   │   ├── types.ts                    ← IndicatorState, OverlayRequest, TranscriptItem, SettingRow,
│   │   │                                  MarkdownTransformer, MarkdownTransformContext, ChatMessage,
│   │   │                                  ToastItem, ControllerStatus, ModalState,
│   │   │                                  AuthStatus, AuthCredential
│   │   ├── controller-bridge.ts        ← InteractiveControllerLike (contract)
│   │   ├── auth/
│   │   │   ├── backend.ts              ← AuthStorageBackend interface
│   │   │   └── storage.ts              ← AuthStorage business logic
│   │   ├── renderers/
│   │   │   ├── markdown-transform.ts   ← MarkdownTransformer, createMarkdownTransform
│   │   │   └── mermaid.ts              ← createMermaidMarkdownTransformer
│   │   └── utils/
│   │       ├── format.ts               ← formatContextPercent, formatTokensUsage, truncateMiddle
│   │       ├── env.ts                  ← EnvReader interface
│   │       ├── fs.ts                   ← FileSystem interface (read/write/exists) cho /export, /bug, /changelog
│   │       └── platform.ts             ← PlatformAdapter (shutdown, editor, clipboard, terminal status, theme)
│   ├── http/
│   └── ...
├── tui/
│   └── ink/                            ← CHỈ LÀ VIEW CHO TUI MODE
│       ├── App.tsx
│       ├── components/                 ← Ink components (LoginDialog, OAuthSelector, ...)
│       ├── core/                       ← Terminal framework (Node-only)
│       ├── theme/                      ← Theme ANSI implementation
│       └── controller-bridge.ts        ← re-export từ modes/interactive/controller-bridge.ts
├── web/                                ← MỚI: CHỈ LÀ VIEW CHO WEB MODE
│   ├── App.tsx                         ← React DOM root
│   ├── components/                     ← React DOM components (LoginForm, OAuthList, ...)
│   ├── auth/
│   │   └── browser-auth-backend.ts     ← BrowserAuthStorageBackend
│   └── main.tsx                        ← entry point, bootstrap runtime + controller
├── runtime/                            ← services layer
├── session/                            ← auth-storage, model-registry, agent-session
└── main.ts                             ← CLI entry (thêm nhánh --web)
```

---

## TỶ LỆ DÙNG CHUNG THỰC TẾ

| Thành phần | Chia sẻ | Ghi chú |
|------------|---------|---------|
| InteractiveController (logic cốt lõi) | **~90%** | Mấy nhánh I/O (`/export`, `/bug`, `/share`, `changelog`, `handleCtrlZ`, `shutdown`) cần adapter |
| Types (IndicatorState, OverlayRequest, TranscriptItem, SettingRow, MarkdownTransformer, ControllerStatus, ModalState, ToastItem) | 100% | `modes/interactive/types.ts` |
| controller-bridge (`InteractiveControllerLike`) | 100% | Pure type |
| MarkdownTransformer, createMarkdownTransform | 100% | Pure fn |
| createMermaidMarkdownTransformer | 100% | Pure fn (nhưng **theme colors** phải abstract) |
| AuthStorage business logic | 100% | `modes/interactive/auth/storage.ts` |
| ModelRegistry.hasConfiguredAuth / getApiKeyAndHeaders | 100% | Sau khi abstract `process.env` |
| SettingsManager business logic | 100% | Sau khi abstract `FileSettingsStorage` |
| Session, LLM, agent runtime | 100% | Pure TS |
| `utils/context-usage.ts` | 100% | Đã thuần sẵn |
| UI components | 0% | Ink vs React DOM |
| Terminal framework (`core/`) | 0% | Chỉ chạy Node |
| Theme ANSI implementation | 0% | Web dùng CSS |
| Storage backend (file vs browser) | 0% | AuthStorage logic dùng chung |

**Tổng: 85-90% business logic dùng chung** (thấp hơn ước tính cũ vì phát hiện `/export`, `/bug`, `/share`, `clearCrashLog` kéo Node-only backend).

---

## ROADMAP CHI TIẾT

### Bước 0: Dọn dead import + ghi chú dead code (0.5 giờ)
- [ ] Xóa 4 dead import trong `interactive-controller.ts`: `extractMessageText`, `extractThinkingText` (line 9), `readCrashLog` (line 15), `serializeSessionBranch` (line 16), `createShareTrailingEntries` (line 17)
- [ ] Xóa case `changelog` trùng trong `runCommand()` (case sau là unreachable)
- [ ] Ghi chú `interactive-mode.ts` là dead code trong tài liệu, **KHÔNG xóa file**
- [ ] Chạy `npm test` — phải pass

### Bước 1: Tách types + pure helpers vào `modes/interactive/` (2-3 giờ)
- [ ] Tạo `modes/interactive/types.ts` — di chuyển IndicatorState, OverlayRequest, TranscriptItem, SettingRow, MarkdownTransformer, MarkdownTransformContext, ChatMessage, ToastItem, ControllerStatus, ModalState, AuthStatus, AuthCredential
- [ ] Tạo `modes/interactive/controller-bridge.ts` — di chuyển InteractiveControllerLike
- [ ] Tạo `modes/interactive/renderers/markdown-transform.ts`
- [ ] Tạo `modes/interactive/renderers/mermaid.ts`
- [ ] Sửa `src/runtime/agent-session-interfaces.ts`: import MarkdownTransformer từ `modes/interactive/renderers/markdown-transform.js`
- [ ] Sửa `interactive-controller.ts`: import từ `./types.js`, `./controller-bridge.js`, `./renderers/...`
- [ ] Sửa **3 inline annotation** `import('../../tui/ink/core/Terminal.js').Terminal` (line 163, 1059, 1065) → dùng type từ `types.ts` hoặc `utils/platform.ts`
- [ ] Giữ `tui/ink/controller-bridge.ts` làm re-export để không phá Ink
- [ ] Chạy `npm test` — tất cả test Ink pass

### Bước 2: Tách + abstract backend (2-3 giờ)
- [ ] Tạo `modes/interactive/auth/backend.ts` — interface AuthStorageBackend
- [ ] Tạo `modes/interactive/auth/storage.ts` — AuthStorage business logic
- [ ] Sửa `session/auth-storage.ts`: giữ `FileAuthStorageBackend`, import backend interface từ shared
- [ ] Tạo `modes/interactive/utils/env.ts` — interface EnvReader
- [ ] Sửa `session/model-registry.ts`: abstract `process.env` qua EnvReader (3 chỗ: line 102, 159)
- [ ] Tạo `modes/interactive/utils/fs.ts` — interface FileSystem (read/write/exists/mkdir) cho `/export`, `/bug`, `/changelog`, `clearCrashLog`, `shareSession`

### Bước 3: Isolate Node-only side-effects (2-3 giờ)
- [ ] Tạo `modes/interactive/utils/platform.ts` — PlatformAdapter: `shutdown`, `openExternalEditor`, `copyToClipboard`, `readClipboardText`, `showChangelog`, `setProgramStatus`, `applyTheme`, `signals` (SIGINT/SIGCONT/SIGTSTP)
- [ ] Controller nhận `env`, `fs`, `platform` qua constructor options (tương thích ngược: mặc định = Node impl)
- [ ] Ink impl: `process.exit`, `editInExternalEditor`, `writeClipboardText`, đọc `CHANGELOG.md`, `RenderBus`
- [ ] Web impl: `window.close()`, no-op editor, Clipboard API, embed changelog vào bundle, CSS theme cho mermaid
- [ ] Xử lý riêng `session/session-share.ts` dùng `require("fs")` (line 83, 139) — sửa thành import ESM (lỗi sẵn có, ảnh hưởng cả Node ESM)

### Bước 4: Nhánh `--web` trong `main.ts` (1-2 giờ)
- [ ] **Quyết định thiết kế trước**: cờ `--web` riêng hay `--mode web`
- [ ] Parse `parsed.web`
- [ ] Tạo `startWebMode()`: bootstrap React DOM, kết nối với cùng `InteractiveController`
- [ ] Không cờ → Ink TUI như hiện tại
- [ ] `picro --web` → React DOM + Chrome `--app`

### Bước 5: Viết Web UI (4-8 giờ)
- [ ] Chọn bundler: thêm `vite` HOẶC dùng `tsup` đã có
- [ ] Tách `src/tui/ink/test-setup.ts` ra chỗ trung tính (Web test cũng dùng được)
- [ ] Viết `web/App.tsx` + components: Transcript, MessageInput, Header, StatusBar, LoginForm, OAuthList, ModelSelector, SessionSelector, SettingsSelector, ThemeSelector, ThinkingSelector, TrustSelector, Modal, Toast
- [ ] Kết nối với cùng `InteractiveController` qua `InteractiveControllerLike`
- [ ] Quyết định coverage `exclude` cho `src/web/**` trong `vitest.config.ts`

### Bước 6: Entry point & Chrome `--app` (1-2 giờ)
- [ ] Script build web riêng trong `package.json`
- [ ] `google-chrome --app=file:///path/to/dist/index.html`

---

## LOGIN/AUTH — VIẾT LẠI KHÔNG?

Toàn bộ logic login/auth **không nằm trong Ink UI**:

```
interactive-controller.ts (pure TS, dùng chung)
├── sendMessage(): kiểm tra hasConfiguredAuth() → requestOverlay({ kind: 'login' })
├── runCommand('login'/'logout'): requestOverlay('login')
└── getMarkdownTransformers(), getPromptTemplates(), ...

session/model-registry.ts (pure logic)
├── hasConfiguredAuth(model): authStorage + custom keys + env var
└── getApiKeyAndHeaders(model): authStorage + custom + env

session/auth-storage.ts (pure logic)
├── hasAuth(provider): stored + runtime + env + fallback
├── getApiKey(provider)
├── setApiKey(provider, key)
└── remove(provider)
```

**Kết luận:** Logic login/auth viết **một lần**, dùng chung. Chỉ **UI form login** khác nhau (Ink `LoginDialog` → Web `LoginForm`). Controller không viết lại.

---

## LƯU Ý QUAN TRỌNG KHÁC

1. **`session/session-share.ts` dùng `require("fs")` (line 83, 139)** trong package ESM (`"type": "module"`). Đây là **lỗi sẽ crash khi chạy `/share`** ở Node ESM, không chỉ là vấn đề Web. Sửa khi refactor.
2. **`getTheme()` tại line 1078-1081** dựng chuỗi ANSI cho mermaid transformer. Web cần theme trả CSS string hoặc bỏ tô màu mermaid — không được bỏ qua việc refactor này.
3. **`ModalState` + `getModal()` + `onModalChange()`** chỉ được **test** dùng; view Ink (`App.tsx`) dùng `onOverlayRequest`. Vẫn giữ trong `types.ts` để test pass.
4. **6 file test của controller** (`src/modes/interactive/*.test.ts`) phải pass sau mỗi bước sửa.
5. **`tui/ink/app-integration.test.tsx`** là test end-to-end App + Controller — đây là bằng chứng contract View↔Controller đang đúng. Sau refactor, test này là "hợp đồng" cho Web App cũng phải pass tương tự.

---

## FILES CẦN TẠO MỚI

1. `src/modes/interactive/types.ts`
2. `src/modes/interactive/controller-bridge.ts`
3. `src/modes/interactive/renderers/markdown-transform.ts`
4. `src/modes/interactive/renderers/mermaid.ts`
5. `src/modes/interactive/auth/backend.ts`
6. `src/modes/interactive/auth/storage.ts`
7. `src/modes/interactive/utils/env.ts`
8. `src/modes/interactive/utils/fs.ts`
9. `src/modes/interactive/utils/platform.ts`
10. `src/web/main.tsx`
11. `src/web/App.tsx`
12. `src/web/components/LoginForm.tsx`
13. `src/web/components/OAuthList.tsx`
14. `src/web/components/Transcript.tsx`
15. `src/web/components/MessageInput.tsx`
16. `src/web/components/Header.tsx`
17. `src/web/components/StatusBar.tsx`
18. `src/web/auth/browser-auth-backend.ts`
19. Config bundler cho web (`vite.config.ts` hoặc cấu hình `tsup`)

## FILES CẦN SỬA

1. `src/main.ts` — thêm nhánh `--web`
2. `src/modes/interactive/interactive-controller.ts` — sửa import, xóa dead import, nhận adapter, sửa 3 inline Terminal annotation
3. `src/runtime/agent-session-interfaces.ts` — sửa import MarkdownTransformer
4. `src/session/auth-storage.ts` — import AuthStorageBackend
5. `src/session/model-registry.ts` — abstract `process.env` (3 chỗ)
6. `src/session/session-share.ts` — sửa `require()` → ESM import (lỗi sẵn có)
7. `src/tui/ink/controller-bridge.ts` — re-export từ `modes/interactive/controller-bridge.ts`
8. `src/tui/ink/test-setup.ts` — cân nhắc tách ra chỗ trung tính nếu Web test dùng chung
9. `vitest.config.ts` — quyết định exclude `src/web/**`
10. `package.json` — thêm script build/run web

## KHÔNG ĐỤNG TỚI

- `src/modes/interactive/interactive-mode.ts` — file dư thừa, không refactor, không xóa tự ý; chờ owner quyết định. **Cấm tạo barrel `index.ts` export file này** (sẽ kéo `tui/ink/core/` vào Web bundle)

## KIỂM TRA SAU MỖI BƯỚC
- [ ] `npm test` — tất cả test pass (6 test controller + app-integration + toàn bộ suite)
- [ ] `npm run build` — không lỗi TypeScript
- [ ] `picro` (mặc định) — chạy Ink TUI bình thường
- [ ] `picro --web` — chạy Web, mở Chrome `--app`