# CODE_MAP — Bản đồ đọc sâu picro (persistent)

> Mục đích: đọc có hệ thống từng module, ghi lại kiến trúc + hành vi + điểm rủi ro
> để kiến thức sống sót qua nhiều lượt hội thoại (chống context rot).
> Cập nhật liên tục trong quá trình deep-read.

## Trạng thái đọc

| Module | LOC (non-test) | File chính | Đã đọc | Ghi chú |
|--------|----------------|-----------|--------|---------|
| agent/ | ~10k | agent-loop-base, agent-base, tool-executor | ⏳ | tim hệ thống |
| session/ | ~12k | agent-session-base, session-manager-core | ⏳ | |
| llm/ | ~10k (+7.5k generated) | providers/openai-compatible | ⏳ | |
| runtime/ | ~7k | agent-session-runtime, settings-manager | ⏳ | |
| modes/ | ~7k | interactive/, http/ | ⏳ | |
| tui/ink/ | ~7k | components/, core/ | ⏳ | |
| ui-shared/ | ~5k | text/, latex/, tool-render/ | ⏳ | logic thuần |
| tools/ | ~3.6k | bash, read, write, edit, grep, find | ⏳ | |
| memory/ | ~4k | engine, retrieval | ⏳ | |
| extensions/ | ~2.7k | loader, runner, types | ⏳ | |
| events/ | ~2.5k | event-recorder | ⏳ | |
| web/ | ~1k | WebApp, http-controller-bridge | ⏳ | |
| utils/ | ~3.5k | shell, paths, clipboard | ⏳ | |
| resilience/ | ~0.9k | | ⏳ | |
| observability/ | ~0.7k | logger | ⏳ | |
| cli/ | ~0.9k | | ⏳ | |

## Notes theo module

### agent/ — AgentLoopBase (agent-loop-base.ts, 1859 dòng) — ĐÃ ĐỌC
- **Vai trò:** tim hệ thống — vòng lặp thực thi agent (run/stream/resume/resumeStream đều delegate vào `executeLoop` async generator).
- **Flow:** `_initializeExecution` (AbortController + combine signal, reset isCancelled để tránh stale-cancel bug) → `_prepareRound` (drain steering queue → declareToolChanges → buildLlmContext) → LLM call (complete/stream) → `_processRoundTurns` → có toolCalls thì `_processTurnWithTools`, không thì `_processTurnWithoutTools`.
- **Truncation handling (điểm hay):** `stopReason === "length"` hoặc stream cut early → `_resolveTurnTruncation` inject steering hint, cho phép tiếp tục tối đa `MAX_TRUNCATION_CONTINUATIONS=3` lần (chống vô hạn khi model chỉ suy nghĩ). Có emit event `truncated_continue`.
- **Guarded stop reasons:** `["length","error","aborted"]` — tool call mang theo response không kết thúc bình thường sẽ FAIL thay vì execute (args có thể truncated) — `_failTruncatedToolCallsIfAny`. Wording error tách `streamCutEarly` (transient) vs provider error thật.
- **Memory safeguards:** MAX_TOOL_TURNS=1000, MAX_TOOL_RESULTS=1000.
- **Retry:** dùng retry-policy (DEFAULT_MAX_RETRIES, isRetryableLLMError, retryDelayFor exp backoff, abortableSleep) + Prometheus retry metrics. STREAM_REQUEST_TIMEOUT_MS=60s.
- **Context build:** 3 đường — transformContext (legacy) / ContextBuilder (có tokenCount) / fallback legacy. `setContextBuilder` cho phép đổi khi setModel.
- **Hook:** `prepareNextTurn` (override reasoningLevel/model/context), `getFollowUpMessages`, `convertToLlm`.
- **State:** `AgentRuntimeState` có alias `messages = history` (backward compat, dùng `as any`).
- **Risks:** nhiều `as any` (34 chỗ) ở接缝 LLM message format; `emitter.emit(...).catch(()=>{})` fire-and-forget (chấp nhận được cho event UI); `_agentState` getter/setter trong session dùng `as any` nhiều.

