# ARCH — Kiến trúc Picro Agent

> Tài liệu mô tả toàn bộ kiến trúc codebase. Dựa trên khảo sát thực tế **61,838 dòng / ~240 file** (chỉ tính file không phải test).
>
> Tài liệu liên quan: [`TODO.md`](./TODO.md) — kế hoạch tách UI khỏi backend cho Web mode.
>
> **Quy ước định vị:** ưu tiên **TÊN HÀM / TÊN LỆNH** (grep được, không lệch). Số dòng mang tính minh hoạ, **có thể lệch** — luôn `grep` lại tên trước khi sửa. Số file/dòng đã đối chiếu tại thời điểm viết.

---

## 1. TỔNG QUAN

Picro là **AI coding agent chạy trên Node**, hiện có một UI duy nhất là **Ink TUI** (terminal). Mục tiêu kiến trúc là có **một backend logic duy nhất** và **nhiều lớp UI mỏng** chỉ lo hiển thị.

```
                    ┌──────────────────────────────────────┐
                    │            BACKEND (Node)            │
                    │                                      │
                    │  InteractiveController  (trái tim)    │
                    │  AgentSession / AgentSessionRuntime   │
                    │  Agent + AgentLoop + ToolExecutor     │
                    │  Tools: read/write/edit/bash/ls/…     │
                    │  SessionManager (JSONL, tree, branch) │
                    │  Auth / Settings / LLM / Memory       │
                    └───────────────┬──────────────────────┘
                                    │
                          ┌─────────┴─────────┐
                          │  CONTRACT (IFace) │ ← InteractiveControllerLike
                          └─────────┬─────────┘
              ┌─────────────────────┴─────────────────────┐
              ▼                                           ▼
     ┌──────────────────┐                       ┌──────────────────┐
     │  Ink UI          │                       │  Web UI (dự kiến)│
     │  src/tui/ink/    │                       │  src/web/        │
     │  gọi trực tiếp   │                       │  qua HTTP/WS     │
     └──────────────────┘                       └──────────────────┘
```

**Ba nguyên tắc thiết kế đang được áp dụng (và đang được hoàn thiện):**

1. **Controller là trung tâm.** Toàn bộ logic tương tác (gửi tin, slash command, hàng đợi, overlay, trạng thái) nằm trong `InteractiveController` — thuần TypeScript, không phụ thuộc UI.
2. **UI chỉ vẽ.** UI gọi controller qua một **interface duy nhất** (`InteractiveControllerLike`), không import logic.
3. **Services gắn với cwd.** Mọi thứ phụ thuộc môi trường (auth, settings, resource) được dựng một lần qua `createAgentSessionServices()`.

---

## 2. ENTRY POINTS VÀ CLI

### 2.1 Chuỗi khởi động

```
npm start → node dist/cli.js
  └─ src/cli.ts  (chỉ là launcher: dynamic import("./main.js"))
       └─ src/main.ts  ← entry thật (438 dòng)
```

### 2.2 Luồng `main.ts`

```
loadEnvFile()
  → parseArgs(argv)                        [runtime/cli-args.ts]
  → handleConfigCommand()                  [package-manager-cli.ts]
  → runMigrations()                        [migrations.ts]
  → createAgentSessionServices({cwd,…})    [session/agent-session-services.ts]  ← COMPOSITION ROOT
  → setApiKey / setDefaultProvider nếu có cờ
  → listModels nếu --list-models
  → SessionManager: create | open | continue | fork | resume
  → resolveCliModel()                      [session/model-resolver.ts]
  → createAgentSessionFromServices()       ← tạo AgentSession
  → new AgentSessionRuntime(agent, session, services)
  → subscribeToSessionEvents()  (chỉ khi VERBOSE)
  → đăng ký SIGTERM/SIGHUP/exit
  → kiểm tra session cwd
  → processFileArguments() + buildInitialMessage()
  → new InteractiveController({ runtime })  ← BACKEND SẴN SÀNG
  → NHÁNH CHẾ ĐỘ:
       ├─ --mode http | rpc  → startHttpServer()      [modes/http/http-server.ts]
       └─ mặc định            → startInteractiveApp()  [tui/ink/interactive-app.tsx]
  → printTimings()
```

### 2.3 Cờ dòng lệnh

