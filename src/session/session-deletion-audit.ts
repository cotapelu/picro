// SPDX-License-Identifier: Apache-2.0
// Deletion Audit Trail — G-03 (GDPR accountability, docs/GDPR-AUDIT.md).
//
// Một dòng JSON mỗi lần xóa session THÀNH CÔNG (sau verify erasure G-01):
// { timestamp, sessionId, sessionFile, action: "delete" } — metadata-only,
// KHÔNG chứa nội dung session (data minimization); 0600 (chứa path/id).
//
// Best-effort: lỗi ghi audit KHÔNG block erasure (ý định tường minh của user
// — erasure GDPR không được chặn vì vấn đề file log), nhưng warn to trên
// stderr (khoảng trống bằng chứng phải nhìn thấy được). Retention: vĩnh viễn
// (một dòng mỗi lần xóa — rất nhỏ).
//
// Path theo pattern crash-log.ts (PI_CRASH_LOG_DIR):
// PI_DELETION_AUDIT_FILE ?? ~/.pi/agent/deletion-audit.jsonl.
//
// Known limitation: edge G-04 (reset fail sau unlink) / G-01 (file tái xuất
// hiện) throw trước khi audit ghi → erasure edge-case không có trail; error
// message caller-side đã nói rõ sự thật, gap gần-bất-khả chấp nhận + ghi nhận.

import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { homedir } from "node:os";

const AUDIT_FILE_MODE = 0o600;

function getDeletionAuditPath(): string {
  return process.env["PI_DELETION_AUDIT_FILE"] ?? resolve(homedir(), ".pi", "agent", "deletion-audit.jsonl");
}

export interface DeletionAuditEntry {
  timestamp: string;
  sessionId: string;
  sessionFile: string;
  action: "delete";
}

/** Append một dòng audit cho lần xóa session thành công. Best-effort — không throw. */
export function appendDeletionAuditEntry(sessionId: string, sessionFile: string): void {
  const entry: DeletionAuditEntry = {
    timestamp: new Date().toISOString(),
    sessionId,
    sessionFile,
    action: "delete",
  };
  try {
    const path = getDeletionAuditPath();
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, `${JSON.stringify(entry)}\n`, { mode: AUDIT_FILE_MODE });
  } catch (error) {
    process.stderr.write(
      `[session] Failed to write deletion audit entry for session "${sessionId}" — ` +
      `erasure succeeded but the audit trail is incomplete: ${error instanceof Error ? error.message : String(error)}\n`,
    );
  }
}