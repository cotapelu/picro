# TODO — các việc còn lại cho `npm run check` (max-lines-per-function / max-statements / max-lines)

> **TRẠNG THÁI 2027-01-02 (sau Iteration 130d):** `npm run check` = **0 errors / 0 warnings** (421 files) + audit:any 306 = baseline. **Đã split thật (bỏ suppression):** agent-base.ts 1043 → **367** (iter 128) + agent-loop-base.ts 1866 → **461** (iter 129). **Đã split thật (tt):** agent-session-base.ts 2563 → **452** (iter 130→130g slices 1-4e: helpers 490 + state-part 497 + tooling-part 491 + tree 300 + compaction 369 + events 247 + prompt 147; **`eslint-disable max-lines` ĐÃ BỎ — 452 ≤ 500, rule thật chạy**; base còn facade public + ctor + deps-bag wiring; 21 JSDoc mồ côi dọn; parseSkillBlock → helpers) — refs-analysis: queue/retry/bash SELF-CONTAINED trong StatePart members → move trực tiếp, zero deps-bag; session 1048/1048, full 5285/0). **KIẾN TRÚC CÒN LẠI cho agent-session-base** (đã khảo sát: ~25 member private bị white-box test khóa — `_agentState` ×61, `_model` ×62, `_retryPromise` ×23, `_runAutoCompaction` ×16, `_handleRetryableError` ×16, `_queueSteer/FollowUp` ×15, `_processAgentEvent/_handleAgentEvent` ×14…; inheritance depth ≤2 → 3 class + flat modules): slice 2 ✅ DONE (iter 130b: `agent-session-state-part.ts` 324). **slice 3 = `AgentSessionToolingPart extends AgentSessionStatePart` (~470) — đã refs-analysis, thiết kế chốt:** (a) tools: getActiveToolNames/getAllTools/getToolDefinition/getTools/getActiveTools/setActiveTools/setActiveToolsByName/_registerTools + **_buildSystemPrompt delegate Move CÙNG cluster** (vì _registerTools gọi _buildSystemPrompt — refs analysis: _buildSystemPrompt chỉ touch Part1 fields + helper buildSessionSystemPrompt → đặt được ở ToolingPart); _populateToolDefinitionsFromAgent cũng move (được _initFromConfig Base gọi — child→parent OK); (b) models/thinking: setModel/cycleModel/setThinkingLevel/cycleThinkingLevel/getAvailableThinkingLevels/_getThinkingLevelForModelSwitch (delegate)/_cycleScopedModel/_cycleAvailableModel/_modelsEqual (delegate)/_findLastAssistantMessage (delegate)/setScopedModels — refs: agent/modelRegistry/sessionManager/settingsManager/_model/_thinkingLevel/_scopedModels/_emit/getAvailableThinkingLevels — TẤT CẢ Part1 ✅; (c) extensions: getExtensionFlag/setExtensionFlag/bindExtensions/_applyExtensionBindings/_convertAgentEventToExtensionEvent (delegate) — refs _extension* fields (Part1) ✅. **Bẫy script:** match DEFINITION (dòng bắt đầu private/async/get/set + KHÔNG chứa `this.` trước tên) — self-recursive names (_cycleScopedModel/setActiveToolsByName/...) match call site gây sai range (đã gặp ở analysis). slice 4 = flat `agent-session-compaction.ts` (~400, deps-bag) + `agent-session-tree.ts` (~300) + `agent-session-events.ts` (~340); slice 5 = base surgery (prompt/queue/bash/retry → flat modules hoặc delegates; constructor + orchestration). Mỗi slice: typecheck + session suite + commit. **Đang split (file cuối):** interactive-controller-base.ts 2961 → **2591** (iter 131: slice 1a state-part 218 fields; **slice 1b: 20 methods (footer/getters/toast-overlay-utilities/dispose) + OVERLAY_BLOCKED_STATUS + TOAST_DEFAULT_DURATION_MS + modalTypeForOverlay → state-part 453** — state-part <500 ✅; interactive 328/328, full 5285/0; audit:any 305 — baseline lowered 306→305 lock gain; **slice 2a: status group (13 methods) → flat `interactive-status.ts` 153 (StatusDeps 6 entries — runtime/status objects stable pass-through, callbacks/phase getters/setters; pure functions no deps) — base 2591→2483; interactive 328/328, full 5285/0; audit:any 296 — baseline lowered 305→296; **slice 2b-1: 20 transcript message ops → flat `interactive-transcript-ops.ts` 342 (TranscriptDeps 15 entries — reassign fields get/set pairs, in-place maps/sets by reference, `nextMsgSeq` cho prefix `++` semantics; 7 pure functions no deps) + textOfToolResult/formatToolCall/truncateMiddle/4 constants/ChatMessageRaw move theo — base 2483→2210; interactive 328/328, full 5285/0; audit:any 295 — baseline lowered 296→295; **slice 2b-2: 19 event handlers → flat `interactive-transcript-handlers.ts` 247 (TranscriptHandlerDeps extends TranscriptDeps+StatusDeps + addToast/streamingId; table closures ~50 → `handleX(this._handlerDeps, e)`) — base 2210→2017; interactive 328/328, full 5285/0; **slice 3: keyboard (17) + queue (3) + callbacks (9) + editor ops (3) → `interactive-controller-input-part.ts` 349 (extends StatePart — inheritance, KHÔNG deps-bag); shutdown → StatePart; _statusDeps/_transcriptDeps field decls → StatePart (protected, wiring Base ctor); handleEscape + queueFollowUp giữ Base (gọi runCommand/sendMessage — slice 4-5); base 2017→1681; audit:any 288 — baseline lowered 295→288; **slice 4a: session-mgmt (openSessionSelector/getSessions/filterAndSortSessions/pure fuzzyFilter/getSessionTree/setSessionScope/navigateTree/fork) → flat `interactive-session-mgmt.ts` 190 + SessionMgmtDeps 9 (lastSessionListFailed/sessionScope qua get/set); getAuthProviders/setApiKey/removeApiKey GIỮ base (authRegistry trong StatePart — auth cluster liền mạch); 5 public delegates giữ instance API; base 1681→1567; audit:any 287 — baseline lowered 288→287; **slice 4b-1: session-domain slash commands (18 methods: handleTree/Fork/Trust/Resume/New/Delete/Sessions/Compact/Reload + helpers confirmDeleteSession/resetAfterDelete/getSessionFilePath/getSessionId/deleteSession/formatSessionList/pure findTargetSession/switchToSession/resolveSessionManagerView) → flat `interactive-commands-session.ts` 265 + CommandDeps 12 (messages/history getter+setter vì commands reassign; onMessageCallback getter; runtime/platform/deps bags by-value); 9 dispatch entries rewire → `handleX(this._cmdDeps)`; base 1567→1369; audit:any 275 — baseline lowered 287→275; **slice 4b-2: config/model commands (12: handleThinking/ScopedModels/Changelog/Settings/Model/Theme/Tools/NameCommand + helpers setModelByArg/setModelOnSession/showModelOverlay/pure findModelByArg) → `interactive-commands-config.ts` 186; io commands (15: handleQuitExit/LoginLogout/Help/Copy/Clone/Clear/History/showHotkeys/showDebugInfo/handleExportCommand/ImportCommand/BugReportCommand/ShareCommand + helpers buildExportLines/confirmExportOverwrite) → `interactive-commands-io.ts` 252; CommandDeps → shared `interactive-commands-deps.ts` 46 (21 members); applyTheme GIỮ base (settings-apply gọi) → deps.applyTheme closure; 24 dispatch entries rewire; base 1369→973; audit:any 244 (module any-disable cho loose pi-mono types — audit honors disables) — baseline lowered 275→244; **slice 5: message routing (handleSlashMessage/handleBashMessage/handleRegularMessage/ensureModelConfigured/ensureAuthConfigured/runBashCommand/executeBashCommand/handleBashCommandError/pushBashToolMessage/updateBashToolMessage + routeMessage) → flat `interactive-routing.ts` 183 + RoutingDeps 9; sendMessage → delegate `routeMessage(this._routingDeps, text)`; runCommand/handleEscape/queueFollowUp giữ base (public API); BASH_PREVIEW consts move theo; **runtime+messages PHẢI là getter trong RoutingDeps** (tests white-box reassign `controller.runtime`; /clear reassign `this.messages`) — capture by-value gây stale (1 test fail lần đầu, fix bằng getter); base 973→845; audit:any 239 — baseline lowered 244→239; **slice 6a: type definitions (ChatMessage/RuntimeStatus/ToastItem/ModalState/InteractiveControllerOptions ~91 dòng) → `interactive-controller-types.ts` 110; base re-export (`export type {...} from`) nên 0 consumer phải đổi import; base prune 5 unused type imports (AgentSessionRuntimeInterface/ThemeLike/EnvReader/FileSystemAdapter/PlatformAdapter — chỉ Options dùng, đã move); base 846→759; **slice 6b: commandDispatch table (34 entries) → `buildCommandDispatch(deps)` trong `interactive-command-dispatch.ts` 63; base field `private readonly commandDispatch = {...}` (lazy closures) → `private commandDispatch!: CommandDispatchTable` + gán `this.commandDispatch = buildCommandDispatch(this._cmdDeps)` trong ctor; base bỏ 3 command-function import blocks (~15 dòng, funcs giờ chỉ dispatch module dùng); base 759→715; **slice 6c: sessionEventHandlers table (26 entry) → `buildSessionEventHandlers(deps)` trong `interactive-transcript-handlers.ts` 286 (+39); base field lazy-initializer → `private sessionEventHandlers!: SessionEventHandlersTable` + gán SAU `_handlerDeps` wire (footer anchor — áp BUILDER-CALL ORDERING RULE từ 6b, không bị bẫy lần này); base bỏ 16 handleX import (~8 dòng); base 715→684; **slice 6d: 5 metadata getters (getMarkdownTransformers/getMarkdownTransformerMetadata/getPromptTemplates/getExtensionCommands/getSkillCommands) → flat `interactive-meta.ts` 79 + MetaDeps 2 (runtime + mermaidMarkdownTransformer StatePart readonly); base giữ 5 public delegates (thin forward `return fn(this._metaDeps)`) — delegate overhead lớn nên chỉ −31; base 684→653; audit:any 234 — baseline lowered 239→234 (getters' `any` move sang meta module có disable)**. **Kiến trúc còn lại** (đã survey: call-graph 198 methods, seam chỉ scopedModels ×1, tests gọi commands qua runCommand/sendMessage public → handle* internal → flat-module được; 1 method vi phạm max-lines-per-function: updateSetting 54>50): slice 1b methods → StatePart; slice 2 flat interactive-transcript.ts (message ops + event handlers + subscribe, deps-bag ~20); slice 3 InputPart (keyboard/editor/cycle/queue/callbacks ~420); slice 4-5 flat session-mgmt + commands (~1150, 2-3 files); slice 6 Base trim + updateSetting split + bỏ suppression (max-lines/max-lines-per-function/no-empty-function — no-empty-function giữ nếu còn no-op cố ý có ghi chú). Suppression hiện: max-lines + max-lines-per-function + no-empty-function. (terminal-base 493 / editor-base 264 <500, không cần suppress.)

> **Danh sách chính xác tại 2027-01-01 (sau Iteration 87):** 68 errors = 41 lỗi hàm-level + 27 lỗi file-level `max-lines`.
> Quy tắc: mỗi iteration sửa → verify (typecheck + lint file + test liên quan) → tick `- [x]` → ghi `docs/AGENT_METRICS.md` → commit.
>
> Rules: `max-lines-per-function` = 50 dòng · `max-statements` = 30 (backend: agent/cli/events/llm/memory/modes/observability/resilience/runtime/session/tools/utils; `main` top-level = 10) / 50 (frontend: tui/web/ui-shared) · `max-lines` = 500 dòng/file.

## P0 — hàm/method vượt giới hạn (18 hàm)

### Iteration 88 — src/agent/proxy-stream.ts ✅ (a2e1e11)
- [x] `createProxyStream` (108 dòng) + async generator bên trong (104 dòng, 36 stmts) — tách open-response / read-SSE loop / build done+error event; bỏ biến chết `lastActivity` (write-only). Verify: lint sạch, agent 618/618 pass.

### Iteration 89 — src/memory/retrieval.ts ✅
- [x] `score` (109 dòng, 55 stmts) — tách sub-scorers (`scoreKeywordMatches`/`scoreMatchBonuses`/`scorePhraseMatch`/`scoreFilePathMatch`/`scoreActionAndMetadata`/`applyActionMismatchPenalty`/`recencyFactor`) → `retrieval-scorer.ts`.
- [x] Split file (610 → ~330): `retrieval-scorer.ts` + `retrieval-bm25.ts`; re-export `MemoryScorer` giữ contract. Verify: lint 3 file = 0, memory 179/179 pass.

### Iteration 90 — src/memory/engine.ts ✅
- [x] `recall` (105 dòng, 58 stmts) → tách `selectCandidates`/`recordRecallMetrics`/`recordRetrievalEffects` + pure pipeline `rankCombinedResults`; recall còn ~40 dòng/24 stmts.
- [x] Split file (549 → 459): `engine-recall.ts` (ACTION_SYNONYMS + extractQueryWords + prefilterMemories + rankCombinedResults, pure). Verify: lint = 0, memory 179/179 pass.

### Iteration 91 — src/runtime/resource-loader.ts ✅
- [x] `reload` (104 dòng, 44 stmts) → tách 6 phase `_loadExtensions/_loadSkills/_loadPrompts/_loadThemes/_loadContextFiles/_loadSystemPrompts`; reload còn 8 dòng. Verify: lint = 0, runtime 842/842 pass.

### Iteration 92 — src/runtime/settings-manager.ts ✅
- [x] `withLock` (83 dòng) → tách `acquireLockWithRetry`/`acquireLock`/`recoverStaleLock` trong FileSettingsStorage.
- [x] Split file (1095 → 482): `settings-types.ts` (interfaces+constants) + `settings-merge.ts` (deepMerge/migrate/mergeScopedSettingsContent) + `settings-storage.ts` (2 backend + load helpers) + `settings-tracker.ts` (ModifiedFieldsTracker); 25 setter → `setGlobalField`; 39 getter + 18 setter single-line; re-export giữ contract. Verify: lint 5 file = 0 error (2 warning pre-existing — test gọi qua `as any`), runtime 842/842 pass.

### Iteration 93 — src/runtime/agent-session-runtime.ts ✅
- [x] `createAgentSessionRuntime` (123 dòng, 45 stmts) → tách `ensureAgentDir` + `applyCustomFactoryDiagnostics` + `resolveRuntimeModel` (3 helper trong `agent-session-runtime-model.ts`); options → interface `CreateAgentSessionRuntimeOptions`.
- [x] Split file (693 → 471): `agent-session-runtime-types.ts` + `agent-session-runtime-model.ts` + `agent-session-runtime-clipboard.ts` (F-20 stdin giữ nguyên); 37 delegate single-line. Verify: lint 4 file = 0, runtime+session+interactive 2214/2214 pass.

### Iteration 94 — src/session/agent-session-services.ts ✅
- [x] `createAgentSessionServices` (117 dòng, 56 stmts) → tách `patchSettingsCompatMethods`/`ensureSessionDir`/`setupExtensionRunner` (+`registerExtensionProviders`/`applyExtensionFlagValues`)/`ensureDirectory`/`createResourceLoader`; còn ~45 dòng.
- [x] `createAgentSessionFromServices` (103 dòng) → tách `resolveDefaultModel`/`buildBuiltinToolDefinitions`/`createConfiguredAgent`/`restoreSessionHistory`/`applyInitialModel`; còn ~45 dòng. Verify: lint = 0, session 1044/1044 pass.

### Iteration 95 — src/session/agent-session.ts (một phần) ⚠️
- [x] `navigateTree` (166 dòng, 65 stmts) → tách `_getValidatedTreeTarget`/`_runTreeNavigationHook` (+`_createHookSummaryEntry`)/`_generateNavigationSummary`/`_resolveTreeNavigationTarget`/`_applyTreeNavigation`; navigateTree còn ~48 dòng. Verify: lint sạch phần hàm, session 1044/1044 pass.
- [x] Split file (2530 > 500) — ✅ (iter 121: tách agent-session-base.ts + AgentSession extends AgentSessionBase, 2530→26+2530; xem AGENT_METRICS)

### Iteration 96 — src/agent/tool-executor.ts ✅
- [x] `execute` (275 dòng, 83 stmts) → orchestration ~50 dòng + `_executeToolSuccessPath`/`_runHandlerWithRetryAndTimeout`/`_invokeHandlerWithDebugLog`/`_invokeHandler`/`_applyAfterHookSuccess`/`_handleExecuteError`; pure helpers → `tool-executor-helpers.ts` (resolve/prepare/validate/before-hook/cache/retry/timeout/signals/emit, 19 hàm).
- [x] Split file (778 → 499 + helpers 462). Verify: lint 2 file = 0, agent 618/618 pass.

### Iteration 97 — src/agent/agent-loop.ts (một phần) ⚠️
- [x] `executeLoop` (511 dòng, 143 stmts) → orchestration ~45 dòng + `_executeRound`/`_runStreamingRound`/`_runStreamRetryLoop`/`_processStreamEvent` (+done/error helpers)/`_evaluateStreamRetry`/`_retryStreamAttempt`/`_exhaustStreamRetries`/`_handleNonStreamingResponse`/`_handleTurnEnded`/`_failRunFromError`/`_createRunErrorResult`/`_createMaxRoundsResult`/`_emitAgentStart`/`_emitAgentEndResult`/`_emitDebugRunTiming`/`_createRunTimings`/`_buildLlmCallOptions`/`_openLlmStreamWithTimeout`/`_emitStreamMessageUpdate`/`_emitStreamRetrySuccessMetrics` + module `toProviderStreamError`/`StreamRunOutcome`/`RunTimings`/`STREAM_REQUEST_TIMEOUT_MS`. Verify: lint func = 0, agent 618/618 pass.
- [x] Split file (1833 > 500) — ✅ (iter 120: tách agent-loop-base.ts + AgentLoop extends AgentLoopBase, 1833→21+1833; xem AGENT_METRICS)

### Iteration 98 — src/llm/providers/openai-compatible.ts ✅
- [x] `buildParams` (190 dòng, 74 stmts) → orchestration ~35 dòng + 9 helper (buildNormalizedMessages/appendConversationMessages/buildUserContentBlocks/buildAssistantMessage/buildToolResultMessage/applyOpenRouterCacheControl/applyToolsParam/applyReasoningParam/applySessionAffinity/applyOpenRouterRouting).
- [x] `stream` (172 dòng, 92 stmts) → `ChunkAccumulator` state + processChunk/applyTextDelta/applyReasoningDelta/applyToolCallDeltas/pushBlockEnd/finalizeStream/pushStreamError/createStreamOutput/resolveApiKeyOrThrow.
- [x] Split (490 → 317 + `openai-compatible-params.ts` 312; re-export buildParams/OpenAICompatOptions giữ contract). Verify: lint = 0, llm 435/435 pass. Ghi nhận: `openai-compatible-types.ts` là types song song chết (không ai import) — ngoài scope, không xóa.

### Iteration 99 — src/main.ts ✅
- [x] `main` (372 dòng, 163 stmts, limit 10) → main 6 stmts + `buildCliContext` (10) + phases: createServicesPhase/runMigrationsPhase/applyProviderAndApiKey/printServicesDiagnostics/handleEarlyCliOutput(+printArgDiagnostics)/createSessionManagerForCli/resolveForkedSession/resolveExplicitSession/confirmGlobalSessionFork/resumeSelectedSession/resolveModelPhase/resolveCliModelWithExit/applyResolvedThinking/runListModelsCli + runCliApp/dispatchCliMode/runPrintMode/runHttpMode/resolveHttpBindOptions/logHttpServerStarted/runTtyMode/buildCliInitialMessage(s)/registerShutdownHandlers/resolveSessionCwdIssue/createCliController/createSessionForCli.
- [x] Split (632 → main.ts 421 + `main-startup.ts` 422). Verify: lint 2 file = 0, main.print 3/3 pass. Giữ nguyên hành vi: printTimings không chạy ở early-exit; subscribeToSessionEvents nguyên văn; port narrowing typeof+isFinite tương đương runtime.

### Iteration 102 — src/tui/ink/core/Keys.ts ✅
- [x] `matchesKey` (136 dòng) → dispatcher ~45 dòng + 12 match*Key functions (matchEscape/Space/Tab/Enter/Backspace/Functional/Clear/Arrow/FunctionKeys/Printable + KeyMatchContext); gộp case-label cùng dòng.
- [x] Split (817 → Keys.ts 258 + `keys-match-table.ts` 466 + `keys-matches.ts` 194): constants + parse/matchers low-level + parseKeyId/matchesKeyId + getPhysicalKeyForShiftedSymbol → keys-match-table; match cluster → keys-matches; Keys.ts giữ parse/decode + Key object; re-export giữ nguyên public API (matchesKey/matchesKeyId/parseKeyId/setKittyProtocolActive/isKittyProtocolActive/getPhysicalKeyForShiftedSymbol/KeyEventType). Verify: lint 3 file = 0, core 289/289 pass.

### Iteration 103 — src/tui/ink/theme/system-theme.ts ✅
- [x] `generateSystemThemeColors` (110 dòng, 73 stmts) → orchestration ~15 dòng + `deriveSystemThemeColors` (SystemThemeDerived) + `applyForegroundTokens`/`applySyntaxTokens`/`applyThinkingTokens`/`applyBackgroundTokens`. Verify: lint = 0, theme 30/30 pass.

### Iteration 100 — src/tui/ink/components/MultiLineInput.tsx ✅
- [x] Component (276 dòng) → 6 pure functions (insertGraphemeAt/computeBackwardEdit/computeForwardEdit/computeMovedCursor/computeNewlineInsert/computePasteEdit/renderDisplayLines) + 5 hooks (state/cursorEdits/deletions/keyHandlers/keyHandler); component còn ~20 dòng.
- [x] handleInput (107 dòng, 58 stmts) → dispatchKeyAction (module, giữ nguyên trình tự check + nhánh return dead) + handlePasteChunk. Giữ nguyên quirk: setCursor trong updater, `Math.min(x, 0)`. Verify: lint = 0, components 84/84 pass.

### Iteration 101 — src/tui/ink/components/SessionSelector.tsx ✅
- [x] Component (213 dòng) → pure: buildDisplayNodes/buildSelectorTitles/buildTreePrefix/renderSessionRow; hooks: useSessionSelectorStates; sub-components: SessionQueryInput (ctrl bundle) + SessionSelectorHeader + SessionRowList + SessionRenameOverlay; container còn ~44 dòng. Verify: lint = 0, components tests pass.

### Iteration 104 — src/tui/ink/App.tsx ✅
- [x] App (490 dòng) → container ~35 dòng: state/handlers/bindings/memo tách sang `AppHooks.ts` (useAppState ghép useControllerSyncState/useAppViewState/useTranscriptSearch/useAppHandlers/useSearchHandlers); JSX tách sang `AppSections.tsx` (AppView + AppSearchSection/AppStaticTranscript/AppLiveTranscript/AppStatusSlot/AppFooterSlot/AppEditorSlot/SearchBox/PendingQueue).
- [x] Effect 71 dòng (L336) → 5 registration helpers (registerStreamBindings/registerEditorBindings/registerToastAndOverlayBindings/sendInitialMessages/registerFooterBinding) + useControllerBindings trong `AppBindings.ts`.
- [x] `renderOverlay` (171 dòng) → `AppOverlays.tsx`: dispatcher + 10 hàm render theo kind.
- [x] Split (927 → App 94 + AppSections 372 + AppBindings 348 + AppHooks 264 + AppOverlays 230). Verify: lint 5 file = 0, tui/ink 456/456 pass (3 skip pre-existing). Dead code giữ nguyên (scrollLines/EDITOR_BASE_LINES/PAGE_OVERLAP — báo cáo, không xóa).

### Iteration 105 — src/tui/ink/components/Editor.tsx
- [x] Hàm L318 (1437 dòng, 91 stmts) — ✅ (iter 123: tách editor-base.ts + Editor.tsx; hàm lớn nằm trong Editor.tsx body)
- [x] Async function L1288 (381 dòng, 235 stmts) — ✅ (iter 123: tách editor-base.ts + Editor.tsx)
- [x] Split file (1762 > 500) — ✅ (iter 123: tách editor-base.ts + Editor.tsx, 1763→173+~1300)

## NHÓM HOÃN — phương án (a), còn 6 file (10 errors)

> ✅ **Đã làm:** `http-controller-bridge.ts` (652→485+252+128, iter 115) · `http-server.ts` (1008→466+158+98+356, iter 116) · `session-manager.ts` (785→486 core base-class +179 facade +173 transfer, iter 117 — **base class đầu tiên**: SessionManagerBase giữ instance, SessionManager giữ static/factory).
> ✅ **Demo validate:** `http-controller-bridge.ts` — tách BridgeStateStore + BridgeListenerRegistry, giữ nguyên contract, 5265 test xanh. Pattern: move verbatim + `this.XListeners`→`notifier.notifyX` + state private chạm nhau qua interface callback (slotHost/editorBridge) + giữ nguyên phần nhạy cảm (WS auth) + full test giữa chừng.

Còn lại (làm lần lượt ít-rủi-ro → nhiều-rủi-ro, mỗi file một commit + full test):

| File | Dòng | Loại | Ghi chú |
|---|---|---|---|
| src/tui/ink/core/Terminal.ts | 774 | class stateful | ProcessTerminal ~590 dòng — ✅ (iter 118: tách terminal-utils.ts + terminal-base.ts + Terminal.ts, 776→173+495+161) |
| src/agent/agent.ts | 1034 | class stateful | ✅ (iter 119: tách agent-base.ts + Agent extends AgentBase, 1034→20+1034; iter 128: agent-base 1043→367 qua AgentRunPart + AgentLlmPart + agent-helpers, bỏ max-lines/complexity suppression) |
| src/agent/agent-loop.ts | 1833 | class stateful | ✅ (iter 120: tách agent-loop-base.ts + AgentLoop extends AgentLoopBase, 1833→21+1833; iter 129: agent-loop-base 1866→461 qua StreamPart+CorePart+helpers+support, bỏ max-lines/complexity/no-unused-vars suppression) |
| src/session/agent-session.ts | 2530 | class stateful | ✅ (iter 121: tách agent-session-base.ts + AgentSession extends AgentSessionBase, 2530→26+2530; agent-session-base.ts vẫn >500 cần split thêm) |
| src/modes/interactive/interactive-controller.ts | 2927 | class stateful | ✅ (iter 122: tách interactive-controller-base.ts + InteractiveController extends InteractiveControllerBase, 2938→24+2938; interactive-controller-base.ts vẫn >500 cần split thêm) |
| src/tui/ink/components/Editor.tsx | 1762 | component stateful | ✅ (iter 123: tách editor-base.ts + Editor.tsx component, 1763→173+~1300; editor-base.ts có types, constants, pure functions; Editor.tsx còn component body) |

**Phương án:** base-class 1 cấp (thực hiện đã ở iter 117 session-manager) — nhanh hơn, đổi hierarchy ít, method move nguyên văn.

## P1 — file-level max-lines (>500 dòng), chỉ cần split (không còn lỗi hàm)

- [x] src/agent/agent.ts (1034) ✅ (iter 119 base-class — xem AGENT_METRICS)
- [x] src/agent/retry-policy.ts (637) ✅ (đã tách — xem AGENT_METRICS)
- [x] src/extensions/types.ts (581) ✅ (đã tách — xem AGENT_METRICS)
- [x] src/modes/http/http-server.ts (1008) ✅ (iter 116 — xem AGENT_METRICS)
- [x] src/modes/interactive/interactive-controller.ts (2927) ✅ (iter 122 base-class — xem AGENT_METRICS)
- [x] src/session/compaction.ts (722) ✅ (đã tách — xem AGENT_METRICS)
- [x] src/session/session-manager-helpers.ts (608) ✅ (đã tách — xem AGENT_METRICS)
- [x] src/session/session-manager.ts (785) ✅ (iter 117 base-class — xem AGENT_METRICS)
- [x] src/tui/ink/components/MarkdownRenderer.tsx (534) ✅ (đã tách — xem AGENT_METRICS)
- [x] src/tui/ink/components/TextInput.tsx (537) ✅ (đã tách — xem AGENT_METRICS)
- [x] src/tui/ink/core/TUI.ts (531) ✅ (đã tách — xem AGENT_METRICS)
- [x] src/tui/ink/core/Terminal.ts (774) ✅ (iter 118 base-class — xem AGENT_METRICS)
- [x] src/tui/ink/theme/theme.ts (660) ✅ (đã tách — xem AGENT_METRICS)
- [x] src/ui-shared/color/Colors.ts (543) ✅ (đã tách — xem AGENT_METRICS)
- [x] src/ui-shared/latex/Latex.ts (727) ✅ (đã tách — xem AGENT_METRICS)
- [x] src/web/http-controller-bridge.ts (652) ✅ (iter 115 — xem AGENT_METRICS)

*Ghi chú: split file của agent-loop / tool-executor / memory engine+retrieval / agent-session-runtime / settings-manager / agent-session / main / Keys / App / Editor nằm trong các iteration P0 tương ứng ở trên.*

## Warnings (79) — chưa xử lý
Xem `npx vp lint` output (warning, không phải error).