`parseArgs()` hỗ trợ: `--provider`, `--model`, `--api-key`, `--system-prompt`, `--thinking`, `--continue/-c`, `--resume/-r`, `--session`, `--fork`, `--session-dir`, `--no-session`, `--models`, `--tools/-t`, `--no-tools/-nt`, `--no-builtin-tools/-nbt`, `--extension/-e`, `--skill`, `--prompt-template`, `--theme`, `--no-*`, `--list-models`, `--port`, `--host`, `--mode <tty|http|rpc>`, `--verbose`, `--offline`, `@file`.

**Chưa có** cờ `--web` (đây là việc cần thêm — xem TODO.md).

---

## 3. BA TẦNG

### 3.1 Backend (Node) — toàn bộ logic

| Thư mục | File | Dòng | Trách nhiệm |
|---|---|---|---|
| `src/agent/` | 12 | 5726 | Vòng lặp agent: quyết định gọi tool, quản lý vòng lặp, retry, context |
| `src/tools/` | 16 | 2288 | 7 tool tích hợp: read, write, edit, bash, ls, grep, find |
| `src/session/` | 20 | 7357 | Session: entries, tree, branch, compaction, lưu JSONL |
| `src/llm/` | 24 | 8234 | Danh mục model + client LLM (gồm `providers/`, `utils/`, `scripts/`) |
| `src/memory/` | 8 | 1720 | Bộ nhớ dài hạn của agent |
| `src/events/` | 7 | 1115 | Hệ thống sự kiện (EventEmitter, EventBus) |
| `src/extensions/` | 5 | 1255 | Nạp & chạy extension |
| `src/runtime/` | 25 | 6069 | Services: settings, resource, auth guidance, footer, telemetry… |
| `src/modes/interactive/` | 2 | 2609 | **InteractiveController** (trái tim) + file dư thừa |
| `src/utils/` | 10 | 1179 | Tiện ích: clipboard, truncate, shell, ảnh, timing |

**~24,500 dòng logic backend** — đây là phần phải dùng chung cho mọi UI.

### 3.2 Ink UI (`src/tui/ink/`) — 4 thư mục, ~22,000 dòng

| Thư mục | File | Dòng | Trách nhiệm |
|---|---|---|---|
| `components/` | 84 | 12396 | Component React/Ink + một phần logic trình bày |
| `core/` | 37 | 7748 | Framework TUI thấp cấp: terminal, phím, màu, text |
| `theme/` | 6 | 1396 | Chủ đề màu, token, sinh ANSI (+2 file JSON theme) |
| *(gốc)* | 4 | 1237 | `App.tsx` (root), `interactive-app.tsx` (entry), `controller-bridge.ts` (contract), `test-setup.ts` — **không có `index.ts`** |

### 3.3 Web UI (`src/web/`) — **chưa tồn tại**

Chỉ là lớp vẽ React DOM, gọi backend qua HTTP/WS. Xem `TODO.md`.

---

## 4. THƯ MỤC VÀ TRÁCH NHIỆM CHI TIẾT

### 4.1 `src/modes/interactive/` — TRUNG TÂM ĐIỀU PHỐI

**`interactive-controller.ts` (2266 dòng)** — class `InteractiveController`, thuần TypeScript.

Nhận `AgentSessionRuntime` qua constructor, cung cấp cho UI:

| Nhóm | API |
|---|---|
| Trạng thái | `getMessages()`, `getStatus()`, `getToasts()`, `getModal()`, `getTranscript()`, `getQueue()`, `getHistory()`, `getToolsExpanded()` |
| Hành động | `sendMessage(text)`, `runCommand(id, args)`, `queueFollowUp(text)`, `restoreQueue()`, `updateSetting(id, v)` |
| Lắng nghe | `onMessage`, `onStatusChange`, `onToast`, `onIndicator`, `onOverlayRequest`, `onOverlayClose`, `onQueueChange` |
| Phím | `handleCtrlC/D/Z`, `handleEscape`, `clearEditor()`, `getEditorText()` |
| Khác | `cycleModel()`, `cycleThinkingLevel()`, `toggleToolExpansion()`, `pasteFromClipboard()`, `openExternalEditor()` |
| Metadata | `getMarkdownTransformers()`, `getPromptTemplates()`, `getExtensionCommands()`, `getSkillCommands()` |

