# TODO: Chia sẻ logic giữa Ink TUI và Web Chrome `--app`

## Mục tiêu
- CLI mặc định (`picro` không cờ): chạy **TUI Ink** như hiện tại.
- CLI với cờ `--web` (`picro --web`): chạy **Web mode**, render React DOM, mở Chrome `--app`.
- **Business logic dùng chung**: `interactive-controller.ts`, `src/agent/`, `src/session/` logic, auth, LLM, slash commands, settings — phần lớn đã thuần hoặc seam đã có.
- Chỉ phần **UI components** và **terminal framework** mới tách riêng (Ink vs React DOM).
- ⚠️ **Ngoại lệ lớn**: `src/tools/` (read/write/edit/bash/ls/grep/find) là Node-only và **không thể dùng chung từ browser** — xem **mục A** trước khi lập kế hoạch.

---

# ⚠️ AUDIT SAU KHI SỤC SẠO TOÀN BỘ CODE (61,816 dòng / ~240 file)

> Phần này **ghi đè** các phân tích bên dưới ở những chỗ mâu thuẫn. Đã verify bằng grep toàn `src/` + đọc file then chốt.

## A. LỖ HỔNG NGHIÊM TRỌNG: TODO CŨ KHÔNG HỀ NHẮC TỚI TOOLS

**Toàn bộ `src/tools/` (16 file, 2288 dòng) là Node-only** và đây là **năng lực thật sự của agent**:

```
src/tools/: bash-executor, bash-tool, bash, read-tool, read, write-tool, write,
             edit-tool, edit, ls-tool, ls, grep-tool, find-tool,
             file-mutation-queue, path-utils, truncate
```

- Đăng ký tại `src/session/agent-session-services.ts:299-308`:
  `createBashToolDefinition(cwd)`, `createReadToolDefinition(cwd)`, `createWriteToolDefinition(cwd)`,
  `createEditToolDefinition(cwd)`, `createLsToolDefinition(cwd)`, `createGrepToolDefinition(cwd)`, `createFindToolDefinition(cwd)`
- `bash-executor.ts` import: `child_process.spawn`, `fs`, `os.constants`, `tmpdir`, `path`
- Các tool còn lại dùng `readFileSync/writeFileSync/existsSync/statSync/readdirSync` + `path`
- Interface trung gian ĐÃ sạch: `ToolDefinition.handler?: (args, ctx: ToolContext) => ...` (`src/agent/types.ts:113-136`), `ToolContext` chỉ có `round`/`runtimeState`/`signal`/`metadata` — **không lộ Node**

**Hệ quả cho Web mode:** Từ Chrome `--app`, agent **không thể** đọc/ghi file hay chạy bash trên máy. Nếu chỉ port UI + controller như TODO cũ mô tả, Web app sẽ là agent **mù và cụt tay**.

**Các phương án (phải chọn 1 trước khi code):**
1. **Thin client + backend Node sẵn có**: Web chỉ là UI, mọi tool chạy qua HTTP/WS. *Codebase ĐÃ CÓ sẵn pattern này* — `src/modes/http/http-server.ts` (`--mode http`). Rẻ nhất, tái dùng nhất.
2. **Browser-native tools**: `read/write/edit/ls` dùng File System Access API hoặc IndexedDB/OPFS; `bash`/`grep`/`find` phải tự cài trong browser. Tự chứa được nhưng tốn công và khác hành vi.
3. **Hybrid**: File System Access API cho file người dùng chọn, phần còn lại qua backend.

> **Lưu ý bảo mật đã có trong code**: `http-server.ts:58-68` cảnh báo `/prompt` cho phép chạy bash trên máy **không có auth**. Nếu Web dùng phương án 1, **phải** xử lý auth (tối thiểu token/localhost-only), không được bê nguyên pattern HTTP hiện tại.

## B. Abstraction seam ĐÃ TỒN TẠI — TODO cũ đề xuất tạo song song là thừa

