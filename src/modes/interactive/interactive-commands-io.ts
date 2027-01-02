// SPDX-License-Identifier: Apache-2.0

/**
 * IO/utility slash-command handlers (quit/login-logout/help/copy/clone/clear/
 * history/hotkeys/debug/export/import/bug/share + export helpers) extracted
 * from interactive-controller-base.ts (iteration 131 slice 4b-2 — God Object
 * split, flat-module pattern).
 *
 * Bodies verbatim; `this.X` became explicit `deps` (CommandDeps from
 * interactive-commands-deps.ts). Export helpers (buildExportLines/
 * confirmExportOverwrite) are module functions called directly.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */

import type { CommandDeps } from './interactive-commands-deps.js';
import { buildHelpOverlayRequest, buildHistoryText } from './slash-command-helpers.js';
import { resetTranscriptCaches, loadTranscriptFromSession } from './interactive-transcript-ops.js';
import { formatContextUsageLine } from '../../utils/context-usage.js';
import { buildBugReportBundle, writeBugReportArchive } from '../../session/bug-report.js';
import { clearCrashLog } from '../../session/crash-log.js';
import { shareSession } from '../../session/session-share.js';
// G-05 (GDPR audit): serialize JSONL chung — nguồn duy nhất nằm ở session-export.ts.
import { serializeSessionLines } from '../../session/session-export.js';

export async function handleQuitExit(deps: CommandDeps): Promise<void> {
    void deps.shutdown();
  }

export async function handleLoginLogout(deps: CommandDeps, mode: string): Promise<void> {
    deps.requestOverlay({
      kind: 'login',
      props: { mode, providers: deps.getAuthProviders() },
    });
  }

export async function handleHelp(deps: CommandDeps): Promise<void> {
    deps.requestOverlay(buildHelpOverlayRequest());
  }

export async function handleCopy(deps: CommandDeps, args?: string): Promise<void> {
    if (args === 'all') {
      const conversation = deps.messages.map((m) => {
        const role =
          m.role === 'user' ? 'You' : m.role === 'assistant' ? 'Assistant' : 'Tool';
        return `${role}: ${m.content}`;
      }).join('\n\n');
      await deps.copyText(conversation, 'Đã copy cả hội thoại');
      return;
    }
    const last = [...deps.messages].reverse().find((m) => m.role === 'assistant');
    if (last) await deps.copyText(last.content, 'Đã copy tin nhắn cuối');
    else deps.addToast('Không có tin nhắn trợ lý để copy', 'info');
  }

export async function handleClone(deps: CommandDeps): Promise<void> {
    const sessionFile = (deps.runtime.sessionManager as any)?.getSessionFilePath?.();
    if (!sessionFile) {
      deps.addToast('Phiên hiện tại chưa có tệp để nhân bản.', 'error');
      return;
    }
    const result = await (deps.runtime as any).switchSession?.(sessionFile, {
      reason: 'fork',
    });
    if (result?.cancelled) {
      deps.addToast('Đã hủy nhân bản phiên.', 'info');
      return;
    }
    deps.loadTranscript();
    deps.resubscribeToRuntime();
    deps.addToast('Đã nhân bản phiên.', 'success');
  }

export async function handleClear(deps: CommandDeps): Promise<void> {
    deps.messages = [];
    resetTranscriptCaches(deps._transcriptDeps);
    deps.onMessageCallback?.(deps.messages);
    deps.addToast('Screen cleared', 'info');
  }

export async function handleHistory(deps: CommandDeps): Promise<void> {
    if (deps.messages.length === 0) {
      deps.addToast('No command history', 'info');
      return;
    }
    deps.addToast(buildHistoryText(deps.messages), 'info');
  }

  /** /hotkeys — liệt kê phím tắt và lệnh. */
export function showHotkeys(deps: CommandDeps): void {
    const lines: string[] = [
      'Phím tắt:',
      '  Enter            gửi tin nhắn',
      '  Shift+Enter      xuống dòng',
      '  Ctrl+C           xóa ô nhập (2 lần: thoát)',
      '  Ctrl+D           thoát khi ô nhập rỗng',
      '  Ctrl+Z           tạm dừng ra nền',
      '  PageUp/PageDown  cuộn transcript',
      '  /                lệnh slash',
      '  ! / !!           chạy bash (!! loại khỏi ngữ cảnh)',
      '  @                đính kèm file',
      '',
      'Lệnh:',
      '  /help /model /thinking /settings /theme /compact /sessions',
      '  /new /resume /tree /fork /trust /login /logout /name /hotkeys',
      '  /export /import /reload /debug /quit',
    ];
    deps.addToast(lines.join('\n'), 'info');
  }

  /** /debug — thông tin chẩn đoán. */
export function showDebugInfo(deps: CommandDeps): void {
    const usage =
      (deps.runtime as any).getActualContextUsage?.() ?? (deps.runtime as any).getContextUsage?.() ?? (deps.runtime.session as any)?.getContextUsage?.();
    const lines: string[] = [
      `cwd: ${deps.runtime.cwd}`,
      `model: ${deps.status.model}`,
      `context: ${usage ? formatContextUsageLine(usage) : 'n/a'}`,
      `processing: ${deps.status.isProcessing}`,
      `transcript items: ${deps.messages.length}`,
    ];
    deps.addToast(lines.join('\n'), 'info');
  }

  /** /export <path> — xuất phiên ra JSONL. */