Nội dung bên trong:
- **Routing tin nhắn** (`sendMessage`): `/cmd` → slash command; `!cmd`/`!!cmd` → bash; còn lại → `runtime.prompt()`
- **~32 lệnh slash** (`runCommand`): `help`, `model`, `thinking`, `settings`, `theme`, `compact`, `sessions`, `new`, `resume`, `tree`, `fork`, `trust`, `login`, `logout`, `name`, `hotkeys`, `export`, `import`, `reload`, `debug`, `quit`, `exit`, `copy`, `clone`, `share`, `bug`, `clear`, `history`, `tools`, `changelog`, `session`, `scoped-models`
- **Lắng nghe ~15 loại event** của session: `agent_start/end/settled`, `message_start/update/end`, `tool_execution_start/update/end`, `compaction_start/end`, `auto_retry_start/end`, `queue_update`, `error`, `truncated_continue`
- **Chuyển đổi transcript**: `ChatMessage[]` → `TranscriptItem[]` (kind: user/assistant/tool/bash/system)
- **Hàng đợi**: steering + follow-up, khôi phục về ô nhập

**`interactive-mode.ts` (347 dòng)** — **FILE DƯ THỰA**. `runInteractiveMode()` có 0 caller; `dist/main.js` chứa 0 lần chuỗi `"InteractiveMode"` nhưng 2 lần `"InteractiveController"`. Chức năng đã bị `InteractiveController` thay thế (comment trong `interactive-controller.ts`, đoạn "Các phương thức này từng nằm trong interactive-mode.ts", tự xác nhận). *Không xóa tự ý theo quy tắc dự án; cấm export qua barrel.*

### 4.2 `src/session/` — PHIÊN LÀM VIỆC

| File | Dòng | Vai trò |
|---|---|---|
| `agent-session.ts` | 2479 | `AgentSession` — API cấp cao: prompt, model, thinking, compaction, queue, subscribe |
| `session-manager.ts` | 1253 | `SessionManager` — entries, tree, branch, tìm kiếm, xuất/nhập JSONL |
| `compaction.ts` | 621 | Nén ngữ cảnh (ước token, tóm tắt) |
| `branch-summarization.ts` | — | Tóm tắt nhánh |
| `convert-to-llm.ts` | — | Chuyển message session → message LLM |
| `auth-storage.ts` | 320 | `AuthStorage` + `AuthStorageBackend` (file / in-memory) |
| `model-registry.ts` | 243 | `DefaultModelRegistry` — tra model, kiểm tra auth |
| `model-resolver.ts` | — | Giải `provider/id:thinking`, alias `-latest` |
| `agent-session-services.ts` | 280 | **Composition root**: dựng auth/settings/registry/resource/extension |
| `bug-report*.ts`, `crash-log.ts`, `session-share.ts`, `session-export.ts`, `import-jsonl.ts`, `session-cwd.ts`, `resolve-config-value.ts` | — | Tính năng phụ trợ |

**Các seam đã có sẵn** (tái dùng, không tạo song song):
- `AuthStorageBackend` + `AuthStorage.fromStorage()`/`inMemory()`
- `ResourceLoader` (dùng làm type)

### 4.3 `src/agent/` — VÒNG LẶP AGENT

| File | Vai trò |
|---|---|
| `agent.ts` (998) | `Agent` — bộ máy chính: state, tool registry, context |
| `agent-loop.ts` (1756) | `AgentLoop` — vòng lặp: LLM → tool → LLM cho tới khi xong |
| `tool-executor.ts` (698) | `ToolExecutor` — chạy tool (tuần tự/song song), timeout, validate |
| `context-manager.ts` | `ContextBuilder` — dựng ngữ cảnh gửi LLM |
| `message-queue.ts`, `follow-up-manager.ts` | Hàng đợi tin nhắn |
| `loop-strategy.ts`, `proxy-stream.ts` | Chiến lược vòng lặp, stream trung gian |
| `retry-policy.ts` | Retry, backoff, circuit breaker |
| `pi-ai-shim.ts` | Tương thích API |
| `types.ts` (717) | `ToolDefinition`, `ToolContext`, `AgentMessage`, `AgentRuntimeState`… |

**Gần như thuần TS** — chỉ `agent-loop.ts` dùng `node:crypto` (`randomUUID`).