| Seam | Đã có sẵn ở đâu | Kết luận |
|---|---|---|
| `AuthStorageBackend` interface | `src/session/auth-storage.ts:37-40` | **ĐÃ CÓ.** Kèm `InMemoryAuthStorageBackend`, `AuthStorage.fromStorage()`, `AuthStorage.inMemory()` |
| `SettingsStorage` interface | `src/runtime/settings-manager.ts:156-158` | **ĐÃ CÓ.** Kèm `InMemorySettingsStorage`, `SettingsManager.fromStorage()`, `SettingsManager.inMemory()` |
| `FooterDataProvider` interface | `src/runtime/footer-data-provider.ts:63` | **ĐÃ CÓ** (`DefaultFooterDataProvider` là impl Node/git) |
| `ResourceLoader` interface | dùng làm type ở `agent-session.ts` | ĐÃ CÓ |

→ **Không tạo** `modes/interactive/auth/backend.ts` song song. Chỉ cần: giữ nguyên seam, cho Web cung cấp backend impl riêng.

## C. PURE — dùng chung được ngay, KHÔNG cần tách (TODO cũ không liệt kê)

- **`src/agent/` (5726 dòng)**: chỉ `agent-loop.ts` dùng `node:crypto` (`randomUUID`). Còn lại (`agent.ts`, `context-manager.ts`, `follow-up-manager.ts`, `loop-strategy.ts`, `message-queue.ts`, `proxy-stream.ts`, `retry-policy.ts`, `tool-executor.ts`, `types.ts`, `pi-ai-shim.ts`) **không import Node**
- **`src/session/`**: `compaction.ts`, `branch-summarization.ts`, `convert-to-llm.ts`, `model-resolver.ts`, `agent-session-types.ts` → **pure**. `agent-session.ts` chỉ dùng `randomUUID`
- **`src/runtime/`**: `system-prompt.ts`, `slash-commands.ts`, `stream-utils.ts`, `telemetry.ts`, `settings-validator.ts` → **pure** (không import gì hoặc chỉ type)
- **`src/memory/`: 1567/1720 dòng pure** (`agent-app.ts` 175, `engine.ts` 521, `retrieval.ts` 526, `engine-dedup.ts` 92, `events.ts` 69, `types.ts` 70, `index.ts` 14). **Chỉ `storage.ts` (253 dòng) cần abstract** — import `fs/promises`, `crypto`, `zlib` (lưu JSONL gzip). Lưu ý: phần *parse* trong `storage.ts` chỉ đọc `fileBuffer[0] === 0x1f` nên chạy được trên `Uint8Array` — tách I/O ra là dùng lại được.
- **`src/llm/models.generated.ts` (4709 dòng)** → **pure data** (`MODELS` constant) — dùng chung trực tiếp
- **`src/extensions/`**: `runner.ts`, `types.ts`, `wrapper.ts` → **pure**; chỉ `loader.ts` dùng fs
- **`src/cli/`**: `initial-message.ts`, `list-models.ts` → **pure**; `file-processor.ts` (fs), `session-picker.ts` (readline) là CLI-only
- **`src/tui/ink/core/` PURE**: `Fuzzy.ts`(102), `KillRing.ts`(40), `UndoStack.ts`(26), `WordNavigation.ts`(70), `TextPredicates.ts`(26), **`Latex.ts`(685)**, `TerminalProtocol.ts`(29), `TerminalColors.ts`(79), `sgr-mouse.ts`(144), `select-window.ts`(36), `ModelSearch.ts`(52), `Keybindings.ts`(218)
- **`src/tui/ink/components/*.ts`** (17/18 file): chỉ `FormatCwd.ts` dùng `node:path`. Pure gồm `tool-renderers.ts`, `tool-call-format.ts`, `diff.ts`, `visual-truncate.ts`, `markdown-*.ts`, `mermaid.ts`, `settings-cycle.ts`, `status-bar-layout.ts`, `image-layout.ts`, `config-filter.ts`, `FormatTokens.ts`, `provider-brand.ts`, `Stack.ts`, `use-elapsed-ms.ts`
  → `tool-renderers.ts` + `tool-call-format.ts` nhận **theme qua tham số** nên **Web tái dùng được** nếu truyền theme CSS

