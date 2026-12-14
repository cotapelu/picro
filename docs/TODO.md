# TODO: Chia sẻ logic giữa Ink TUI và Web Chrome `--app`

## Mục tiêu
- CLI mặc định (`picro` không cờ): chạy **TUI Ink** như hiện tại.
- CLI với cờ `--web` (`picro --web`): chạy **Web mode**, render React DOM, mở Chrome `--app`.
- **Toàn bộ business logic dùng chung 100%**: `interactive-controller.ts`, auth, session, LLM, slash commands, settings.
- Chỉ phần **UI components** và **terminal framework** mới tách riêng (Ink vs React DOM).

---

## PHÂN TÍCH HIỆN TẠI (đã đọc full code)

### Entry point: `src/main.ts`
- Parse CLI args → tạo runtime → tạo `InteractiveController` → nhánh:
  - `parsed.mode === "http"` → HTTP server
  - ngược lại → `startInteractiveApp()` (Ink TUI)
- **Chưa có cờ `--web`**

### Trung tâm business logic: `src/modes/interactive/interactive-controller.ts` (~2300 dòng)
Làm: `sendMessage()`, `runCommand()` (~30 lệnh slash), `queueFollowUp()`, `restoreQueue()`, `getTranscript()`, lắng nghe session events, quản lý status/toasts/modal/overlay, auth check, shutdown/dispose.

### Coupling controller → `tui/ink/` (PHẢI TÁCH RA)
```ts
import type { IndicatorState, OverlayRequest } from '../../tui/ink/controller-bridge.js';
import type { TranscriptItem } from '../../tui/ink/components/Transcript.js';
import type { SettingRow } from '../../tui/ink/components/SettingsSelector.js';
import type { MarkdownTransformer } from '../../tui/ink/components/markdown-transform.js';
import { extractMessageText, extractThinkingText } from '../../tui/ink/components/Transcript.js';
import { createMermaidMarkdownTransformer } from '../../tui/ink/components/mermaid.js';
import { getTheme } from '../../tui/ink/theme/theme.js'; // ← sinh ANSI escape
import { ProgramStatusReporter, type BlockedStatus } from '../../tui/ink/core/ProgramStatusReporter.js';
import type { Terminal } from '../../tui/ink/core/Terminal.js';
```

### Node-only side-effects trong controller (không phải business logic)
| Vị trí | Code | Vấn đề cho Web |
|--------|------|----------------|
| `case 'changelog'` | `node:fs/url/path` | Đọc file disk |
| `handleCtrlZ()` | `process.platform/kill/on` | Process signal |
| `shutdown()` | `process.exit(0)` | Process exit |
| `setTerminal()` / `programStatus` | OSC 7501 qua Terminal | Terminal-only |
| `copyText()` | `writeClipboardText` | Native clipboard |
| `openExternalEditor()` | `editInExternalEditor` | `spawn`, `fs` |
| `applyTheme()` | `tui/ink/theme/theme.js` + `RenderBus` | Ink theme |

### Lỗi kiến trúc: `src/runtime/agent-session-interfaces.ts`
```ts
import type { MarkdownTransformer } from "../tui/ink/components/markdown-transform.js";
```
Runtime type import từ UI component → phải tách `MarkdownTransformer` ra khỏi `tui/ink/`.

---

## CẤU TRÚC MỤC TIÊU

```
src/
├── modes/
│   ├── interactive/                 ← LOGIC DÙNG CHUNG (100% pure TS)
│   │   ├── interactive-controller.ts   ← GỬI NGUYÊN, chỉ sửa import
│   │   ├── interactive-mode.ts
│   │   ├── types.ts                    ← ChatMessage, TranscriptItem, ControllerStatus, OverlayRequest, ModalState, SettingRow, ToastItem, AuthStatus, AuthCredential
│   │   ├── controller-bridge.ts        ← InteractiveControllerLike (contract)
│   │   ├── auth/
│   │   │   ├── backend.ts              ← AuthStorageBackend interface
│   │   │   └── storage.ts              ← AuthStorage business logic
│   │   ├── renderers/
│   │   │   ├── markdown-transform.ts   ← MarkdownTransformer, createMarkdownTransform
│   │   │   └── mermaid.ts              ← createMermaidMarkdownTransformer
│   │   └── utils/
│   │       ├── format.ts               ← formatContextPercent, formatTokensUsage, truncateMiddle
│   │       └── env.ts                  ← EnvReader interface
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
├── runtime/                            ← services layer (giữ nguyên)
├── session/                            ← auth-storage, model-registry, agent-session (giữ nguyên)
└── main.ts                             ← CLI entry (thêm nhánh --web)
```