### 4.4 `src/tools/` — NĂNG LỰC CỦA AGENT

| Tool | File | Ghi chú |
|---|---|---|
| `read` | `read.ts`, `read-tool.ts` | Đọc file + offset/limit |
| `write` | `write.ts`, `write-tool.ts` | Ghi file |
| `edit` | `edit.ts`, `edit-tool.ts` | Sửa find/replace |
| `bash` | `bash.ts`, `bash-tool.ts`, `bash-executor.ts` | `spawn` qua shell |
| `ls` | `ls.ts`, `ls-tool.ts` | Liệt kê thư mục |
| `grep` | `grep-tool.ts` | Tìm trong nội dung |
| `find` | `find-tool.ts` | Tìm theo glob |
| *(hạ tầng)* | `file-mutation-queue.ts`, `path-utils.ts`, `truncate.ts` | Ghi file atomic, resolve path, cắt đầu ra |

**Toàn bộ Node-only** (fs, child_process, os). Đăng ký tại `agent-session-services.ts:299-308` với `cwd`. **Đúng nhiệm vụ — thuộc backend, UI không đụng.**

### 4.5 `src/llm/` — TÍCH HỢP MODEL

| File | Vai trò |
|---|---|
| `models.generated.ts` (4709) | Bảng `MODELS` (pure data) |
| `providers/openai-compatible.ts` (440) | Client `stream()`/`complete()` |
| `api-registry.ts` | Khởi tạo client theo provider |
| `env-api-keys.ts` | Đọc key từ `auth.json`/`secrets.json`/`models.json`/env |
| `model-catalog.ts`, `compat-*.ts`, `validation.ts`, `event-stream.ts`, `overflow.ts`, `transform-messages.ts`, `cache-warming.ts` | Chi tiết tích hợp |

`llm/index.ts` dùng `fs` để quét thư mục model tuỳ chỉnh lúc import.

### 4.6 `src/runtime/` — SERVICES

| File | Vai trò |
|---|---|
| `settings-manager.ts` (1039) | `SettingsManager` + `SettingsStorage` (file / in-memory) + deep merge + lock file |
| `resource-loader.ts` | Nạp extensions/skills/themes/prompts/context files |
| `skills.ts`, `prompt-templates.ts`, `keybindings.ts` | Nạp tài nguyên người dùng từ fs |
| `footer-data-provider.ts` | Git branch, extension status, session info |
| `system-prompt.ts`, `auth-guidance.ts`, `slash-commands.ts` | Dựng prompt, hướng dẫn auth, danh sách lệnh |
| `stream-utils.ts`, `telemetry.ts`, `output-guard.ts`, `diagnostics.ts`, `package-manager.ts`, `performance-tracker.ts`, `file-mutation-queue.ts`, `trust-manager.ts` | Hạ tầng |

### 4.7 `src/modes/http/` — API SERVER (nguyên mẫu transport)

`http-server.ts` — HTTP REST + WebSocket, nhận `runtime` + `controller`:
- `POST /prompt` — chạy agent (có thể gọi tool, kể cả bash)
- `GET /status` — trạng thái
- WebSocket — stream sự kiện phiên

Cảnh báo bảo mật trong code (đoạn `this.server.listen(...)`): `/prompt` cho phép chạy bash trên máy, **không có auth** → bind ra ngoài loopback = RCE.

### 4.8 `src/tui/ink/core/` — FRAMEWORK TUI THẤP CẤP

| Nhóm | File | Vai trò |
|---|---|---|
| Terminal I/O | `Terminal.ts` (747) | Raw mode, bracketed paste, giao thức Kitty, OSC 7501, màu terminal |
| Parse input | `StdinBuffer.ts` (297), `Keys.ts` (785), `InkKeys.ts` | Tách escape sequence, khớp danh tính phím |
| Render | `TUI.ts`, `TuiTypes.ts`, `RenderBus.ts`, `sgr-mouse.ts`, `WheelScroll.ts` | Component tree, focus, vòng render, chuột |
| Text | `TerminalText.ts` (724), `Latex.ts` (685), `syntax-highlight.ts`, `TextPredicates.ts` | Đo rộng, wrap ANSI, render LaTeX, tô mã |
| Màu | `Colors.ts`, `TerminalColors.ts`, `NativePlatform.ts`, `NativeModulePath.ts` | ANSI escape, tra màu terminal, clipboard native |
| Tính toán thuần | `Fuzzy.ts`, `KillRing.ts`, `UndoStack.ts`, `WordNavigation.ts`, `Keybindings.ts`, `select-window.ts`, `ModelSearch.ts`, `Latex.ts` | **Pure — dùng chung được** |
| Chỉ terminal | `TerminalImage.ts` (370), `Autocomplete.ts` (227, quét fs), `ExternalEditor.ts`, `ProgramStatus*.ts`, `SessionShare.ts` (bản chết) | Không dùng cho Web |