## C2. Node-only trong `core/` — bản đồ đầy đủ (sweep vòng 2)

| File | Dòng | Hit | Vai trò |
|---|---|---|---|
| `core/Terminal.ts` | 747 | 60 | stdin/stdout + Kitty + OSC |
| `core/TerminalImage.ts` | 370 | 20 | Ghi ảnh ra terminal (fs) |
| `core/StdinBuffer.ts` | 297 | 8 | Parse escape |
| `core/NativePlatform.ts` | 91 | 7 | clipboard xsel/wl-paste |
| `core/ExternalEditor.ts` | 67 | 6 | spawn editor |
| `core/NativeModulePath.ts` | 38 | 6 | resolve native module |
| `core/SessionShare.ts` | 245 | 4 | **Bản sao chết** — xem mục E |
| `core/ProgramStatus.ts` | 51 | 3 | OSC 7501 (không dùng Node, chỉ `Buffer` base64) |
| **`core/Autocomplete.ts`** | **227** | **3** | **`readdirSync`/`homedir` cho gợi ý đường dẫn** — TODO cũ không nhắc. Web cần provider riêng (hoặc bỏ gợi ý path) |
| `core/WheelScroll.ts` | 72 | 2 | escape chuột |
| `core/Keys.ts` | 785 | 1 | legacy/Kitty key matching (đọc `process.env.WT_SESSION`) |
| `core/TUI.ts` | — | 0 trực tiếp | **transitive**: import `ProcessTerminal` → vẫn Node-only |

## C3. `events/` — gần như portable
- `event-emitter.ts` + `prioritized-event-emitter.ts` chỉ dùng `process.hrtime.bigint()` để đo ms → đổi sang `performance.now()` là chạy được.
- `events/event-recorder.ts` dùng fs → ghi sự kiện ra disk.

## C4. Pattern portable đáng copy
- `src/utils/truncate.ts:55` đã có fallback `runtimeBuffer.byteLength(...)` (dùng `Buffer` nếu có, không thì `TextEncoder`) → **đây là mẫu nên áp dụng** cho code muốn chạy cả hai môi trường.
- Ngược lại `src/tools/truncate.ts` dùng `Buffer.byteLength` trần (4 chỗ) → chỉ chạy được nếu bundler có polyfill.

## D. Node-only backend còn thiếu trong TODO cũ

| File | Dùng gì | Ảnh hưởng Web |
|---|---|---|
| `session/session-manager.ts` (1253) | `node:crypto`, `fs/promises`, `path`; tree/hành vi phiên + JSONL | Logic tree/search/branch **shareable**, persistence phải abstract |
| `runtime/resource-loader.ts`, `skills.ts`, `prompt-templates.ts`, `keybindings.ts` | `fs`, `path`, `homedir()` | Autocomplete, system prompt, bảng `/settings`, theme — **TODO cũ không nhắc** |
| `runtime/footer-data-provider.ts` | `spawnSync` (git) + `fs` | `App.tsx` import trực tiếp → Ink view đã phụ thuộc Node module |
| `llm/index.ts`, `llm/env-api-keys.ts`, `llm/api-registry.ts` | `fs` (đọc `auth.json`/`secrets.json`/`models.json`), `process.env` | Web cần nguồn key riêng |
| `runtime/diagnostics.ts`, `output-guard.ts`, `package-manager.ts`, `truncate.ts` | `os`, `fs`, `path` | Ít quan trọng hơn |
| `extensions/loader.ts`, `cli/*`, `utils/{clipboard,child-process,paths,shell,timings,image-convert}.ts` | `fs`, `child_process`, `os` | Tooling phụ trợ |
| `config.ts`, `migrations.ts`, `main.ts` | `fs`, `path`, `homedir()` | CLI-only |