---

## TỶ LỆ DÙNG CHUNG THỰC TẾ

| Thành phần | Chia sẻ | Ghi chú |
|------------|---------|---------|
| InteractiveController | 100% | Pure TS |
| Types (ControllerStatus, OverlayRequest, TranscriptItem, ...) | 100% | `modes/interactive/types.ts` |
| controller-bridge (InteractiveControllerLike) | 100% | Pure type |
| MarkdownTransformer, createMarkdownTransform | 100% | Pure function |
| createMermaidMarkdownTransformer | 100% | Pure function |
| AuthStorage business logic | 100% | `modes/interactive/auth/storage.ts` |
| ModelRegistry.hasConfiguredAuth, getApiKeyAndHeaders | 100% | Sau khi abstract process.env |
| SettingsManager business logic | 100% | Sau khi abstract FileStorage |
| Session, LLM, agent runtime | 100% | Pure TS |
| UI components | 0% | Ink vs React DOM |
| Terminal framework (core/) | 0% | Chỉ chạy Node |
| Theme ANSI implementation | 0% | Web dùng CSS |
| Storage backend (file vs browser) | 0% | Nhưng AuthStorage logic dùng chung |

**Tổng: 85-95% business logic dùng chung.**

---

## ROADMAP CHI TIẾT

### Bước 1: Tách types + pure helpers vào `modes/interactive/` (2-3 giờ)
- [ ] Tạo `modes/interactive/types.ts` — di chuyển IndicatorState, OverlayRequest, TranscriptItem, SettingRow, MarkdownTransformer, MarkdownTransformContext, ChatMessage, ToastItem, ControllerStatus, ModalState, AuthStatus, AuthCredential
- [ ] Tạo `modes/interactive/controller-bridge.ts` — di chuyển InteractiveControllerLike từ `tui/ink/controller-bridge.ts`
- [ ] Tạo `modes/interactive/renderers/markdown-transform.ts` — copy MarkdownTransformer, createMarkdownTransform, applyMarkdownTransformers
- [ ] Tạo `modes/interactive/renderers/mermaid.ts` — copy createMermaidMarkdownTransformer
- [ ] Sửa `src/runtime/agent-session-interfaces.ts`: import MarkdownTransformer từ `modes/interactive/renderers/markdown-transform.js` thay vì `tui/ink/`
- [ ] Sửa `src/modes/interactive/interactive-controller.ts`: import từ `./types.js`, `./controller-bridge.js`, `./renderers/...` thay vì `tui/ink/`
- [ ] Giữ `tui/ink/controller-bridge.ts` làm re-export từ `modes/interactive/controller-bridge.ts` để không phá Ink
- [ ] Chạy `npm test` — tất cả test Ink phải pass

### Bước 2: Tách auth logic vào `modes/interactive/auth/` (1-2 giờ)
- [ ] Tạo `modes/interactive/auth/backend.ts` — interface AuthStorageBackend (withLock, get, set, remove, list, has)
- [ ] Tạo `modes/interactive/auth/storage.ts` — copy AuthStorage class từ `session/auth-storage.ts`, import AuthStorageBackend từ `./backend.js`
- [ ] Sửa `session/auth-storage.ts`: import AuthStorageBackend từ `modes/interactive/auth/backend.js`, giữ FileAuthStorageBackend ở đây
- [ ] Tạo `modes/interactive/utils/env.ts` — interface EnvReader (get(key))
- [ ] Sửa `session/model-registry.ts`: import auth helpers từ `modes/interactive/auth/`, abstract process.env qua EnvReader

### Bước 3: Isolate Node-only side-effects (1-2 giờ)
- [ ] Tạo `modes/interactive/utils/platform.ts` — interface PlatformAdapter (shutdown, openExternalEditor, copyClipboard, readClipboard, showChangelog)
- [ ] Controller nhận env và platform qua constructor options
- [ ] Ink implementation: dùng process.exit, editInExternalEditor, writeClipboardText, đọc CHANGELOG.md
- [ ] Web implementation: window.close(), no-op editor, Clipboard API, embed changelog vào bundle

