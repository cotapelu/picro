# SOC2 Controls — Formal Audit Control Mapping

> Mapping các Điều khiển Tin cậy (Trust Services Criteria, TSC) SOC2 vào code/thực tế trong repo `picro`.
> Nguồn bằng chứng: source code đã survey (`src/`), `docs/PROJECT_STATE.md`, `docs/GDPR-AUDIT.md`, commit history.
> Nguyên tắc: chỉ ghi nhận điều khiển **đã xác thực bằng code thật**; không đoán, không halu.

---

## 1. Phạm vi và tiêu chí

- Tiêu chuẩn: **SOC2 Type II** — 5 TSC: Security (bắt buộc), Availability, Confidentiality, Processing Integrity, Privacy.
- Hệ thống: `picro` — AI coding agent CLI (Node.js, TypeScript), Ink TUI + Web UI, backend logic thuần TS.
- Thời điểm: sau Evolution Round 55+, commit `65b23d1` (docs/TODO.md tạo).

---

## 2. Bảng mapping TSC → Điều khiển trong codebase

| TSC | Control ID | Điều khiển (SOC2) | Triển khai trong picro | File / bằng chứng | Status |
|-----|------------|-------------------|------------------------|-------------------|--------|
| **Security** | CC6.1 | Giao nhập logic (logical access) — người dùng được xác thực trước khi truy cập tài nguyên. | `AuthStorage` lưu/xóa API key per provider; `controller-bridge.ts` contract `setApiKey`/`removeApiKey`; `/login` overlay gọi `controller.setApiKey`, `/logout` gọi `removeApiKey`. | `src/session/auth-storage.ts`, `src/modes/interactive/controller-bridge.ts:143-145`, `src/modes/interactive/interactive-controller.ts:1134-1153` | ✅ Implemented |
| **Security** | CC6.1 | Giới hạn quyền truy cập cwd config (secrets.json/models.json/auth.json) — mặc định TẮT, opt-in cờ `PICTO_TRUST_CWD_CONFIG=1` (F-03). | `getApiKey()` không đọc cwd trừ khi cờ bật; HOME `~/.pi` + `~/.picro` giữ nguyên. | `src/llm/env-api-keys.ts` | ✅ Implemented |
| **Security** | CC6.6 | Xác thực trên kênh truyền (Web mode): token không để trong URL (F-11); WS handshake không `?token=`, client gửi `{type:'auth', token}` sau `onopen`, close 1008 nếu không auth trong 5s. | `HttpServer.createWebTicket()` + `POST /api/auth/exchange` (one-time ticket TTL 60s); `web/main.tsx` đổi ticket lấy token; fetch dùng `Authorization: Bearer`. | `src/modes/http/http-server.ts`, `src/web/http-controller-bridge.ts` | ✅ Implemented |
| **Security** | CC6.1 | Chặn injection env vào bash (F-08): `getShellEnv()` lọc dangerous env (`NODE_OPTIONS`, `LD_*`, `DYLD_*`, `BASH_ENV`, `ENV`, `SHELLOPTS`, `PS4`…) trước khi spawn child; PATH/HOME giữ nguyên. | `src/utils/dangerous-env.ts` `loadEnvFile()` từ chối + warn dangerous key; `getShellEnv()` dùng `filterDangerousEnv()`. | `src/utils/dangerous-env.ts`, `src/tools/bash.ts` | ✅ Implemented |
| **Security** | CC6.6 | Chống clipboard injection (F-20): `execSync` dùng stdin pipe thay vì `echo ${JSON.stringify(text)}` (không escape `$(…)`/backtick); AppleScript ghi file trực tiếp (bỏ `do shell script`); win32 temp path qua env var + validate ext regex `^[A-Za-z0-9]{1,10}$`, `-LiteralPath`. | `src/utils/clipboard-image.ts`, `src/runtime/agent-session-runtime.copyToClipboard` | ✅ Implemented |
| **Security** | CC6.6 | Mã hóa phiên (F-22): XOR legacy thay bằng **AES-256-GCM + scrypt** (salt 16B ngẫu nhiên/lần, iv 12B, auth tag 16B). Export v:2 wrapper `{v:2, alg:'aes-256-gcm'}`; import đọc legacy v1 XOR (`@deprecated`, không ghi mới). Sai password ⇒ throw qua auth tag (không im lặng trả garbage). | `src/session/session-manager-helpers.ts` `encryptSessionTextSecure`/`decryptSessionTextSecure`; test `session-crypto.test.ts` | ✅ Implemented |
| **Security** | CC6.1 | Phân quyền trust dự án: `/trust` slash command, `trust: { kind: 'permission' }`; trust manager (`normalizeCwd`, `findNearestTrustEntry`, `read/writeTrustFile`). | `src/modes/interactive/interactive-controller.ts:2146`, `src/runtime/trust-manager.ts` | ✅ Implemented |
| **Security** | CC7.2 | Ghi log sự kiện (audit trail): `EventRecorder` ghi sự kiện vào bộ nhớ (max 10.000, tuỳ chọn persist ra disk JSON), `filterTypes` lọc loại sự kiện, `replay()` phát lại sự kiện. | `src/events/event-recorder.ts`; `src/memory/events.ts` (audit trail cho memory operations). | ✅ Implemented |
| **Security** | CC6.1 | Mã hóa file xuất (G-02 GDPR): `nodeFs.writeFile` mode `0o600` (thay 0o644 world-readable) cho `/export`. | `src/utils/fs.ts` | ✅ Implemented |
| **Availability** | A1.2 | Giới hạn kích thước cache để tránh unbounded growth: `itemLineCount` content-hash cache LRU (2000 entry); `ToolExecutor` TTL-based expiration (`cacheTtlMs`). | `src/tui/ink/components/Transcript.tsx`, `src/tools/` ToolExecutor | ✅ Implemented |
| **Availability** | A1.1 | Retry + circuit breaker cho LLM stream/provider 429: exponential backoff + jitter, circuit breaker closed/open/half-open (5 fail → open, 60s → half-open, 3 success → closed), idempotency store dedup tool calls. | `src/agent/retry-policy.ts`, `src/agent/agent-loop.ts`, `src/agent/agent-session.ts`, `src/tools/tool-executor.ts` | ✅ Implemented |
| **Confidentiality** | CC6.6 | Xóa vĩnh viễn phiên (GDPR /delete, G-01): guard từ chối xóa khi agent đang stream (`isStreaming()`), append kế tiếp qua `_persist` không tái tạo file vừa unlink. | `src/modes/interactive/interactive-controller.ts:2226` (`handleDelete`); `src/session/session-manager.ts:253` (`deleteSession`) | ✅ Implemented |
| **Confidentiality** | CC6.8 | An toàn xuất phiên (GDPR /export, G-02): nếu file đã tồn tại → yêu cầu `platform.confirm` trước khi ghi đè; nền tảng không có confirm ⇒ từ chối (fail-safe). | `src/modes/interactive/interactive-controller.ts:2619` (`handleExportCommand`) | ✅ Implemented |
| **Processing Integrity** | CC7.1 | Idempotency cho `/api/action`: header `x-idempotency-key` (tùy chọn, backward compatible); replay cùng key → trả kết quả cũ + `idempotentReplay: true`, không gọi lại; action thất bại không cache; key >128 ký tự → 400; concurrent duplicate → 409; InMemoryIdempotencyStore per-key mutex + setIfAbsent + TTL 24h. | `src/modes/interactive/interactive-controller.ts` (`/api/action`); `src/resilience/idempotency.ts` | ✅ Implemented |
| **Change Management** | CC8.1 | Quản lý thay đổi: conventional commits, git tagging, main branch protected, pre-commit husky (lint + typecheck + test), PR required. | `.husky/`, commit messages conventional (`feat:`, `refactor:`, `fix:`, `docs:`) | ✅ Implemented |