## E. Vấn đề khác phát hiện khi sục sạo

1. **`SessionSelector.tsx` (view Ink) chứa business logic + side-effect nguy hiểm**: line 215 `spawnSync("trash", ...)` **xóa session file**, line 271/397 logic lọc session theo `process.cwd()`. Đây là logic bị **mắc kẹt trong view** — nếu Web muốn dùng lại phải tách ra khỏi component.
2. **`theme.ts`**: lớp `Theme` **precompute** `fgAnsi`/`bgAnsi` (line 132-135) → không dùng được cho Web. Nhưng `colorToHex()` đã có sẵn trong `core/Colors.ts` → Web cần adapter trả hex/CSS, không phải viết lại bảng màu.
3. **`theme.ts` còn `loadBuiltinTheme`/`loadThemeFromFile` đọc fs** — Web phải embed theme JSON vào bundle.
4. **`llm/api-registry.ts` import SDK `openai`** — cần xem xét bundler cho browser.

## F. Kết luận: đề xuất cũ chuẩn tới đâu?

| Hạng mục trong TODO cũ | Verdict |
|---|---|
| Đặt logic chung ở `modes/interactive/` (không phải `src/shared/`) | ✅ **Chuẩn** |
| Ink = view TUI, Web = view Chrome `--app`, controller chung | ✅ **Chuẩn** |
| Login/auth logic không viết lại, chỉ viết lại UI form | ✅ **Chuẩn** |
| Tách types/controller-bridge/renderers khỏi `tui/ink/` | ✅ **Chuẩn** |
| Isolate Node-only side-effects trong controller (env/fs/platform) | ✅ **Chuẩn, nhưng THIẾU** `fs` cho `/export`, `/bug`, `clearCrashLog` (đã ghi ở phần trước) |
| `interactive-mode.ts` là file dư thừa | ✅ **Chuẩn** (đã chứng minh bằng `dist/`) |
| Tạo `auth/backend.ts` + `auth/storage.ts` mới | ❌ **Sai** — seam đã tồn tại, chỉ cần tái sử dụng |
| Bảng tỷ lệ "Session, LLM, agent runtime 100%" | ⚠️ **Đúng nhưng gây hiểu nhầm** — phải ghi rõ `src/tools/` là 0% |
| **Không nhắc gì tới tools** | ❌ **Thiếu nghiêm trọng** — xem mục A |
| Không nhắc resource-loader/skills/prompt-templates/keybindings | ❌ **Thiếu** — xem mục D |
| Không nhắc rủi ro bảo mật RCE khi Web gọi tool qua backend | ❌ **Thiếu** |
| Không nhắc `SessionSelector.tsx` nhét logic trong view | ❌ **Thiếu** |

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
| **`src/agent/` (5726 dòng)** | **~100%** | Chỉ `agent-loop.ts` dùng `node:crypto` |
| **`src/session/` logic** | **~100%** | `compaction`, `branch-summarization`, `convert-to-llm`, `model-resolver`, `agent-session-types` pure; `agent-session.ts` chỉ `randomUUID`; `session-manager.ts` logic shareable, persistence phải abstract |
| **`src/memory/` (1720 dòng)** | **100%** | Không import Node |
| `runtime/system-prompt.ts`, `slash-commands.ts`, `stream-utils.ts`, `telemetry.ts`, `settings-validator.ts` | 100% | Pure |
| Types (IndicatorState, OverlayRequest, TranscriptItem, SettingRow, MarkdownTransformer, ControllerStatus, ModalState, ToastItem) | 100% | `modes/interactive/types.ts` |
| controller-bridge (`InteractiveControllerLike`) | 100% | Pure type |
| MarkdownTransformer, createMarkdownTransform, mermaid | 100% | Pure fn (theme colors phải abstract) |
| **`components/tool-renderers.ts` + `tool-call-format.ts` + `diff.ts` + `visual-truncate.ts`** | **100%** | Pure, nhận theme qua tham số → Web tái dùng được |
| AuthStorage business logic | 100% | Seam `AuthStorageBackend` **đã có sẵn** trong `session/auth-storage.ts` |
| SettingsManager business logic | 100% | Seam `SettingsStorage` **đã có sẵn** trong `runtime/settings-manager.ts` |
| ModelRegistry.hasConfiguredAuth / getApiKeyAndHeaders | 100% | Sau khi abstract `process.env` |
| `utils/context-usage.ts` | 100% | Đã thuần sẵn |
| **`src/tools/` (2288 dòng) — read/write/edit/bash/ls/grep/find** | **0%** | **Toàn bộ Node-only.** Web cần kiến trúc riêng — xem mục A |
| `runtime/resource-loader.ts`, `skills.ts`, `prompt-templates.ts`, `keybindings.ts` | 0% backend | Logic discovery shareable, I/O phải abstract |
| `runtime/footer-data-provider.ts` | 0% backend | Interface `FooterDataProvider` đã có |
| `llm/index.ts`, `llm/env-api-keys.ts`, `llm/api-registry.ts` | 0% backend | Đọc `auth.json`/`secrets.json`/`models.json` + `process.env` |
| UI components (React/Ink) | 0% | Ink vs React DOM |
| Terminal framework (`core/`) | 0% | Chỉ chạy Node |
| Theme ANSI implementation (`Theme.fgAnsi/bgAnsi`) | 0% | Web dùng `colorToHex()` → CSS |

