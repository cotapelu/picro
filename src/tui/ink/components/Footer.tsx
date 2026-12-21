// Footer - port ý tưởng từ pi-mono footer.ts
// Hiển thị pwd, token stats, context usage, model, git branch
// Viết lại bằng Ink TSX, không copy code
import React, { useState, useEffect } from "react";
import { Box, Text } from "ink";
import { formatContextPercent, formatTokensUsage } from "../../../utils/context-usage.js";
import type { AgentSessionRuntimeInterface } from "../../../runtime/index.js";

const STATUS_UPDATE_INTERVAL_MS = 2000;

interface FooterProps {
  runtime?: AgentSessionRuntimeInterface;
}

export const Footer: React.FC<FooterProps> = ({ runtime }) => {
  const [status, setStatus] = useState({
    cwd: ".",
    model: "unknown",
    tokens: "0/0",
    contextPercent: "0%",
    contextWindow: 0,
    isProcessing: false,
    sessionName: "",
  });

  useEffect(() => {
    if (!runtime) return;
    const update = () => {
      try {
        const cwd = runtime.cwd || ".";
        const settings = runtime.settings || {};
        const defaultProvider = settings.getDefaultProvider?.() || "unknown";
        const defaultModel = settings.getDefaultModel?.() || "none";

        // Get actual context usage from runtime (uses actual LLM context, not full history)
        const usage = runtime.getActualContextUsage?.() ?? runtime.getContextUsage?.();

        setStatus({
          cwd,
          model: `${defaultProvider}/${defaultModel}`,
          tokens: usage ? formatTokensUsage(usage) : "0/0",
          contextPercent: usage ? formatContextPercent(usage.percent) : "0%",
          contextWindow: usage?.contextWindow ?? 0,
          isProcessing: false,
          sessionName: settings.getSessionName?.() || "",
        });
      } catch {
        setStatus({
          cwd: ".",
          model: "unknown",
          tokens: "0/0",
          contextPercent: "0%",
          contextWindow: 0,
          isProcessing: false,
          sessionName: "",
        });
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