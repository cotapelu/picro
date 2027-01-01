# TODO — các việc còn lại cho `npm run check` (max-lines-per-function / max-statements / max-lines)

Ghi chú: các rule `max-lines-per-function` max = 50 dòng, `max-statements` max = 30
(hoặc 10 đối với hàm top-level trong main.ts, 50 đối với hàm/method trong class).
File-level `max-lines` max = 500 dòng.

## P0 — hàm/method lớn (vượt 50 dòng)

### src/agent/agent.ts
- constructor (115 dòng) — tách field initializers + factory methods.

### src/agent/agent-loop.ts
- `executeLoop` (569 dòng, 162 stmts) — tách từng vòng lặp/iter xử lý turn.
- `_processTurnWithTools` (76 dòng, 34 stmts).
- `_processTurnWithoutTools` (118 dòng, 36 stmts).

### src/agent/tool-executor.ts
- `execute` (275 dòng, 83 stmts).

### src/agent/proxy-stream.ts
- `createProxyStream` (108 dòng).
- async generator của `createProxyStream` (104 dòng, 36 stmts).
- `processProxyEvent` đã xong (0 còn).

### src/llm/providers/openai-compatible.ts
- `buildParams` (190 dòng, 74 stmts).
- `stream` (172 dòng).

### src/main.ts
- `main` (372 dòng, 163 stmts) — tách thành các phase nhỏ.

### src/memory/engine.ts
- `recall` (105 dòng).
- File max-lines (549>500).

### src/memory/retrieval.ts
- `score` (109 dòng).
- File max-lines (610>500).

### src/modes/http/http-server.ts
- `start` (85 dòng), hàm 83 dòng — tách phase khởi tạo.
- `handleHttpRequest` (234 dòng, 133 stmts).

### src/runtime/agent-session-runtime.ts
- `createAgentSessionRuntime` (123 dòng, 45 stmts).

### src/runtime/resource-loader.ts
- `reload` (104 dòng).

### src/session/agent-session.ts
- constructor (88 dòng).
- `compact` (68 dòng).
- `navigateTree` (166 dòng).
- `_handleAgentEvent` (108 dòng).
- `_processAgentEvent` (95 dòng).
- `_runAutoCompaction` (93 dòng).
- max-statements: constructor (37), navigateTree (65), _processAgentEvent (44), _runAutoCompaction (31).

### src/session/agent-session-services.ts
- `createAgentSessionServices` (117 dòng, 56 stmts).
- `createAgentSessionFromServices` (103 dòng).

### src/session/branch-summarization.ts
- `generateBranchSummary` (97 dòng, 38 stmts).

### src/session/session-manager-helpers.ts
- `buildSessionInfo` (72 dòng, 36 stmts).
- `buildSessionContext` (122 dòng).

### src/tools/bash-tool.ts
- `executeBash` (149 dòng).
- hàm 127 dòng.

### src/tui/ink/App.tsx
- hàm 490 dòng.
- hàm 71 dòng.
- `renderOverlay` (171 dòng).

### src/tui/ink/components/Editor.tsx
- hàm 1438 dòng.
- async function 381 dòng (và max-statements 235).

### src/tui/ink/components/MultiLineInput.tsx
- hàm 276 dòng (và max-statements 58).
- hàm 107 dòng.

### src/tui/ink/components/SessionSelector.tsx
- hàm 213 dòng.

### src/tui/ink/components/Transcript.tsx
- hàm 96 dòng.

### src/tui/ink/core/Keys.ts
- `matchesKey` (136 dòng).

### src/tui/ink/theme/system-theme.ts
- `generateSystemThemeColors` (110 dòng, 73 stmts).

### src/ui-shared/latex/Latex.ts
- `renderLayout` (78 dòng).
- `parseCommand` (90 dòng, 70 stmts).

## File-level max-lines (>500 dòng)
src/agent/agent-loop.ts (1637), src/agent/agent.ts (1002), src/agent/retry-policy.ts (637), src/agent/tool-executor.ts (778), src/extensions/types.ts (582), src/main.ts (632), src/memory/engine.ts (549), src/memory/retrieval.ts (610), src/modes/http/http-server.ts (953), src/modes/interactive/interactive-controller.ts (2927), src/runtime/agent-session-runtime.ts (693), src/runtime/settings-manager.ts (1095), src/session/agent-session.ts (2331), src/session/compaction.ts (722), src/session/session-manager-helpers.ts (556), src/session/session-manager.ts (785), src/tui/ink/App.tsx (927), src/tui/ink/components/Editor.tsx (1763), src/tui/ink/components/MarkdownRenderer.tsx (534), src/tui/ink/components/TextInput.tsx (537), src/tui/ink/core/Keys.ts (817), src/tui/ink/core/Terminal.ts (774), src/tui/ink/core/TUI.ts (531), src/tui/ink/theme/theme.ts (660), src/ui-shared/color/Colors.ts (543), src/ui-shared/latex/Latex.ts (686), src/web/http-controller-bridge.ts (652).

## Warnings (79) — chưa xử lý
Xem `npx vp lint` output (warning, không phải error).