### agent/ — AgentBase (agent-base.ts, 1040 dòng) — ĐÃ ĐỌC
- **Vai trò:** public API facade — orchestrate AgentLoop + ToolExecutor + ContextBuilder + queues. `Agent extends AgentBase`.
- **Init chain:** `_initToolExecutor` → `_registerProvidedTools` → `_initContextBuilder` → `_initStrategy` → `_initQueues` → `_initRunner`. `config.setModel` callback nối vào prepareNextTurn.
- **LLM providers:** `_llmComplete` (có `_callWithRetry` exp backoff) + `_llmStream` (KHÔNG retry trong — để agent-loop retry, tránh double-attempt; comment ghi rõ). `normalizeLLMResult` tolerate content string | block-array; ưu tiên explicit toolCalls nhưng fallback inline khi array rỗng (legacy providers).
- **Queues:** steering (inject turn kế) + followUp (chạy sau khi stop), map queueMode → drain-all/dequeue-one.
- **run/resume:** check `isRunning` → throw; track `_currentRunIdlePromise` cho `waitForIdle()`. `resume` drain steering→followUp, throw nếu không cóqueued.
- **setModel:** rebuild ContextBuilder từ model mới (contextWindow/maxTokens) + push vào runner → đổi 1M-window model thực sự enlarge window.
- **Legacy compat:** `setLLMProvider`/`setStreamProvider` (prompt joining simplistic), `resolveConfig` (protected, defaults KHÁC `_resolveConfig` — dormant, test khóa, chưa rõ bộ nào chuẩn nên không gộp).
- **Strategy:** react/simple/plan-solve/reflection/self-refine qua LoopStrategyFactory; default react (hoặc simple nếu sequential).
- **Risks:** `get transport()`/`get signal()` trả undefined/null (interactive-compat stub); `_convertToolsToLlm` dormant; nhiều `as any` khi map toolRegistry.

### agent/ — ToolExecutor (tool-executor.ts, 500 dòng) — ĐÃ ĐỌC
- **Vai trò:** điều phối thực thi tool — registration, timeout, cache, idempotency, before/after hooks.
- **execute flow:** resolveExecutableTool → prepareToolArguments → validateToolArgs → beforeToolCall hook → idempotency check → cache check → `_executeToolSuccessPath` (emit start → run handler with retry+timeout+combined-signal → normalize → after hook → cache/idempotency store → emit end).
- **Timeout aborts handler:** `handlerAbort` AbortController — reject promise thôi KHÔNG đủ (bash process orphan); combined signal (external abort OR timeout) truyền xuống handler context.
- **Retry/timeout order:** `callWithRetry(executeWithTimeout(invoke+debugLog))` — retry ngoài, timeout trong. Debug log chỉ khi `PICRO_DEBUG_TOOLS` (tránh bẩn TUI timeline).
- **Cache:** key = `name:args`, wrap `{result, expiryMs}` (TTL optional); `unregister` xoá cache của tool đó (tránh stale khi re-enable).
- **Idempotency:** `idempotencyStore` map key→result, chỉ khi LLM cung cấp `idempotencyKey`; dedup on retry.
- **executeAll:** parallel mặc định; force sequential nếu global strategy='sequential' HOẶC bất kỳ tool có `executionMode:'sequential'`.
- **onProgress:** handler.length>2 → wrapper emit progress event.
- **Risks:** `(updated as any).terminate` / `(result as any).result` khi apply after-hook; `register` ghi đè tool trùng (warn); cache/idempotency store KHÔNG cap size ở đây (cacheSize config có nhưng không enforce eviction trong file này — cần check helpers).

