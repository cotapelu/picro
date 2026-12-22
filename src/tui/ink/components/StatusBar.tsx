// StatusBar - thanh trạng thái dưới cùng (2 dòng):
//   Dòng trên : thư mục làm việc (~) + nhánh git
//   Dòng dưới : thống kê token/cache/context bên trái, (provider) model • mức suy nghĩ bên phải
// Viết lại bằng TSX riêng, không copy code.

const DEFAULT_COLUMNS = 80;
const CRITICAL_PCT = 90;
const WARNING_PCT = 70;

import React, { memo } from "react";
import { Box, Text, useWindowSize } from "ink";
import * as nodePath from "node:path";
import { formatTokens } from "../../../ui-shared/text/FormatTokens.js";
import { fg } from "../theme/index.js";
import { formatCwdForFooter } from "../../../ui-shared/text/FormatCwd.js";
import { composeStatusBarLine, truncateVisual } from "../../../ui-shared/layout/status-bar-layout.js";
import type { FooterData } from "../../../runtime/footer-data-provider.js";

/**
 * Thống kê phiên cho footer đầy đủ.
 */
export interface StatusBarUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
  cacheHitPercent?: number;
}

interface StatusBarProps {
  model?: string;
  /** "<dùng>/<cửa sổ>" hoặc một số token ngữ cảnh. */
  tokens?: string;
  contextPercent?: string;
  cwd?: string;
  sessionName?: string;
  gitBranch?: string;
  isProcessing?: boolean;
  thinkingLevel?: string;
  /** Model thực sự được route tới (virtual model) — "provider/id". */
  routedModel?: string;
  /** Thống kê phiên cho footer đầy đủ. */
  usage?: StatusBarUsage;
  /** Tool output đang mở rộng (Ctrl+T). */
  toolsExpanded?: boolean;
  /** Dữ liệu footer từ FooterDataProvider (git, extensions, session, custom). */
  footer?: FooterData;
  /** Có tính năng thử nghiệm được bật không. */
  experimentalFeatures?: boolean;
  /** Số lượng provider khả dụng. */
  availableProviderCount?: number;
}


function buildUsageParts(usage: StatusBarUsage): string[] {
  const parts: string[] = [];
  if (usage.input) parts.push(`↑${formatTokens(usage.input)}`);
  if (usage.output) parts.push(`↓${formatTokens(usage.output)}`);
  if (usage.cacheRead) parts.push(`R${formatTokens(usage.cacheRead)}`);
  if (usage.cacheWrite) parts.push(`W${formatTokens(usage.cacheWrite)}`);
  if (
    (usage.cacheRead > 0 || usage.cacheWrite > 0) &&
    usage.cacheHitPercent !== undefined
  ) {
    parts.push(`CH${usage.cacheHitPercent.toFixed(1)}%`);
  }
  if (usage.cost > 0) parts.push(`$${usage.cost.toFixed(3)}`);
  return parts;
}

function colorizePercent(pctText: string): string {
  const pctValue = Number.parseFloat(pctText.replace("%", ""));
  if (!Number.isFinite(pctValue) || !pctText.endsWith("%")) return pctText;
  if (pctValue > CRITICAL_PCT) return fg("error", pctText);
  if (pctValue > WARNING_PCT) return fg("warning", pctText);
  return pctText;
}

function buildContextParts(
  contextPercent: string | undefined,
  tokens: string | undefined,
): string[] {
  const parts: string[] = [];
  const [usedRaw, windowRaw] = String(tokens ?? "0").split("/");
  const used = Number.parseInt(usedRaw ?? "0", 10);
  const windowTokens = Number.parseInt(windowRaw ?? "0", 10);

  let pctText = contextPercent ?? "";
  if (!pctText && Number.isFinite(used) && Number.isFinite(windowTokens) && windowTokens > 0) {
    pctText = `${Math.round((used / windowTokens) * 100)}%`;
  } else if (!pctText && Number.isFinite(used) && used > 0) {
    pctText = formatTokens(used);
  }

  if (pctText) {
    parts.push(colorizePercent(pctText));
  }
  if (Number.isFinite(windowTokens) && windowTokens > 0) {
    parts.push(`/${formatTokens(windowTokens)}`);
  }
  return parts;
}