### 4.9 `src/tui/ink/theme/`

| File | Vai trò |
|---|---|
| `theme.ts` (644) | Lớp `Theme` — **precompute** `fgAnsi`/`bgAnsi`; nạp theme JSON (fs) |
| `theme-tokens.ts` (144) | Danh sách token + giá trị màu — **pure** |
| `theme-schema.ts`, `system-theme.ts`, `theme-controller.ts` | Validate, phát hiện scheme, đồng bộ |

---

## 5. CONTRACT — ĐIỂM CHẠM UI ↔ BACKEND

`InteractiveControllerLike` — hiện nằm ở `src/tui/ink/controller-bridge.ts` (181 dòng, **đáng lẽ phải ở chỗ trung tính** vì backend đang phụ thuộn nó).

**Bề mặt contract:**

```
ĐỌC      getMessages, getStatus, getToasts, getTranscript, getQueue,
         getHistory, getToolsExpanded, getModal, getEditorText

GHI      sendMessage, runCommand, queueFollowUp, restoreQueue,
         updateSetting, pasteFromClipboard, openExternalEditor

LẮNG NGHE onMessage, onStatusChange, onToast, onIndicator,
         onOverlayRequest, onOverlayClose, onQueueChange,
         onToolsExpandedChange, onThinkingBlockChange

PHÍM     handleCtrlC, handleCtrlD, handleCtrlZ, handleEscape

ĐIỀU HƯỚNG cycleModel, cycleThinkingLevel, toggleToolExpansion,
         toggleThinkingBlock

VÒNG ĐỜI onShutdown, dispose, setTerminal, subscribeEvents
```

**Hiện thực:**
- Ink: `InteractiveController` — cùng tiến trình, gọi trực tiếp
- Web (dự kiến): `HttpControllerBridge` — cùng interface, khác đường đi

---

## 6. LUỒNG DỮ LIỆU: MỘT LƯỢT PROMPT

```
[1] Người dùng gõ "sửa lỗi ở file X"
      │
      ▼  tui/ink/components/MessageInput.tsx  (useInput → onSubmit)
[2] App.tsx handleSubmit → controller.sendMessage(text)
      │
      ▼  interactive-controller.ts
[3] Phân loại: không bắt đầu bằng "/" hay "!" → kiểm tra model + auth
      │  └─ thiếu model/auth → requestOverlay({kind:'model'|'login'})
      ▼
[4] runtime.prompt(text)  →  AgentSession.prompt()
      │
      ▼
[5] AgentSession → Agent → AgentLoop
      │   ├─ ContextBuilder dựng ngữ cảnh
      │   ├─ LLM: stream() qua providers/openai-compatible
      │   └─ Retry / circuit breaker nếu lỗi
      │
      ▼  LLM yêu cầu gọi tool
[6] ToolExecutor → handler(args, ctx)
      │   └─ read/write/edit/bash/ls/grep/find  (Node: fs + child_process)
      │
      ▼  Mỗi bước phát event
[7] session.subscribe(listener) → controller.subscribeToSession()
      │   event: message_start / message_update / tool_execution_start / …
      ▼
[8] Controller cập nhật messages[] + status + transcript
      │   └─ emitMessages() → onMessageCallback → App setState
      ▼
[9] App re-render → ChatViewport → Transcript → UserMessage/AssistantMessage/
      ToolExecution/CMDInappExecution → MarkdownRenderer → TerminalText (wrap)
      │
      ▼
[10] Ink render → terminal
```

**Điểm móc nối:** bước [7]→[8] duy nhất. Đây là chỗ Web sẽ thay bằng WS push.

---

## 7. CÁC HỆ THỐC CON