**Tổng business logic thuần: ~90%.**
**Tổng hệ thống chạy được end-to-end cho Web: KHÔNG THỂ NÓI TRƯỚC** — phụ thuộc hoàn toàn vào phương án xử lý `src/tools/` (mục A). Nếu chọn thin-client + backend Node sẵn có thì tỷ lệ tái dùng cao nhất; nếu chọn browser-native tools thì phải viết mới ~2288 dòng tương đương.

---

## ROADMAP CHI TIẾT

### 🔴 BƯỚC BLOCKER — Quyết định kiến trúc TOOLS trước khi code bất cứ thứ gì

Không có bước này, mọi việc còn lại có thể vô nghĩa. Xem mục A.

- [ ] **Chọn 1 trong 3 phương án** cho `src/tools/` trong Web mode:
  - (1) **Thin client + backend Node** — Web chỉ là UI, tool chạy qua HTTP/WS. Tái dùng `src/modes/http/http-server.ts` đã có. Rẻ nhất.
  - (2) **Browser-native tools** — File System Access API / OPFS cho read/write/edit/ls; bash/grep/find tự cài trong browser.
  - (3) **Hybrid**
- [ ] Nếu chọn (1): **thiết kế auth cho kênh Web↔backend** (mặc định không có, và `/prompt` = RCE — xem cảnh báo `http-server.ts:58-68`)
- [ ] Ghi quyết định + lý do vào file này trước khi sang Bước 0
- [ ] Nếu chọn (2): lập danh sách tool nào thay thế được, tool nào phải giới hạn/bo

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