function buildModelParts(
  model: string | undefined,
  thinkingLevel: string | undefined,
  routedModel: string | undefined,
): string[] {
  const parts: string[] = [];
  if (model) {
    const slash = model.indexOf("/");
    const provider = slash > 0 ? model.slice(0, slash) : undefined;
    const modelName = provider ? model.slice(slash + 1) : model;
    const segments = [provider ? `${fg("muted", `(${provider})`)} ${modelName}` : model];
    if (thinkingLevel && thinkingLevel !== "off") segments.push(`• ${thinkingLevel}`);
    parts.push(segments.join(" "));
  } else if (thinkingLevel && thinkingLevel !== "off") {
    parts.push(`• ${thinkingLevel}`);
  }
  if (routedModel && routedModel !== model) parts.push(`→ ${routedModel}`);
  return parts;
}

function buildLeftParts(
  usage: StatusBarUsage | undefined,
  contextPercent: string | undefined,
  tokens: string | undefined,
): string[] {
  const parts: string[] = [];
  if (usage) {
    parts.push(...buildUsageParts(usage));
  }
  const ctxParts = buildContextParts(contextPercent, tokens);
  if (ctxParts.length) parts.push(ctxParts.join(""));
  return parts;
}

function buildRightParts(
  model: string | undefined,
  thinkingLevel: string | undefined,
  routedModel: string | undefined,
  toolsExpanded: boolean,
  experimentalFeatures: boolean,
  extensionStatuses: string[],
): string[] {
  const parts: string[] = buildModelParts(model, thinkingLevel, routedModel);
  if (toolsExpanded) parts.push("tools:expanded");
  if (experimentalFeatures) parts.push(fg("dim", "•") + fg("warning", "xp"));
  if (extensionStatuses.length > 0) parts.push(extensionStatuses.join(" "));
  return parts;
}

const StatusBarInner: React.FC<StatusBarProps> = ({
  model,
  tokens,
  contextPercent,
  cwd,
  gitBranch,
  thinkingLevel,
  routedModel,
  usage,
  toolsExpanded = false,
  footer,
  experimentalFeatures = false,
}) => {
  const { columns } = useWindowSize();
  const width = columns || DEFAULT_COLUMNS;

  // --- Dòng trên: pwd (~) + nhánh git -------------------------------------
  const home = process.env.HOME || process.env.USERPROFILE;
  let pwd = cwd ? formatCwdForFooter(cwd, home, nodePath) : ".";
  const footerGitBranch = footer?.git?.branch ?? gitBranch;
  if (footerGitBranch) pwd = `${pwd} (${footerGitBranch})`;
  const line1 = fg("dim", truncateVisual(pwd, width));
  const extensionStatuses = footer?.extensions?.filter((e) => e.active).map((e) => e.status ?? e.name) ?? [];

  // --- Dòng dưới: thống kê bên trái, model bên phải ------------------------
  const leftParts = buildLeftParts(usage, contextPercent, tokens);

  const rightParts = buildRightParts(
    model,
    thinkingLevel,
    routedModel,
    toolsExpanded,
    experimentalFeatures,
    extensionStatuses,
  );

  const { left, right, gap } = composeStatusBarLine({
    left: leftParts.join(" "),
    rightParts,
    columns: width,
  });

  return (
    <Box flexDirection="column" flexShrink={0}>
      <Text>{line1}</Text>
      <Text>{`${left}${" ".repeat(gap)}${right}`}</Text>
    </Box>
  );
};

const StatusBarMemo = memo(StatusBarInner);
export default StatusBarMemo;
export { StatusBarInner, StatusBarMemo as StatusBar };