### agent/ — types.ts (contract, 344 dòng) — ĐÃ ĐỌC
- **Contract trung tâm:** Role, StopReason (`stop|length|toolUse|aborted|error|max_rounds`), ThinkingLevel, ContentBlock (Text/Image/Thinking/ToolCall), ConversationTurn (System/User/Assistant/Tool), ToolDefinition, ToolHandler, AgentRuntimeState, AgentRunResult.
- **`readOnly` tool flag:** cache CHỈ an toàn cho read-only tool; tool mutate phải invalidate cache sau chạy (default undefined = mutate ⇒ invalidate).
- **`terminate` hint:** early-stop chỉ khi MỌI tool result trong batch set true.
- **Hook types:** BeforeToolCall/AfterToolCall/ShouldStopAfterTurn/PrepareNextTurn (+Override: reasoningLevel/model/context).
- **`lastActualTokens`:** token provider thật report; 0/undefined ⇒ consumer fallback `lastTokenCount` (chars/4 estimate) thay vì hiện 0%.
- **🐛 Finding:** `interface AgentContext` khai báo TRÙNG 2 lần (messages/tools identical) — TS merge nên không lỗi, nhưng là duplicate nên dọn. Re-export `types-events.js` + `types-config.js`.

### agent/ — retry-policy.ts (384 dòng) — ĐÃ ĐỌC
- **Vai trò:** retry + circuit breaker cho LLM call. Thiết kế từ incident production (agent dừng im lặng vì 429).
- **Budget:** DEFAULT_MAX_RETRIES=6 (agent/LLM-level, KHÁC session-resume=3 và tool=1). Backoff cố định 2/5/10/20/40s cap 30s — deterministic (user đoán được), KHÔNG jitter.
- **Circuit breaker:** per provider/model key; threshold=6 fail → open, 60s → half-open, 3 success → closed; failure trong half-open → reopen lại; success ở closed → decay failures-1.
- **isRetryableLLMError:** AbortError → false; NON_RETRYABLE regex (quota/billing/budget/credit/monthly-limit) check TRƯỚC → fail fast; HTTP status (408/409/429/500/502/503/504/520/524) → RETRYABLE_STATUS; `x-should-retry` header; network codes (ECONNRESET...); RETRYABLE_MESSAGE regex rộng.
- **retryDelayFor:** ưu tiên Retry-After / retry-after-ms header (parse seconds hoặc date) → cap; cố ý KHÔNG sleep theo circuit breaker retryAfterMs (quyết định chờ để caller/user).
- **abortableSleep:** reject AbortError khi signal fire, cleanup listener.
- **STREAM_RETRY_EXHAUSTED_MARKER:** `[STREAM_RETRY_EXHAUSTED]` prefix — agent-loop gắn vào error exhausted, session check để KHÔNG retry冗余 turn đã đốt hết stream budget. Shared constant tránh drift producer/consumer.
- **Metrics:** re-export từ retry-metrics.js (Prometheus).
- **Đánh giá:** module trưởng thành, edge-case tốt. Risk nhỏ: `circuitBreakers` Map global không cap (nhưng key = provider+model, finite).

### agent/ — context-manager.ts / ContextBuilder (241 dòng) — ĐÃ ĐỌC
- **Vai trò:** build LLM prompt từ history + token limiting. Functional, không stateful memory injection.
- **buildWithDepth:** depth-limited rebuild (MAX_BUILD_DEPTH=3). Bug cũ: retry pass truncated-history vào lại nhưng truncate luôn giữ system + minMessages recent ⇒ nếu tail bắt buộc alone > maxTokens thì mọi retry cho cùng prompt quá cỡ → recurse tới stack overflow. Giờ có depth guard.
- **Token estimate:** chars/4 (approx). Tool turn cap 30k chars (MAX_TOOL_TURN_CHARS) — PHẢI sync với openai-compatible MAX_TOOL_RESULT_CHARS + compaction estimateTokens (cả 3 cùng mô tả 30k cap; footer/compaction-threshold/request chỉ khớp khi sync).
- **No-limit path:** maxTokens/reservedTokens undefined ⇒ giữ nguyên history, skip truncation (không giả định window tuỳ tiện).
- **truncateHistory:** giữ system + minMessages recent, thêm older từ newest→oldest tới khi hết chỗ.
- **isNearCapacity:** default threshold 0.9; false khi không có limit.
- **Đánh giá:** tốt, comment giải thích rõ invariant sync 3 chỗ. Risk: chars/4 là ước lượng thô (provider thật có thể khác) — đã có lastActualTokens fallback ở state.

