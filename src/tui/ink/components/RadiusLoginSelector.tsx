// RadiusLoginSelector - menu /login với phương án Radius hoạt hình
// Bắt chước nguyên tắc pi-mono components/radius-login-selector.ts:
//   - Mượn danh sách của ExtensionSelector
//   - Thay dòng Radius đang chọn bằng chữ chảy màu logo
//   - Khi kiểu dòng thay đổi hoặc nhãn wrap, so khớp thất bại thì hiện bình thường
// Port sang Ink TSX, khon copy code truc iep.

import React, { useMemo, useState } from "react";
import { Box, Text, useInput } from "ink";
import { getTheme } from "../theme/index.js";
import { DynamicBorder } from "./DynamicBorder.js";
import { radiusShimmer, startBrandAnimation } from "../../../ui-shared/tool-render/provider-brand.js";
import { CountdownTimer } from "./CountdownTimer.js";
import { DEFAULT_TERMINAL_WIDTH } from "../../../ui-shared/constants.js";

export interface RadiusOption {
  label: string;
  /** Phần chữ cần chảy màu (đầu của label). */
  text: string;
}

export interface RadiusLoginSelectorProps {
  title: string;
  options: string[];
  radiusOption?: RadiusOption;
  onSelect: (option: string) => void;
  onCancel: () => void;
  timeout?: number;
  width?: number;
}

const MAX_VISIBLE = 10;

const calculateVisibleRange = (selected: number, total: number, maxVisible: number) => {
  const start = Math.max(0, Math.min(selected - Math.floor(maxVisible / 2), total - maxVisible));
  return { start, end: Math.min(start + maxVisible, total) };
};

const buildOptionText = (
  option: string,
  index: number,
  selected: number,
  radiusOption: RadiusOption | undefined,
  now: number,
  theme: ReturnType<typeof getTheme>,
): string => {
  const t = theme;
  const isSelected = index === selected;
  const isRadius = radiusOption !== undefined && option === radiusOption.label;
  if (isSelected && isRadius && radiusOption !== undefined) {
    return `${t.fg("accent", "→ ")}${radiusShimmer(radiusOption.text, now, t)}${option.slice(radiusOption.text.length)}`;
  }
  if (isSelected) {
    return `${t.fg("accent", "→ ")}${t.fg("accent", option)}`;
  }
  return `  ${t.fg("text", option)}`;
};

const handleInput = (
  data: string,
  key: { ctrl?: boolean; meta?: boolean; return?: boolean; upArrow?: boolean; downArrow?: boolean },
  options: string[],
  selected: number,
  onSelect: (option: string) => void,
  onCancel: () => void,
  setSelected: React.Dispatch<React.SetStateAction<number>>,
) => {
  if (matchesEscape(data, key)) {
    onCancel();
    return;
  }
  if (key.return === true) {
    const option = options[selected];
    if (option !== undefined && option !== "") onSelect(option);
    return;
  }
  if (key.upArrow === true || data === "k") setSelected((i) => Math.max(0, i - 1));
  if (key.downArrow === true || data === "j") setSelected((i) => Math.min(options.length - 1, i + 1));
};

const OptionList: React.FC<{
  visible: string[];
  start: number;
  selected: number;
  radiusOption: RadiusOption | undefined;
  now: number;
  theme: ReturnType<typeof getTheme>;
}> = ({ visible, start, selected, radiusOption, now, theme }) => (
  visible.map((option, offset) => {
    const index = start + offset;
    const text = buildOptionText(option, index, selected, radiusOption, now, theme);
    return <Text key={`${index}-${option}`}>{text}</Text>;
  })
);

const Indicator: React.FC<{
  show: boolean;
  selected: number;
  total: number;
  theme: ReturnType<typeof getTheme>;
}> = ({ show, selected, total, theme }) =>
  show ? <Text>{theme.fg("muted", `  (${selected + 1}/${total})`)}</Text> : null;

const TimeoutDisplay: React.FC<{
  timeout: number | undefined;
  onCancel: () => void;
}> = ({ timeout, onCancel }) =>
  timeout !== undefined && timeout !== null && timeout > 0 ? (
    <CountdownTimer durationMs={timeout} onTimeout={onCancel} label="tự đóng sau" />
  ) : null;

const Footer: React.FC<{ theme: ReturnType<typeof getTheme> }> = ({ theme }) => (
  <>
    <Text> </Text>
    <Text>{theme.fg("dim", "  ↑↓ chọn · Enter xác nhận · Esc hủy")}</Text>
    <DynamicBorder />
  </>
);

export const RadiusLoginSelector: React.FC<RadiusLoginSelectorProps> = ({
  title,
  options,
  radiusOption,
  onSelect,
  onCancel,
  timeout,
  width = DEFAULT_TERMINAL_WIDTH,
}) => {
  const t = getTheme();
  const [selected, setSelected] = useState(0);
  const [now, setNow] = useState(0);

  // Hoạt hình 50ms/lần chỉ khi mục Radius đang được chọn.
  useMemo(() => {
    if (radiusOption !== undefined && options[selected] === radiusOption.label) {
      const stop = startBrandAnimation(() => setNow(Date.now()), () => options[selected] === radiusOption.label);
      return () => stop();
    }
    return undefined;
  }, [selected, options, radiusOption]);

  useInput((data, key) => {
    handleInput(data, key, options, selected, onSelect, onCancel, setSelected);
  });

  const { start, end } = calculateVisibleRange(selected, options.length, MAX_VISIBLE);
  const visible = options.slice(start, end);
  const showIndicator = start > 0 || end < options.length;

  return (
    <Box flexDirection="column" width={width}>
      <DynamicBorder />
      <Text bold>{t.fg("accent", title)}</Text>
      <Text> </Text>
      <OptionList
        visible={visible}
        start={start}
        selected={selected}
        radiusOption={radiusOption}
        now={now}
        theme={t}
      />
      <Indicator show={showIndicator} selected={selected} total={options.length} theme={t} />
      <TimeoutDisplay timeout={timeout} onCancel={onCancel} />
      <Footer theme={t} />
    </Box>
  );
};

function matchesEscape(data: string, key: { ctrl?: boolean; meta?: boolean }): boolean {
  return data === "\u001b" && key.ctrl !== true && key.meta !== true;
}

export function createLoginMenuSelector(props: RadiusLoginSelectorProps): React.ReactElement {
  return <RadiusLoginSelector {...props} />;
}