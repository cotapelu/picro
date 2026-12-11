# Evolution Plan

This outline tracks planned changes, refactors, and anticipated technical debt.

## Completed (v0.0.1+)

- **Build Stability**: Fixed missing test setup, removed obsolete copy step, all tests pass.
- **Print Mode**: Basic print mode with text/JSON output; extracts last assistant response.
- **RPC Mode**: Full JSON-RPC 2.0 implementation over stdin/stdout. Exposes agent, session, settings, auth, clipboard APIs.
- **Type Corrections**: Aligned `cycleModel` signature (`forward`/`backward`, Promise return); added optional `options` to `fork` method in runtime interface; removed private field from session interface.

## Completed (Iteration 3 - 2025-07-04)

- **Port from TTY evolution**: Runtime API simplification, trust manager exports,
  settings disabledTools, AgentSession tool methods, CLI args fixes, /theme and
  /tools commands for Ink TUI, trust-utils and truncate unit tests.
- **TUI Mode Validation**: Ink TUI boots correctly with slash commands
  (/theme, /tools, /compact, /settings, /login, /model, etc.). All imports and
  event wiring validated.
- **Build Stable**: tsc + esbuild TUI bundling working. All tests pass.

## In Progress

- **Print Mode Enhancements**: Consider streaming response or full conversation output.

## Planned

- **Cancelation Support**: Allow aborting long-running agent runs via SIGINT or internal abort.
- **Model Cycling in Print Mode**: Expose cycleModel via CLI flags for headless usage.
- **Refactor AgentSessionInterface**: Clean up optional vs required, split into focused interfaces.
- **Performance Tracking**: Enable and expose metrics in print/RPC modes.
- **Unit Tests for Modes**: Add tests for print-mode and RPC mode request handling.

## Anticipated Debt

- Print mode extracts last assistant message via history scan; may miss thinking blocks. Prefer event-based capture.
- RPC mode does not yet support streaming responses; all results are wait-for-completion.
- Interface drift risk remains; need automated contract checks.

## Risk Assessment

- Low risk: Core agent loop well-tested.
- Medium risk: RPC mode may require adjustments as new features are added; integration testing needed.


## Completed (Iteration 8 - 2025-07-05)

- **Transcript render correctness**: user text (Ink `Box` string child), tool
  result preview (VisualLinePreview.setText), bash output (missing prop wiring).
  Ba lỗi này khiến interactive mode hiển thị trống — đúng là phần "rất sơ sài".
- **API cleanup**: `VisualLinePreview` giờ có `setText()` chính thức thay cho
  mutation private field từ ngoài; hiệu năng re-render mỗi streamed chunk cũng tốt
  hơn (không tạo preview mới mỗi lần).
- **Regression tests**: `src/tui/ink/app-smoke.test.tsx` — mount App với mock
  controller, assert mọi loại transcript item đều hiển thị payload.

## Anticipated debt

- `BashExecution` vẫn giữ `outputLines` nội bộ + `append()` song song với prop;
  nên gộp thành một nguồn duy nhất khi có thời gian.
- `ChatViewport.tsx`/`MessageList.tsx` (bản cũ) còn duplicate responsibility với
  `Transcript.tsx` — nên gỡ bản cũ khỏi App để tránh hai đường render.

## Completed (Iteration 15 - 2025-12-08)

- **NVIDIA API 400 Fix**: Provider compatibility detection updated for NVIDIA
  (uses `max_tokens`, no session affinity header, no store/reportUsageInStream/
  supportsDeveloperRole). Verified with live API call.
- **Duplicate Message Fix**: Removed local `addUserMessage()` in `sendMessage()`
  for regular messages; let agent event system handle via `message_start` event.
- **Test Stabilization**: Fixed test isolation by using shared controller from
  `beforeEach` instead of creating new instances per test. All 3105 tests pass.
- **System Audit**: Completed 10-dimension audit (AGENTS.md Section 8). Overall
  score 89.8/100. Security finding: 9 high, 2 critical npm audit in transitive
  deps. Report: `docs/SYSTEM_AUDIT.md`.

## In Progress

- **npm audit remediation**: Run `npm audit fix` in CI pipeline; pin
  `@earendil-works/pi-coding-agent` to 1.8.0 when released.

## Planned

- **GDPR Compliance**: Add `/export` and `/delete` slash commands for user
  data export/deletion.
- **SOC2 Controls**: Document formal audit control mapping.
- **Model Catalog Auto-Refresh**: Phase 8 from LLM module TODO (ETag caching,
  24h periodic refresh, local overrides preserved).
- **Cache TTL**: Add TTL-based expiration to ToolExecutor cache (currently LRU only).

## Anticipated Debt

- Provider compatibility matrix (`compat-detection.ts`) needs maintenance as
  new providers/versions added. Consider external config file.
- Test isolation pattern needs documentation to prevent future flaky tests.
- Transitive dependency security vulnerabilities require ongoing monitoring
  (Dependabot/renovate integration).

## [2026-12-09] Trajectory: Runtime resilience (Cycle 1)
- Root-caused & fixed the runtime abort bug (tool output → 400). Runtime now
  completes long multi-tool turns (26 calls verified).
- Added tool-output cap (tool-executor) — foundational for stable long loops.
- Next milestone: make context-usage accounting reflect the actual truncated
  request (not full-history estimate), and enable earlier auto-compaction so a
  heavy scan stays comfortably under the limit instead of riding at ~68%.

## [2026-12-09] Blocked task (deferred to fresh-context session)
- `[P] auto-compaction earlier trigger`: `DEFAULT_COMPACTION_SETTINGS.reserveTokens`
  (compaction.ts) and `getCompactionReserveTokens()` (settings-manager.ts) both
  default to 16384, so compaction only fires near ~98% of the window. Raising it
  (e.g. 100k) would compact earlier and keep heavy scans off the ceiling.
  BLOCKED: 4 settings-manager test files hard-assert the 16384 default
  (settings-manager.test.ts, settings-manager.branches.test.ts,
  settings-manager-methods.branches.test.ts, settings-manager.extra.test.ts —
  verified by grepping 16384 across src/, 2026-12-09) — changing it requires
  coordinated multi-file edits + full-suite verification. Deferred to a session
  with adequate context budget. No behavior change made.
- Next actionable after that: per-file coverage gate — note the gate is ≥80%
  (vitest.config.ts thresholds: branches/functions/lines/statements), not 85%.
  Run `npm run test:coverage:single` and target the lowest-covered backend files;
  raising the global threshold to 85% is a separate decision, not a given.

## Completed (Iteration 23 - 2026-12-11)

- **Evolution Round 23**: Prompt Craft Integration & Quality Gates.
  - Restored `GOAL.md` to evolution v3.3 (258 lines) after accidental overwrite by execution directive (Code Preservation, AGENTS.md Section 4).
  - Renamed skill directory `code-review` → `vibe-cleaner` to match skill-name convention; updated cross-reference in `GOAL.md:90`.
  - Verified all 11 skills have YAML frontmatter + Output Format + Khi nào dùng sections.
  - AGENTS.md: 586 lines (≤700 ✓), 19 sections (≤20 ✓). AUTO-CONTINUE.md: 309 lines (≤400 ✓).
  - Build: ✅ Pass. Full test suite: 3319 pass / 11 skipped.
  - Next: coverage improvement for lowest-covered files (P3, deferred to Round 24).