### agent/ — tool-executor-helpers.ts (463 dòng) — ĐÃ ĐỌC
- **Vai trò:** pure helpers cho ToolExecutor (tách iter 96 để respect max-lines). Không state.
- **capToolText:** cap 100k chars/head+tail (truncateHeadTail). Đây là single choke point mọi tool result đi qua → bound session history + compaction + token count + provider request cùng lúc. Provider sau đó re-truncate xuống 30k (MAX_TOOL_RESULT_CHARS) — 100k chỉ bound những gì history phải giữ. Bash tự truncate 1MB/10k lines nên cap này là bound duy nhất cho ls/read/grep/custom.
- **Cache (storeToolResultInCache):** CHỈ readOnly tool được cache (LRU eviction khi đầy, cacheSize default 1000). Mutating tool → `cache.clear()` toàn bộ (re-run là safe default, tránh serve pre-mutation result).
- **checkToolCache:** LRU touch (re-insert) + drop expired.
- **combineSignals:** 0 signal→undefined, 1→trả nguyên (không wrapper), >1→controller fire khi ANY abort.
- **executeWithTimeout:** setTimeout + abort listener, cleanup cả 2 path. onTimeout gọi trước reject (để abort handler process).
- **callWithRetry:** recursive attempt(n), retryDelayMs shared policy với LLM, chỉ retry isRetryableError (5xx/429/network codes), abort không retry.
- **resolveExecutableTool:** controlled error khi tool metadata-only (không handler) — tránh crash trong executeWithTimeout.
- **🐛 Minor:** `emitProgress` hardcode `round: 0` trong khi emitToolCallStart/End/Error nhận round param → progress event luôn báo round 0 (inconsistent, không gây lỗi nhưng sai metadata).
- **Đánh giá:** helper chất lượng cao, comment giải thích invariant cap 3 lớp (100k/30k/1MB).

### agent/ — message-queue.ts (121) + follow-up-manager.ts (69) + agent.ts (21) + agent-loop.ts (22) — ĐÃ ĐỌC
- **MessageQueue:** circular buffer (array + head index), O(1) dequeue; maxSize eviction + compress khi head>1000 (tránh leak). `dequeue()` trả `ConversationTurn | null` — **violates no-null rule** (nên `undefined`).
- **FollowUpManager.collect:** drainAll queue + hook; hook lỗi → log (debug) hoặc IM LẶNG (empty else, "maintains existing behavior"). `toText` join text blocks.
- **agent.ts / agent-loop.ts:** thin subclass trống của AgentBase/AgentLoopBase, chỉ re-export để giữ `export { Agent }`/`{ AgentLoop }` backward-compat.

### agent/ — loop-strategy.ts (251) — ĐÃ ĐỌC — 🐛 DEAD CODE
- 5 strategy (ReAct/PlanSolve/Reflection/Simple/SelfRefine) + LoopStrategyFactory.
- **DEAD:** AgentLoopBase constructor nhận `_strategy` (underscore = unused); `getStrategy()` 0 caller; strategy được tạo + lưu nhưng loop KHÔNG bao giờ gọi shouldContinue/formatResults/transformPrompt.
- **Bug tiềm ẩn ngay cả khi wire:** strategy đọc `(r as any).result` nhưng `ToolResult` (SuccessfulToolResult) có `.content`, không `.result` ⇒ formatResults sẽ ra "undefined". Xác nhận chiến lược chưa từng chạy thật.
- **Khuyến nghị:** gỡ hoặc wire + sửa `.result`→`.content`; hiện là ~250 dòng dead + gây hiểu lầm.

(remaining agent: proxy-stream, agent-loop-pure, types-config, types-events, retry-metrics — đọc tiếp)