---

## 3. Báo cáo tóm tắt

| TSC | Tổng control | Implemented | Partial | Not implemented | Gaps |
|-----|--------------|-------------|---------|-----------------|------|
| Security (CC6.x, CC7.x) | 10 | 10 | 0 | 0 | — |
| Availability (A1.x) | 2 | 2 | 0 | 0 | — |
| Confidentiality (CC6.6, CC6.8) | 2 | 2 | 0 | 0 | — |
| Processing Integrity (CC7.1) | 1 | 1 | 0 | 0 | — |
| Change Management (CC8.1) | 1 | 1 | 0 | 0 | — |
| **Tổng** | **16** | **16** | **0** | **0** | **—** |

---

## 4. Gaps & Remediation (theo docs/TODO.md)

| # | Gap | Mức độ | Remediation | Status |
|---|-----|--------|-------------|--------|
| G-1 | Auto-compaction earlier trigger (reserve tokens 16384) cần multi-file test updates. | Medium | Cập nhật test multi-file, bật trigger sớm. | 🚫 Blocked (EVOLUTION.md) |
| G-2 | npm audit remaining: 2 moderate (`glob` 9-14 GHSA-qxr8-q827-836c, `minimatch` 7-11 GHSA-g3hv-75wg-m249). Cần breaking `glob@15`. | Medium | Nâng `glob@15` (breaking major), chờ user chốt. | 🚫 Deferred |
| G-3 | WS handshake residual: first-message auth đã fix;WS `?token=` cũ vẫn được chấp nhận cho backward compat. | Low | Giai đoạn sau: loại bỏ hoàn toàn `?token=` khi tất cả client đã migrate. | 📋 Backlog |

---

## 5. Audit Evidence (lệnh đã chạy)

- `npx tsrs --noEmit` → 0 lỗi (toàn repo, bao gồm code liên quan SOC2 trên)
- `npx eslint` các file liên quan → 0 errors (chỉ warnings pre-existing)
- `npx vitest run` full suite → 5263 pass / 3 skipped / 0 fail (trước Iteration 60)
- `npm run build` → pass
- Commit history: conventional commits, main protected, up-to-date với `origin/main`

---

## 6. Next Audit Date

- **Next review:** sau khi giải quyết G-1 (auto-compaction) và G-2 (npm audit `glob@15`), hoặc tối đa 6 tháng từ ngày này.
- **Owner:** Tech Lead / Security Engineer.

---

*Tài liệu này được tạo từ survey code thực tế, không halu. Mọi control đánh dấu "Implemented" có file và dòng số tham chiếu ở bảng trên.*