### 7.1 Session & Branching
`SessionManager` giữ session dạng **entries** (mỗi entry = message/tool/compaction/label…), tổ chức thành **cây qua `parentId`**. Hỗ trợ: `branch()`, `navigateTree()`, `getBranch()`, `searchMessages()`, `exportSession()` (có mã hóa), `importSession()`/`importFromJsonlText()`.

### 7.2 Compaction
Khi ngữ cảnh đầy: `shouldCompact()` → `prepareCompaction()` → `compact()` (gọi LLM tóm tắt hoặc stub) → thay transcript bằng entry `compaction` kèm `tokensBefore`.

### 7.3 Auth
`AuthStorage` với backend có thể thay thế. Thứ tự ưu tiên lấy key: runtime override → stored → env var → fallback resolver. `DefaultModelRegistry.hasConfiguredAuth(model)` kiểm tra authStorage + custom keys + env.

### 7.4 Settings
`SettingsManager` gộp global (`~/.pi/agent/settings.json`) + project (`.pi/settings.json`), deep merge, ghi qua lock file, có hàng đợi ghi bất đồng bộ. Backend storage có thể thay thế (`InMemorySettingsStorage`).

### 7.5 Extensions
`extensions/loader.ts` quét fs → `extensions/runner.ts` chạy. Extension có thể: đăng ký provider, tool, lệnh slash, markdown transformer, prompt.

### 7.6 Memory
`memory/engine.ts` + `retrieval.ts` quản lý bộ nhớ dài hạn; `storage.ts` lưu JSONL gzip (fs/crypto/zlib).

### 7.7 Events
`EventEmitter` + `PrioritizedEventEmitter` + `EventBus` + `event-recorder` (ghi ra disk). Dùng `process.hrtime.bigint()` để đo thời gian.

---

## 8. RENDERING PIPELINE (INK)

```
controller.getTranscript()  →  TranscriptItem[]
        │
        ▼  Transcript.tsx: itemToLines() — dùng wrapTextWithAnsi() (đo rộng ANSI)
        ▼  transcriptLineCount() / sliceTranscript() — cuộn THEO DÒNG HIỂN THỊ
        ▼
   App.tsx quản lý: scrollLines, followingEnd, viewportHeight (=rows - CHROME_LINES)
        │
        ▼  ChatViewport (grow/shrink) → TranscriptRow theo kind:
        │     user        → UserMessage      (nền + OSC133 zone)
        │     assistant   → AssistantMessage (thinking + markdown + OSC133)
        │     tool        → ToolExecution    (renderers theo từng tool)
        │     bash        → CMDInappExecution (spinner + exit code, !cmd/!!cmd in-app)
        │     custom/skill/compaction/branch → SummaryMessages/CustomMessage
        ▼  MarkdownRenderer → markdown-layout.ts (phân loại/cắt) + syntax-highlight + Latex
        ▼  Ink <Box>/<Text> → chuỗi ANSI → Terminal.write()
```

**Ô nhập:** `MessageInput` → `Editor` (multi-line, kill-ring, undo, autocomplete) + `TextInput`. Chỉ một component nhận `useInput`; phím được route qua `InkKeys` → danh tính phím → `Keybindings`.

---

## 9. TEST & BUILD

| Khía cạnh | Hiện trạng |
|---|---|
| Test runner | Vitest 4, `environment: 'jsdom'` |
| Setup | `src/tui/ink/test-setup.ts` |
| Include | `src/**/*.test.{ts,tsx}` |
| Coverage | v8, ngưỡng 80%; **exclude** `src/tui/**`, `src/cli/**` |
| Build | `tsc` → `dist/` + `scripts/copy-assets.mjs` + `chmod +x dist/cli.js` |
| TypeScript | strict, `NodeNext`, `jsx: react-jsx`, `lib: ["ES2022","dom"]` |
| Bundler có sẵn | `tsup` (chưa có `vite`) |
| Đã có sẵn cho Web | `react-dom`, `@types/react-dom`, `jsdom`, `@testing-library/react`, `lib: dom` |

---

## 10. TRẠNG THÁI HIỆN TẠI vs MỤC TIÊU

### 10.1 Đã đạt

- Controller thuần TS, không import React/Ink trừ 9 dòng type/helper
- Có contract (`InteractiveControllerLike`) dùng chung được
- Seam backend cho auth & settings đã tồn tại
- `agent/`, `memory/`, phần lớn `session/` gần như thuần

