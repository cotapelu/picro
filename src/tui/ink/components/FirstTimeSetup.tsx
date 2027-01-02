// FirstTimeSetup - hộp thoại chào mừng lần đầu chạy
// Bắt chước nguyên tắc pi-mono components/first-time-setup.ts:
//   - Bước 1: chọn chủ đề (System/Dark/Light) kèm xem trước
//   - Bước 2: opt-in chia sẻ dữ liệu ẩn danh
//   - Dựng lại toàn bộ hộp thoại mỗi lần đổi để xem trước màu
//   - Esc để bỏ qua cả thiết lập
// Port sang Ink TSX, khon copy code truc iep.

import React, { useState } from "react";
import { Box, Text, useInput } from "ink";
import { getTheme } from "../theme/index.js";
import { DynamicBorder } from "./DynamicBorder.js";
import { DEFAULT_TERMINAL_WIDTH_80 } from "../../../ui-shared/constants.js";

const THEME_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "system", label: "System (theo màu terminal)" },
  { value: "dark", label: "Tối" },
  { value: "light", label: "Sáng" },
];

const ANALYTICS_OPTIONS: Array<{ value: boolean; label: string }> = [
  { value: true, label: "Chia sẻ dữ liệu ẩn danh" },
  { value: false, label: "Không chia sẻ" },
];

export interface FirstTimeSetupResult {
  theme: string;
  shareAnalytics: boolean;
}

export interface FirstTimeSetupProps {
  onThemePreview: (themeName: string) => void;
  onSubmit: (result: FirstTimeSetupResult) => void;
  onCancel: () => void;
  width?: number;
}

function moveSelection(
  step: "theme" | "analytics",
  delta: number,
  themeIndex: number,
  analyticsIndex: number,
  setThemeIndex: React.Dispatch<React.SetStateAction<number>>,
  setAnalyticsIndex: React.Dispatch<React.SetStateAction<number>>,
  onThemePreview: (themeName: string) => void,
): void {
  void analyticsIndex;
  if (step === "theme") {
    const next = Math.max(0, Math.min(THEME_OPTIONS.length - 1, themeIndex + delta));
    if (next !== themeIndex) {
      setThemeIndex(next);
      const option = THEME_OPTIONS[next];
      if (option !== undefined) onThemePreview(option.value);
    }
  } else {
    setAnalyticsIndex((i) => Math.max(0, Math.min(ANALYTICS_OPTIONS.length - 1, i + delta)));
  }
}

function renderOptionList(
  labels: string[],
  index: number,
  t: ReturnType<typeof getTheme>,
): React.ReactNode[] {
  return labels.map((label, i) => {
    const isSelected = i === index;
    return (
      <Text key={`${i}-${label}`}>
        {isSelected ? `${t.fg("accent", "→ ")}${t.fg("accent", label)}` : `  ${t.fg("text", label)}`}
      </Text>
    );
  });
}

function handleFirstTimeSetupKey(
  data: string,
  key: any,
  step: "theme" | "analytics",
  setStep: React.Dispatch<React.SetStateAction<"theme" | "analytics">>,
  themeIndex: number,
  analyticsIndex: number,
  setThemeIndex: React.Dispatch<React.SetStateAction<number>>,
  setAnalyticsIndex: React.Dispatch<React.SetStateAction<number>>,
  onThemePreview: (themeName: string) => void,
  onSubmit: (result: FirstTimeSetupResult) => void,
  onCancel: () => void,
): void {
  if (matchesEscape(data, key)) {
    onCancel();
    return;
  }
  if (key.return || data === "\n") {
    if (step === "theme") {
      setStep("analytics");
    } else {
      const themeOption = THEME_OPTIONS[themeIndex];
      const analyticsOption = ANALYTICS_OPTIONS[analyticsIndex];
      if (themeOption === undefined || analyticsOption === undefined) return;
      onSubmit({
        theme: themeOption.value,
        shareAnalytics: analyticsOption.value,
      });
    }
    return;
  }
  if (key.upArrow || data === "k") moveSelection(step, -1, themeIndex, analyticsIndex, setThemeIndex, setAnalyticsIndex, onThemePreview);
  if (key.downArrow || data === "j") moveSelection(step, 1, themeIndex, analyticsIndex, setThemeIndex, setAnalyticsIndex, onThemePreview);
}

function renderFirstTimeSetupContent(
  step: "theme" | "analytics",
  themeIndex: number,
  analyticsIndex: number,
  t: ReturnType<typeof getTheme>,
  width: number,
): React.ReactNode {
  return (
    <Box flexDirection="column" width={width}>
      <DynamicBorder />
      <Text bold>{t.fg("accent", "Chào mừng dùng picro, trợ lý lập trình tối giản.")}</Text>
      <Text> </Text>
      {step === "theme" ? (
        <>
          <Text>{t.fg("text", "Chọn chủ đề.")}</Text>
          <Text> </Text>
          {renderOptionList(THEME_OPTIONS.map((o) => o.label), themeIndex, t)}
        </>
      ) : (
        <>
          <Text>{t.fg("text", "Có muốn chia sẻ dữ liệu ẩn danh không?")}</Text>
          <Text>{t.fg("muted", "Bật chia sẻ sẽ lưu một mã định danh trong settings.json và gửi thống kê ẩn danh. Bạn có thể tắt lại bất cứ lúc trong settings.json.")}</Text>
          <Text> </Text>
          {renderOptionList(ANALYTICS_OPTIONS.map((o) => o.label), analyticsIndex, t)}
        </>
      )}
      <Text> </Text>
      <Text>{t.fg("dim", step === "theme" ? "  ↑↓ chọn · Enter tiếp tục · Esc bỏ qua" : "  ↑↓ chọn · Enter hoàn tất · Esc bỏ qua")}</Text>
      <DynamicBorder />
    </Box>
  );
}

export const FirstTimeSetup: React.FC<FirstTimeSetupProps> = ({
  onThemePreview,
  onSubmit,
  onCancel,
  width = DEFAULT_TERMINAL_WIDTH_80,
}) => {
  const t = getTheme();
  const [step, setStep] = useState<"theme" | "analytics">("theme");
  const [themeIndex, setThemeIndex] = useState(0);
  const [analyticsIndex, setAnalyticsIndex] = useState(0);

  useInput((data, key) => {
    handleFirstTimeSetupKey(data, key, step, setStep, themeIndex, analyticsIndex, setThemeIndex, setAnalyticsIndex, onThemePreview, onSubmit, onCancel);
  });

  return renderFirstTimeSetupContent(step, themeIndex, analyticsIndex, t, width);
};

function matchesEscape(data: string, key: { ctrl?: boolean; meta?: boolean }): boolean {
  return data === "\u001b" && !key.ctrl && !key.meta;
}
