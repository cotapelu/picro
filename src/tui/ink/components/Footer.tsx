// Footer - port ý tưởng từ pi-mono footer.ts
// Hiển thị pwd, token stats, context usage, model, git branch
// Viết lại bằng Ink TSX, không copy code
import React, { useState, useEffect } from "react";
import { Box, Text } from "ink";
import { formatContextPercent, formatTokensUsage } from "../../../utils/context-usage.js";
import type { AgentSessionRuntimeInterface } from "../../../runtime/index.js";

const STATUS_UPDATE_INTERVAL_MS = 2000;

function defaultStatus(): FooterStatus {
  return {
    cwd: ".",
    model: "unknown",
    tokens: "0/0",
    contextPercent: "0%",
    contextWindow: 0,
    isProcessing: false,
    sessionName: "",
  };
}

function buildModelInfo(runtime: AgentSessionRuntimeInterface): { model: string; sessionName: string } {
  const settings = runtime.settings;
  const defaultProvider = settings.getDefaultProvider?.() || "unknown";
  const defaultModel = settings.getDefaultModel?.() || "none";
  // getSessionName nằm trên sessionManager, không phải SettingsManager — code cũ
  // gọi trên settings và luôn trả "" nhờ type any (latent bug).
  const sessionName = runtime.sessionManager.getSessionName() ?? "";
  return { model: `${defaultProvider}/${defaultModel}`, sessionName };
}

function buildStatus(runtime: AgentSessionRuntimeInterface): FooterStatus {
  const cwd = runtime.cwd || ".";
  const { model, sessionName } = buildModelInfo(runtime);

  const usage = runtime.getActualContextUsage?.() ?? runtime.getContextUsage?.();
  const tokens = usage ? formatTokensUsage(usage) : "0/0";
  const contextPercent = usage ? formatContextPercent(usage.percent) : "0%";
  const contextWindow = usage?.contextWindow ?? 0;

  return {
    cwd,
    model,
    tokens,
    contextPercent,
    contextWindow,
    isProcessing: false,
    sessionName,
  };
}

interface FooterProps {
  runtime?: AgentSessionRuntimeInterface;
}

type FooterStatus = {
  cwd: string;
  model: string;
  tokens: string;
  contextPercent: string;
  contextWindow: number;
  isProcessing: boolean;
  sessionName: string;
};

export const Footer: React.FC<FooterProps> = ({ runtime }) => {
  const [status, setStatus] = useState<FooterStatus>(defaultStatus());

  useEffect(() => {
    if (!runtime) return;
    let lastStatus: FooterStatus | null = null;
    const update = () => {
      try {
        const next = buildStatus(runtime);
        if (lastStatus && JSON.stringify(next) === JSON.stringify(lastStatus)) {
          return;
        }
        lastStatus = next;
        setStatus(next);
      } catch {
        setStatus(defaultStatus());
      }
    };
    update();
    const interval = setInterval(update, STATUS_UPDATE_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [runtime]);

  return (
    <Box borderStyle="round" borderColor="green" padding={1} flexDirection="row" justifyContent="space-between">
      <Text key="status">
        {status.isProcessing ? "⏳ Processing..." : "● Ready"} | Model: {status.model} | Tokens: {status.tokens} | Context: {status.contextPercent} | CWD: {status.cwd}
      </Text>
    </Box>
  );
}