### Bước 4: Thêm nhánh `--web` vào `main.ts` (1-2 giờ)
- [ ] Parse `parsed.web` trong `main.ts`
- [ ] Tạo `startWebMode()`: bootstrap React DOM, kết nối với InteractiveController
- [ ] CLI mặc định (không cờ) → Ink TUI như hiện tại
- [ ] `picro --web` → React DOM + Chrome `--app`

### Bước 5: Viết Web UI (4-8 giờ)
- [ ] Thêm Vite cho `web/`
- [ ] Viết `web/App.tsx` + components: Transcript, MessageInput, Header, StatusBar, LoginForm, OAuthList, ModelSelector, SessionSelector, SettingsSelector, ThemeSelector, ThinkingSelector, TrustSelector, Modal, Toast
- [ ] Kết nối với cùng InteractiveController qua InteractiveControllerLike

### Bước 6: Entry point & Chrome `--app` (1-2 giờ)
- [ ] Build web: `npx vite build --config web/vite.config.ts`
- [ ] Chạy: `google-chrome --app=file:///path/to/dist/index.html`

---

## LOGIN/AUTH — VIẾT LẠI KHÔNG?

Toàn bộ logic login/auth **không nằm trong Ink UI**:

```
interactive-controller.ts (pure TS, dùng chung)
├── sendMessage(): kiểm tra hasConfiguredAuth() → requestOverlay({ kind: 'login' })
├── runCommand('login'/'logout'): requestOverlay('login')
└── getMarkdownTransformers(), getPromptTemplates(), ...

session/model-registry.ts (pure logic, dùng chung)
├── hasConfiguredAuth(model): authStorage + env var
└── getApiKeyAndHeaders(model): authStorage + custom + env

session/auth-storage.ts (pure logic, dùng chung)
├── hasAuth(provider): stored + runtime + env + fallback
├── getApiKey(provider)
├── setApiKey(provider, key)
└── remove(provider)
```

**Kết luận:** Logic login/auth viết **một lần**, dùng chung cho Ink và Web. Chỉ phần **UI form login** khác nhau (Ink `LoginDialog` → Web `LoginForm`). Controller không cần viết lại.

---

## FILES CẦN TẠO MỚI

1. `src/modes/interactive/types.ts`
2. `src/modes/interactive/controller-bridge.ts`
3. `src/modes/interactive/renderers/markdown-transform.ts`
4. `src/modes/interactive/renderers/mermaid.ts`
5. `src/modes/interactive/auth/backend.ts`
6. `src/modes/interactive/auth/storage.ts`
7. `src/modes/interactive/utils/env.ts`
8. `src/modes/interactive/utils/platform.ts`
9. `src/web/main.tsx`
10. `src/web/App.tsx`
11. `src/web/vite.config.ts`
12. `src/web/index.html`
13. `src/web/components/LoginForm.tsx`
14. `src/web/components/OAuthList.tsx`
15. `src/web/components/Transcript.tsx`
16. `src/web/components/MessageInput.tsx`
17. `src/web/components/Header.tsx`
18. `src/web/components/StatusBar.tsx`
19. `src/web/auth/browser-auth-backend.ts`

## FILES CẦN SỬA

1. `src/main.ts` — thêm nhánh `--web`
2. `src/modes/interactive/interactive-controller.ts` — sửa import từ `tui/ink/` → `./types.js`, `./controller-bridge.js`, `./renderers/...`
3. `src/runtime/agent-session-interfaces.ts` — sửa import MarkdownTransformer
4. `src/session/auth-storage.ts` — import AuthStorageBackend từ shared
5. `src/session/model-registry.ts` — abstract process.env
6. `src/tui/ink/controller-bridge.ts` — re-export từ `modes/interactive/controller-bridge.ts`

## KIỂM TRA SAU MỖI BƯỚC
- [ ] `npm test` — tất cả test Ink pass
- [ ] `npm run build` — không lỗi TypeScript
- [ ] `picro` (mặc định) — chạy Ink TUI bình thường
- [ ] `picro --web` — chạy Web, mở Chrome `--app`