// LoginDialog - hộp thoại đăng nhập nhà cung cấp
// Bắt chước nguyên tắc pi-mono components/login-dialog.ts:
//   - Viền động hai đầu, tiêu đề, vùng nội dung thay đổi được
//   - Ô nhập cho callback server / API key (onSubmitInput)
//   - onComplete báo kết quả cho cha
// Ghi chú: luồng hiện URL/mã xác thực (showAuth/showDeviceCode) chưa được
// luồng đăng nhập hiện tại gọi; khi cần, xem AuthUrl + copyAuthUrl trong
// AuthUrl.tsx (tiện ích sao chép vẫn còn, đã tách riêng).
// Port sang Ink TSX, khon copy code truc iep.

const DEFAULT_LOGIN_WIDTH = 80;

import React, { useCallback, useState } from "react";
import { Box, Text } from "ink";
import { getTheme } from "../theme/index.js";
import { DynamicBorder } from "./DynamicBorder.js";
import { TextInput } from "./TextInput.js";

export interface DeviceCodeInfo {
  verificationUri: string;
  userCode: string;
  openBrowserOnConfirm?: boolean;
  copyCodeOnConfirm?: boolean;
}

export interface LoginDialogProps {
  providerId: string;
  providerName?: string;
  title?: string;
  /** Báo kết quả: thành công hay hủy. */
  onComplete: (success: boolean, message?: string) => void;
  onSubmitInput?: (value: string) => void;
  width?: number;
}

export const LoginDialog: React.FC<LoginDialogProps> = ({
  providerId,
  providerName,
  title,
  onComplete,
  onSubmitInput,
  width = DEFAULT_LOGIN_WIDTH,
}) => {
  const t = getTheme();
  const [lines] = useState<string[]>([]);
  const [inputMode, setInputMode] = useState<"none" | "input">("none");
  const [inputValue, setInputValue] = useState("");

  const submitInput = useCallback(
    (value: string) => {
      onSubmitInput?.(value);
      setInputMode("none");
    },
    [onSubmitInput],
  );

  const cancel = useCallback(() => onComplete(false, "Đã hủy đăng nhập"), [onComplete]);

  const heading = title ?? `Đăng nhập ${providerName ?? providerId}`;

  return (
    <Box flexDirection="column" width={width}>
      <DynamicBorder />
      <Text bold>{t.fg("accent", heading)}</Text>
      <Text> </Text>
      {lines.map((line, i) => (
        <Text key={`line-${i}`}>{t.fg(line.startsWith("Nhập mã") ? "warning" : "text", line)}</Text>
      ))}
      {inputMode === "input" ? (
        <>
          <Text> </Text>
          <TextInput value={inputValue} onChange={setInputValue} onSubmit={submitInput} onEscape={cancel} />
          <Text>{t.fg("dim", "(Enter để gửi · Esc để hủy)")}</Text>
        </>
      ) : null}
      <Text> </Text>
      <Text>{t.fg("dim", "(Esc để hủy)")}</Text>
      <DynamicBorder />
    </Box>
  );
};