export function buildExportLines(deps: CommandDeps): string[] {
    const sessionManager = deps.runtime.sessionManager as any;
    const entries = sessionManager.getEntries?.() ?? [];
    const header = sessionManager.getHeader?.() ?? {
      type: 'session',
      id: sessionManager.getSessionId?.(),
      timestamp: new Date().toISOString(),
      cwd: deps.runtime.cwd,
    };
    // G-05: expression serialize dùng chung (fallback header riêng của /export giữ nguyên).
    return serializeSessionLines(entries, header);
  }

export async function handleExportCommand(deps: CommandDeps, args?: string): Promise<void> {
    const path = (args ?? '').trim();
    if (!path) {
      deps.addToast('Cách dùng: /export <file.jsonl>', 'info');
      return;
    }
    if (!(await confirmExportOverwrite(deps, path))) return;
    try {
      const lines = buildExportLines(deps, );
      await deps.fs.writeFile(path, `${lines.join('\n')}\n`);
      deps.addToast(`Đã xuất phiên ra: ${path}`, 'success');
    } catch (error) {
      deps.addToast(`Xuất phiên thất bại: ${error instanceof Error ? error.message : String(error)}`, 'error');
    }
  }

  /** Xác nhận ghi đè file export nếu đã tồn tại (tách khỏi handleExportCommand). */
export async function confirmExportOverwrite(deps: CommandDeps, path: string): Promise<boolean> {
    try {
      await deps.fs.readFile(path);
    } catch {
      // readFile ném (vd. ENOENT) ⇒ file chưa tồn tại ⇒ tiếp tục ghi mới.
      return true;
    }
    // File đã tồn tại: phải xác nhận trước khi ghi đè.
    const confirm = deps.platform?.confirm;
    if (typeof confirm !== 'function') {
      deps.addToast(
        `Không thể xuất ra "${path}": file đã tồn tại và nền tảng không hỗ trợ xác nhận ghi đè.`,
        'error',
      );
      return false;
    }
    const overwritten = await confirm(
      `File "${path}" đã tồn tại. Ghi đè? Dữ liệu cũ sẽ bị mất vĩnh viễn. (y/N)`,
    );
    if (!overwritten) {
      deps.addToast('Đã hủy xuất phiên.', 'info');
    }
    return overwritten;
  }

  /** /import <path> — nhập phiên từ JSONL. */
export async function handleImportCommand(deps: CommandDeps, args?: string): Promise<void> {
    const path = (args ?? '').trim();
    if (!path) {
      deps.addToast('Cách dùng: /import <file.jsonl>', 'info');
      return;
    }
    if (typeof (deps.runtime as any).importFromJsonl !== 'function') {
      deps.addToast('Runtime không hỗ trợ nhập phiên.', 'error');
      return;
    }
    const result = await (deps.runtime as any).importFromJsonl(path);
    if (result.cancelled) {
      deps.addToast('Nhập phiên bị hủy.', 'info');
      return;
    }
    loadTranscriptFromSession(deps._transcriptDeps);
    deps.resubscribeToRuntime();
    deps.addToast(`Đã nhập phiên từ: ${path}`, 'success');
  }

  /** /bug [hint] — báo cáo lỗi. */
export async function handleBugReportCommand(deps: CommandDeps, hint?: string): Promise<void> {
    const session = deps.runtime.session as any;
    if (typeof session?.prompt !== 'function') {
      deps.addToast('Phiên hiện tại không hỗ trợ báo cáo lỗi.', 'error');
      return;
    }

    // Build bug report bundle
    const options = {
      hint: hint?.trim(),
      includeSession: true,
      includeSummary: true,
    };

    // Generate summary using the model
    deps.addToast('Đang tạo tóm tắt báo cáo lỗi...', 'info');
    let summary: string | undefined;
    try {
      summary = await session.summarizeForBugReport?.({ hint: options.hint })
        ?? await session.prompt("Write a concise bug report summary for the current session.", { streamingBehavior: 'followUp' });
    } catch {
      // Fallback
    }

    const bundle = buildBugReportBundle(session, options, summary);

    // Write archive to file
    const archivePath = deps.fs.resolve(deps.env.cwd(), `pi-bug-report-${bundle.metadata.id}.jsonl`);
    try {
      await writeBugReportArchive(bundle, archivePath);
      deps.addToast(`Bug report exported to: ${archivePath}`, 'success');
    } catch (error) {
      deps.addToast(`Failed to write bug report: ${error instanceof Error ? error.message : String(error)}`, 'error');
    }

    // Record in session and clear crash log
    if (bundle.diagnostics.crashes.length > 0) {
      clearCrashLog();
    }
  }

  /** /share — chia sẻ phiên. */
export async function handleShareCommand(deps: CommandDeps): Promise<void> {
    const session = deps.runtime.session as any;
    await shareSession(session, { destination: "gist" }, {
      showStatus: (msg) => deps.addToast(msg, 'info'),
      showError: (msg) => deps.addToast(msg, 'error'),
      copyToClipboard: async (text) => {
        await deps.platform.copyToClipboard(text);
      },
      // F-21: xác nhận trước upload khi phát hiện secret pattern trong session.
      confirm: async (msg) => (await deps.platform?.confirm?.(msg)) ?? false,
    });
  }
