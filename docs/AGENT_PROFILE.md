# Agent Profile

This document captures the agent's strengths, weaknesses, and areas needing attention.

## Strengths

- Comprehensive test suite with high coverage.
- Modular architecture with clear separation between agent core, session management, and UI layers.
- Extensible via extensions, skills, and prompt templates.

## Weaknesses / Fragile Areas

- **Interface-Implementation Drift**: Mostly resolved — AgentSessionRuntime now delegates directly to AgentSession, removing interface drift. Still requires vigilance when adding new methods.
- **Partial Implementations**: Print and RPC modes fully implemented. Ink TUI mode validated with core slash commands. Coverage gaps remain in edge cases for alternate modes.
- **Circular Dependencies**: The `AgentSessionRuntime` and `AgentSession` relationship requires careful handling to avoid import cycles.
- **Type Strictness vs Practicality**: Interfaces sometimes expose internal fields unnecessarily or omit optional parameters, leading to friction.
- **Build Process**: Build pipeline working correctly (tsc + esbuild TUI bundling).

## Task Patterns That Usually Fail

- Interface updates without synchronizing implementations.
- Incomplete implementations for alternate modes.
- Over-reliance on dynamic imports without fallbacks.

## Recommendations

- Regularly run `npm run build` and `npm test` in CI.
- Keep interfaces aligned with actual class signatures; include optional parameters where needed.
- Validate all modes (text, json, rpc, tui) in integration tests.
- Consider splitting large interfaces into smaller, role-specific ones.


## Update (Iteration 8 - 2025-07-05)

- **Weak spot confirmed**: Ink semantics chi tiết (bare string child trong `<Box>`
  làm rỗng subtree) không được phát hiện bởi typecheck — chỉ test render mới thấy.
  → Từ nay mọi component có render string phải có test `ink-testing-library`.
- **Weak spot confirmed**: prop khai báo trong interface nhưng không destructure
  (`BashExecution.output`) — `tsc` không cảnh báo. → Bổ sung noiUnusedLocals và
  test cho mỗi component với đầy đủ props.
- **Fragile module**: `components/ToolExecution.tsx` — preview state + cache dễ hỏng
  im lặng; cần test streaming chunk trước khi merge.
- **Strength giữ vững**: audit+bisect có hệ thống (repro → isolate → root cause →
  regression test) đã tìm ra 3 bug render nghiêm trọng trong 1 vòng.

## Update (Iteration 15 - 2025-12-08)

- **Weak spot confirmed**: Provider compatibility detection chưa xử lý đầy đủ
  các edge case (NVIDIA dùng `max_tokens` thay vì `max_completion_tokens`,
  không hỗ trợ session affinity header). → Cần maintain compat matrix per provider
  trong `compat-detection.ts`, test thực tế với mỗi provider.
- **Weak spot confirmed**: Event-driven architecture dễ gây duplicate handler
  (`sendMessage` gọi `addUserMessage` + agent event `message_start` cũng gọi
  `addUserMessage`). → Quy tắc: UI layer KHÔNG thêm message local khi agent sẽ
  emit event; chỉ thêm cho slash/bash commands.
- **Weak spot confirmed**: Test isolation khi controller đăng ký listener vào
  shared runtime (`beforeEach` controller + test tạo controller mới cùng runtime).
  → Quy tắc: test dùng shared controller từ `beforeEach`, không tạo instance mới.
- **Fragile module**: `compat-detection.ts` — provider detection dựa trên string
  matching URL/provider name, dễ bỏ sót edge case. → Cần test matrix per provider.
- **Security debt**: 9 high, 2 critical npm audit vulnerabilities in transitive
  deps (vite, ws, zod, launch-editor). Cần `npm audit fix` trong CI pipeline.
- **Strength giữ vững**: Systematic debug flow (payload logging → bisect → root
  cause → fix → regression test) giải quyết NVIDIA 400 trong 45 phút.
- **Strength giữ vững**: Test isolation fix pattern (shared controller + mock
  runtime emitting events) loại bỏ flaky tests.

## [2026-12-09] Weakness: Unbounded tool output
- **Fragile point**: `ToolExecutor.execute()` had no result-size cap; a recursive
  `ls` / large file read returned megabytes verbatim → dumped into LLM context →
  request exceeded provider limit → HTTP 400, agent aborted after 1 tool call.
- **Why fragile**: Only `bash` tool self-truncates (100KB). No enforcement at the
  choke point; every tool (and future custom tools) could blow the context.
- **Mitigation applied**: Cap at `tool-executor.ts` (100k chars/tool text) +
  provider-level 30k truncation (last defense). Verified 26-call scan, 0 errors.
- **Residual**: Context-usage % uses full-history estimate (uncapped tool text) →
  over-reports ~2× vs the actual truncated request. Footer % accurate-ish but
  not exact. Candidate for follow-up: compute % from real post-truncate request.

## [2026-12-11] Weakness: Side effects in React render (VisualLinePreview.setText trong render)
- **Fragile point**: Hai component Ink (`ToolExecution`, `BashExecution`) gọi `preview.setText()` trực tiếp trong hàm render → side effect trong render, React không biết class nội bộ thay đổi → preview rỗng/không cập nhật khi output thay đổi.
- **Why fragile**: `VisualLinePreview` là class ngoài React (mutable), `useMemo` giữ instance nhưng mutate nó trong render không trigger re-render → output không hiện.
- **Mitigation applied**: `setText`/`invalidate` chuyển vào `useEffect([outputText/previewText, width])`, thêm `previewRendered` state để force re-render; `use-elapsed-ms.ts` hook dùng chung cho timer.
- **Residual**: Các component Ink khác có cùng pattern (nếu có) cần rà soát tương tự — đặc biệt các component dùng class-based mutable state (ScrollView, VisualTruncate).

## [2026-12-11] Weakness: GOAL.md content loss (Code Preservation)
- **Fragile point**: `GOAL.md` (evolution blueprint v3.3, 258 dòng) bị ghi đè bằng nội dung directive thi hành. Nội dung evolution loss nếu không có git restore.
- **Why fragile**: Directive ghi đè trực tiếp lên file điều hành mà không backup; các thực thể liên quan (GOAL1.md, PROMPT.md) là bản sao directive, không phải nội dung evolution gốc.
- **Mitigation applied**: `git restore GOAL.md` khôi phục 258 dòng evolution v3.3. Nội dung directive được bảo toàn trong GOAL1.md/PROMPT.md. Skill `code-review` renamed → `vibe-cleaner` để khớp convention AGENTS.md Section 13.1 (tên thư mục == YAML skill name).
- **Residual**: Skill directory/name mapping nên được enforce qua CI (mỗi thư mục skills/<name> phải có YAML name == <name>). Không có enforcement tự động hiện tại.
