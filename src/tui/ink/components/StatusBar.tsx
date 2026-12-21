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

  // --- Dòng dưới: thống kê bên trái, model bên phải ------------------------
  const leftParts: string[] = [];
  if (usage) {
    if (usage.input) leftParts.push(`↑${formatTokens(usage.input)}`);
    if (usage.output) leftParts.push(`↓${formatTokens(usage.output)}`);
    if (usage.cacheRead) leftParts.push(`R${formatTokens(usage.cacheRead)}`);
    if (usage.cacheWrite) leftParts.push(`W${formatTokens(usage.cacheWrite)}`);
    if ((usage.cacheRead > 0 || usage.cacheWrite > 0) && usage.cacheHitPercent !== undefined) {
      leftParts.push(`CH${usage.cacheHitPercent.toFixed(1)}%`);
    }
    if (usage.cost > 0) leftParts.push(`$${usage.cost.toFixed(3)}`);
  }

  // Context: "31.6%/1.0M" = contextPercent / cửa sổ token.
  // contextPercent luôn được hiện khi có (kể cả "0%"); thiếu thì tự tính từ used/window.
  const [usedRaw, windowRaw] = String(tokens ?? "0").split("/");
  const used = Number.parseInt(usedRaw ?? "0", 10);
  const windowTokens = Number.parseInt(windowRaw ?? "0", 10);
  let pctText = contextPercent ?? "";
  if (!pctText && Number.isFinite(used) && Number.isFinite(windowTokens) && windowTokens > 0) {
    pctText = `${Math.round((used / windowTokens) * 100)}%`;
  } else if (!pctText && Number.isFinite(used) && used > 0) {
    pctText = formatTokens(used);
  }
  const ctxParts: string[] = [];
  if (pctText) {
    const pctValue = Number.parseFloat(pctText.replace("%", ""));
    const colored = Number.isFinite(pctValue) && pctText.endsWith("%")
      ? pctValue > CRITICAL_PCT
        ? fg("error", pctText)
        : pctValue > WARNING_PCT
          ? fg("warning", pctText)
          : pctText
      : pctText;
    ctxParts.push(colored);
  }
  if (Number.isFinite(windowTokens) && windowTokens > 0) {
    ctxParts.push(`/${formatTokens(windowTokens)}`);
  }
  if (ctxParts.length) leftParts.push(ctxParts.join(""));

  // Phải: "(provider) model • thinkingLevel"; provider = đoạn trước dấu "/" đầu tiên.
  const rightParts: string[] = [];
  if (model) {
    const slash = model.indexOf("/");
    const provider = slash > 0 ? model.slice(0, slash) : undefined;
    const modelName = provider ? model.slice(slash + 1) : model;
    const segments = [provider ? `${fg("muted", `(${provider})`)} ${modelName}` : model];
    if (thinkingLevel && thinkingLevel !== "off") segments.push(`• ${thinkingLevel}`);
    rightParts.push(segments.join(" "));
  } else if (thinkingLevel && thinkingLevel !== "off") {
    rightParts.push(`• ${thinkingLevel}`);
  }
  if (routedModel && routedModel !== model) rightParts.push(`→ ${routedModel}`);
  if (toolsExpanded) rightParts.push("tools:expanded");
  if (experimentalFeatures) rightParts.push(fg("dim", "•") + fg("warning", "xp"));

  const extensionStatuses = footer?.extensions?.filter((e) => e.active).map((e) => e.status ?? e.name) ?? [];
  if (extensionStatuses.length > 0) rightParts.push(extensionStatuses.join(" "));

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

