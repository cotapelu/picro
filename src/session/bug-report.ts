// Bug Report - tạo bundle báo cáo lỗi
// Bắt chước pi-mono core/bug-report.ts

import { collectBugReportDiagnostics, type BugReportBundle } from "./bug-report-utils.js";
import type { AgentSessionInterface } from "../runtime/agent-session-interfaces.js";
import { readCrashLog } from "./crash-log.js";
import { serializeSessionBranch } from "./session-export.js";
import { writeFileSync } from "fs";
import { randomUUID } from "crypto";

const BUG_REPORT_ID_PREFIX_LENGTH = 8;

export interface BugReportOptions {
  hint?: string;
  includeSession: boolean;
  includeSummary: boolean;
}

/** Build bug report bundle từ session. */
function buildMetadata(
  session: AgentSessionInterface,
  options: BugReportOptions,
): Record<string, unknown> {
  return {
    hint: options.hint,
    sessionId: session.sessionManager.getSessionName?.() ?? "unknown",
    cwd: session.sessionManager.getCwd?.() ?? process.cwd(),
    includeSession: options.includeSession,
    includeSummary: options.includeSummary,
    messageCount: session.messages.length,
    model: (session as any).model,
    modelRuntime: (session as any).modelRuntime,
    thinkingLevel: session.thinkingLevel,
    extensions: (session as any).extensionRunner?.getRegisteredCommands?.() ?? [],
    extensionErrors: (session as any).extensionRunner?.getErrors?.() ?? [],
    globalSettings: (session as any).settingsManager?.getGlobalSettings?.() ?? {},
    projectSettings: (session as any).settingsManager?.getProjectSettings?.() ?? {},
  };
}

export function buildBugReportBundle(
  session: AgentSessionInterface,
  options: BugReportOptions,
  summary?: string,
): BugReportBundle {
  const metadata = buildMetadata(session, options) as unknown as BugReportBundle["metadata"];

  const diagnostics = collectBugReportDiagnostics(session.sessionManager, readCrashLog());

  return {
    metadata,
    diagnostics,
    summary,
    sessionJsonl: options.includeSession
      ? serializeSessionBranch(session.sessionManager, (parentId, timestamp) =>
          createShareTrailingEntries(session, parentId, timestamp),
        )
      : undefined,
  };
}

/** Tạo entry trailing pi.share cho session viewer. */
export function createShareTrailingEntries(
  session: AgentSessionInterface,
  parentId: string | null,
  timestamp: string,
): object[] {
  return [
    {
      type: "custom",
      customType: "pi.share",
      id: randomUUID().slice(0, BUG_REPORT_ID_PREFIX_LENGTH),
      parentId,
      timestamp,
      data: {
        systemPrompt: (session as any).state?.systemPrompt ?? "",
        tools: (session as any).state?.tools?.map((tool: any) => ({
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters,
        })) ?? [],
      },
    },
  ];
}

/** Ghi bug report archive ra file. */
export async function writeBugReportArchive(bundle: BugReportBundle, filePath: string): Promise<void> {
  // For now, just write JSONL (zip would require additional dependency)
  const lines: string[] = [];
  lines.push(JSON.stringify(bundle.metadata));
  lines.push(JSON.stringify(bundle.diagnostics));
  if (bundle.summary) lines.push(JSON.stringify({ type: "summary", content: bundle.summary }));
  if (bundle.sessionJsonl) {
    lines.push(...bundle.sessionJsonl.split("\n").filter(Boolean));
  }
  writeFileSync(filePath, `${lines.join("\n")}\n`, "utf8");
}