### 10.2 Chưa đạt (chi tiết & bằng chứng ở `TODO.md`)

| # | Vấn đề | Bằng chứng |
|---|---|---|
| 1 | Controller import ngược từ UI | `interactive-controller.ts` line 5-12, 19 |
| 3 inline annotation | `import('../../tui/ink/core/Terminal.js').Terminal` | tại `fallbackTerminal`, field `private terminal`, signature `setTerminal()` |
| 2 | Runtime type import từ UI | `runtime/agent-session-interfaces.ts:9` |
| 3 | UI gọi Node trực tiếp | `App.tsx:15,320` (git); `SessionSelector.tsx:215` (trash), 271/397 (cwd); `Editor.tsx` (rows/env); `core/Autocomplete.ts` (readdirSync) |
| 4 | Logic bị nhân bản trong UI | `SettingsSelector.tsx:36 buildFullSettingsList()` trùng `controller.buildSettingRows()` (742), 0 caller |
| 5 | 3 bộ flatten tree | `SessionManager.getTree()`, `SessionSelector.flattenSessionTree()`, `TreeSelector.flattenTree` |
| 6 | `interactive-mode.ts` dư thừa | 0 caller, `dist/main.js` = 0 ref |
| 7 | `session-share.ts` dùng `require()` CJS trong ESM | line 83, 139 |
| 8 | Chưa có Web UI & cờ `--web` | không tồn tại `src/web/` |

### 10.3 Rào cản kiến trúc cho Web mode (chưa xử lý)

Khi đối chiếu contract với yêu cầu "Web chỉ là UI, gọi qua mạng", phát hiện **3 thứ trong `InteractiveControllerLike` không thể qua HTTP/WS**. Chi tiết + cách xử lý ở `TODO.md` mục 3.

| # | Rào cản | Bằng chứng | Hướng xử lý |
|---|---|---|---|
| 1 | Contract **đồng bộ 100%** — 0/15 API `get*` trả `Promise` | `getMessages(): ChatMessageLike[]`, `getTranscript(): TranscriptItem[]`, `getStatus()`… | `GET /api/state` pre-fetch + cache; thêm `ready?(): Promise<void>` vào contract. Ink không sửa gì. |
| 2 | `getMarkdownTransformers()` trả **function** | `type MarkdownTransformer = (md, ctx) => string` | Backend trả metadata; Web dùng `renderers/mermaid.ts` dùng chung. Transformer extension chỉ báo "không khả dụng". |
| 3 | Controller **gọi ngược vào view** | `onEditorClear()`, `onEditorRead()`, `onEditorSetText()`, `onEditorInsert()`, `getEditorCursor()`, `onSuspend()`, `onResume()`, `setTerminal()`, `this.terminal` | Đảo chiều: backend phát WS command (`editor.clear/setText/insert`), Web tự thực thi. `handleCtrlZ`/`setTerminal`/`onShutdown` → no-op trên Web. |
| phụ | `OverlayRequest.props` phải JSON-serializable | `sessions[].modified` là `Date` | Cẩn `modified` → ISO string |

**Hệ quả:** kiến trúc 1-backend/nhiều-UI **vẫn đúng**, nhưng contract cần thêm `ready()` và đảo chiều một số callback trước khi làm Web. Chi phí nằm ở Bước 3 của roadmap, không làm thay đổi thiết kế tổng thể.

### 10.4 Tỷ lệ tái dùng

| Nhóm | Dòng | Dùng chung |
|---|---|---|
| Logic backend (agent, tools, session, llm, memory, events, extensions, controller) | ~24,500 | **100%** |
| Logic UI thuần (15 file `.ts` pure + hàm rời + core pure) | ~2,600 | **Có** — nhưng phải chuyển khỏi `tui/ink/` sang chỗ trung tính (`ui-shared/`) |
| Rendering gắn terminal | ~13,850 | Không — và đáng không |

**→ ~95% logic dùng chung.** Phần viết lại cho Web là rendering, không phải logic.

**Hạn chế thực tế của tỷ lệ này:** dù logic dùng chung cao, **UI vẫn phải viết mới ~100%** vì Ink (`Box`/`Text`/`useInput`/ANSI) và DOM (`div`/`input`/CSS) không có điểm chung. Tỷ lệ cao nghĩa là **không nhân bản logic**, không phải "viết ít code UI".