### Bước 2: Abstract backend — **tái dùng seam đã có, KHÔNG tạo song song** (2-3 giờ)
- [ ] **KHÔNG tạo** `auth/backend.ts`. `AuthStorageBackend` đã có ở `session/auth-storage.ts:37`; `AuthStorage.fromStorage()`/`inMemory()` đã có. Web chỉ viết `BrowserAuthStorageBackend` impl interface đó.
- [ ] **KHÔNG tạo** settings backend interface. `SettingsStorage` đã có ở `runtime/settings-manager.ts:156`; `SettingsManager.fromStorage()`/`inMemory()` đã có.
- [ ] Tạo `modes/interactive/utils/env.ts` — interface EnvReader
- [ ] Sửa `session/model-registry.ts`: abstract `process.env` qua EnvReader (3 chỗ: line 102, 159)
- [ ] Tạo `modes/interactive/utils/fs.ts` — interface FileSystem (read/write/exists/mkdir) cho `/export`, `/bug`, `/changelog`, `clearCrashLog`, `shareSession`
- [ ] Abstract `session/session-manager.ts`: tách persistence (JSONL/fs) khỏi logic tree/branch/search
- [ ] Abstract `runtime/resource-loader.ts` + `skills.ts` + `prompt-templates.ts` + `keybindings.ts`: tách phần quét `fs` khỏi logic parse/merge
- [ ] `runtime/footer-data-provider.ts`: dùng interface `FooterDataProvider` đã có, Web impl riêng (không `spawnSync` git)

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
5. ~~`src/modes/interactive/auth/backend.ts`~~ — **BỎ**: seam `AuthStorageBackend` đã có trong `session/auth-storage.ts`
6. ~~`src/modes/interactive/auth/storage.ts`~~ — **BỎ**: dùng `AuthStorage` tại chỗ, Web chỉ impl backend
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
18. `src/web/auth/browser-auth-backend.ts` — impl `AuthStorageBackend` (chrome.storage/IndexedDB)
19. `src/web/settings/browser-settings-storage.ts` — impl `SettingsStorage`
20. `src/web/footer/browser-footer-provider.ts` — impl `FooterDataProvider` (không spawnSync git)
21. `src/web/tools/*` hoặc `src/tools/browser/*` — **chỉ tạo nếu chọn phương án (2)/(3)** ở Bước BLOCKER
22. Config bundler cho web (`vite.config.ts` hoặc cấu hình `tsup`)

## FILES CẦN SỬA

1. `src/main.ts` — thêm nhánh `--web`
2. `src/modes/interactive/interactive-controller.ts` — sửa import, xóa dead import, nhận adapter, sửa 3 inline Terminal annotation
3. `src/runtime/agent-session-interfaces.ts` — sửa import MarkdownTransformer
4. `src/session/model-registry.ts` — abstract `process.env` (3 chỗ)
5. `src/session/session-manager.ts` — tách persistence khỏi logic
6. `src/runtime/resource-loader.ts`, `skills.ts`, `prompt-templates.ts`, `keybindings.ts` — tách I/O khỏi logic
7. `src/session/session-share.ts` — sửa `require()` → ESM import (lỗi sẵn có)
8. `src/tui/ink/components/SessionSelector.tsx` — **tách logic** (tree flatten, lọc theo cwd) + `spawnSync("trash")` ra khỏi view
9. `src/tui/ink/App.tsx` — bỏ import trực tiếp `footer-data-provider` (Node-only), đi qua seam
10. `src/tui/ink/controller-bridge.ts` — re-export từ `modes/interactive/controller-bridge.ts`
11. `src/tui/ink/theme/theme.ts` — tách phần resolve màu (dùng `colorToHex`) khỏi phần sinh ANSI
12. `src/tui/ink/test-setup.ts` — cân nhắc tách ra chỗ trung tính nếu Web test dùng chung
13. `vitest.config.ts` — quyết định exclude `src/web/**`
14. `package.json` — thêm script build/run web

## KHÔNG ĐỤNG TỚI

- `src/modes/interactive/interactive-mode.ts` — file dư thừa, không refactor, không xóa tự ý; chờ owner quyết định. **Cấm tạo barrel `index.ts` export file này** (sẽ kéo `tui/ink/core/` vào Web bundle)

## KIỂM TRA SAU MỖI BƯỚC
- [ ] `npm test` — tất cả test pass (6 test controller + app-integration + toàn bộ suite)
- [ ] `npm run build` — không lỗi TypeScript
- [ ] `picro` (mặc định) — chạy Ink TUI bình thường
- [ ] `picro --web` — chạy Web, mở Chrome `--app`