// LoginPanel — quản lý API key theo provider (overlay /login, /logout).
// Trước đây cả 2 UI đều rơi vào "chưa khả dụng" (overlay rỗng). Panel này
// hiển thị provider THẬT từ contract getAuthProviders và gọi controller
// setApiKey/removeApiKey — không nút giả.
import React, { useState } from "react";
import { Box, Text, useInput } from "ink";
import { fg } from "../theme/index.js";
import { DynamicBorder } from "./DynamicBorder.js";
import { TextInput } from "./TextInput.js";
import { isPrintableText } from "../core/input-chunk.js";
import type { InkKeyFlags } from "../core/InkKeys.js";

const DEFAULT_LOGIN_PANEL_WIDTH = 80;

export interface LoginPanelProps {
  providers: Array<{ id: string; name: string; hasKey: boolean }>;
  mode?: string;
  onSetKey: (provider: string, apiKey: string) => void;
  onRemoveKey: (provider: string) => void;
  onCancel: () => void;
  width?: number;
}

function handleKeyMode(
  input: string,
  keyEvent: InkKeyFlags,
  keyMode: string | null,
  key: string,
  setKeyMode: React.Dispatch<React.SetStateAction<string | null>>,
  setKey: React.Dispatch<React.SetStateAction<string>>,
  onSetKey: (provider: string, apiKey: string) => void,
): boolean {
  if (!keyMode) return false;
  if (keyEvent.escape) {
    setKeyMode(null);
    setKey("");
    return true;
  }
  if (keyEvent.return) {
    if (key.trim()) onSetKey(keyMode, key.trim());
    setKeyMode(null);
    setKey("");
    return true;
  }
  if (keyEvent.backspace) {
    setKey((prev) => prev.slice(0, -1));
    return true;
  }
  if (input && !keyEvent.ctrl && isPrintableText(input)) {
    setKey((prev) => prev + input);
  }
  return true;
}

function handleNormalMode(
  input: string,
  keyEvent: InkKeyFlags,
  selected: number,
  setSelected: React.Dispatch<React.SetStateAction<number>>,
  providers: Array<{ id: string; name: string; hasKey: boolean }>,
  setKeyMode: React.Dispatch<React.SetStateAction<string | null>>,
  onRemoveKey: (provider: string) => void,
  onCancel: () => void,
): void {
  if (keyEvent.upArrow) setSelected((i) => (i <= 0 ? providers.length - 1 : i - 1));
  if (keyEvent.downArrow) setSelected((i) => (i >= providers.length - 1 ? 0 : i + 1));
  if (keyEvent.escape) { onCancel(); return; }
  if (keyEvent.return) {
    const provider = providers[selected];
    if (provider) setKeyMode(provider.id);
  }
  if (keyEvent.ctrl && input === "d") {
    const provider = providers[selected];
    if (provider?.hasKey) onRemoveKey(provider.id);
  }
}

export const LoginPanel: React.FC<LoginPanelProps> = ({
  providers,
  mode,
  onSetKey,
  onRemoveKey,
  onCancel,
  width = DEFAULT_LOGIN_PANEL_WIDTH,
}) => {
  const [selected, setSelected] = useState(0);
  const [keyMode, setKeyMode] = useState<string | null>(null);
  const [key, setKey] = useState("");

  useInput((input, keyEvent) => {
    if (handleKeyMode(input, keyEvent, keyMode, key, setKeyMode, setKey, onSetKey)) return;
    handleNormalMode(input, keyEvent, selected, setSelected, providers, setKeyMode, onRemoveKey, onCancel);
  });

  return (
    <Box flexDirection="column" width={width}>
      <DynamicBorder />
      <Text bold>{fg("accent", mode === "logout" ? "Đăng xuất (xoá API key)" : "Đăng nhập (API key)")}</Text>
      <Text> </Text>
      {providers.map((p, idx) => {
        const isSel = idx === selected;
        const cursor = isSel ? fg("accent", "› ") : "  ";
        const status = p.hasKey ? fg("success", " ✓ đã có key") : fg("muted", " chưa có key");
        const line = `${cursor}${fg(isSel ? "text" : "muted", p.name)} ${fg("dim", `(${p.id})`)}${status}`;
        return <Text key={p.id}>{line}</Text>;
      })}
      <Text> </Text>
      {keyMode ? (
        <>
          <Text>{fg("muted", `API key cho ${keyMode} (Enter lưu · Esc huỷ):`)}</Text>
          <TextInput value={key} onChange={setKey} />
        </>
      ) : (
        <Text>{fg("dim", "Enter: nhập key · Ctrl+D: xoá key · Esc: đóng")}</Text>
      )}
      <DynamicBorder />
    </Box>
  );
};

export default LoginPanel;