### 10.5 Quy tắc vàng (sau khi refactor xong)

- `web/` **không** import `tui/ink/` và ngược lại
- Mọi thứ dùng chung nằm ở `modes/interactive/` (contract) hoặc chỗ trung tính cho logic trình bày
- Contract là ranh giới duy nhất giữa UI và backend
- Không logic nào bị viết 2 lần

> **Cách kiểm tra nhanh:** `grep -rl "tui/ink" src/web/` → phải rỗng.

---

## 11. PHỤ LỤC: KIỂM KÊ FILE

```
src/                          5   cli.ts, config.ts, main.ts, migrations.ts, package-manager-cli.ts
├── agent/                   12   agent, agent-loop, tool-executor, context-manager,
│                                follow-up-manager, message-queue, loop-strategy,
│                                proxy-stream, retry-policy, pi-ai-shim, types, index
├── cli/                      4   file-processor, initial-message, list-models, session-picker
├── events/                   7   event-emitter, prioritized-event-emitter, event-bus,
│                                event-recorder, event-guards, events, index
├── extensions/               5   loader, runner, types, wrapper, index
├── llm/                     15   models.generated, models, api-registry, env-api-keys,
│                                model-catalog, compat-*, validation, event-stream,
│                                overflow, transform-messages, cache-warming, index
│   ├── providers/            3   openai-compatible, register-builtins, index
│   ├── utils/                5   hash, json-parse, sanitize-unicode, stream-buffer, validation
│   └── scripts/              1   generate-models
├── memory/                   8   engine, retrieval, storage, engine-dedup, agent-app,
│                                events, types, index
├── modes/
│   ├── http/                 2   http-server, index
│   └── interactive/          2   interactive-controller, interactive-mode
├── runtime/                 25   settings-manager, agent-session-runtime, resource-loader,
│                                skills, slash-commands, prompt-templates, keybindings,
│                                footer-data-provider, system-prompt, auth-guidance,
│                                stream-utils, telemetry, output-guard, diagnostics,
│                                package-manager, performance-tracker, file-mutation-queue,
│                                trust-manager, settings-validator, cli-args, frontmatter,
│                                source-info, truncate, index, …
├── session/                 20   agent-session, session-manager, agent-session-services,
│                                agent-session-types, agent-types, auth-storage,
│                                model-registry, model-resolver, compaction,
│                                branch-summarization, convert-to-llm, bug-report(+utils),
│                                crash-log, session-share, session-export, session-cwd,
│                                resolve-config-value, defaults, index
├── tools/                   16   read, write, edit, bash, ls, grep, find (+ hạ tầng)
├── tui/ink/                  4   App.tsx, interactive-app.tsx, controller-bridge.ts,
│                                test-setup.ts  (KHÔNG có index.ts)
│   ├── components/          84   67 component .tsx + 16 file logic .ts + index.ts
│   ├── core/                37   Terminal, Keys, StdinBuffer, Colors, TerminalText,
│   │                            Latex, TUI, ProgramStatus*, Fuzzy, KillRing, UndoStack,
│   │                            WordNavigation, Keybindings, Autocomplete, …
│   └── theme/                6   theme, theme-tokens, theme-schema, system-theme,
│                                theme-controller, index (+ dark.json, light.json)
└── utils/                   10   clipboard, clipboard-image, child-process, image-convert,
                                 paths, shell, timings, text-truncate, truncate, context-usage
```

**Không đếm test: ~240 file, 61,838 dòng.**

---

## 12. ĐỌC CODE THEO THỨ TỰ NÀO

1. `src/main.ts` — vào cửa, xem nhánh chế độ
2. `src/modes/interactive/interactive-controller.ts` — trái tim, hiểu API cho UI
3. `src/session/agent-session-services.ts` — composition root, xem service dựng thế nào
4. `src/session/agent-session.ts` — vòng đời phiên
5. `src/agent/agent-loop.ts` + `tool-executor.ts` — cách agent gọi tool
6. `src/tools/read.ts` / `bash-executor.ts` — một tool cụ thể
7. `src/tui/ink/App.tsx` — UI đọc controller ra sao
8. `src/tui/ink/core/Terminal.ts` — framework terminal (chỉ khi cần sửa tầng thấp)