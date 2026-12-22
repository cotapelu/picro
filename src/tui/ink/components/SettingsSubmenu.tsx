// SettingsSubmenu - menu con cho cài đặt
// Bắt chước nguyên tắc pi-mono components/settings-submenu.ts:
//   - SelectSubmenu: tiêu đề + mô tả + danh sách chọn, có lọc gõ-tìm
//   - SteppedSubmenu: nhiều bước, mỗi bước phụ thuộc kết quả bước trước
//   - Esc quay lại bước trước; hết bước cuối thì gọi onComplete
// Port sang Ink TSX, khong copy code truc iep.

import React, { useMemo, useState } from "react";
import { Box, Text } from "ink";
import { fg } from "../theme/index.js";
import { SelectList, type SelectItem } from "./SelectList.js";
import { DynamicBorder } from "./DynamicBorder.js";
import { TextInput } from "./TextInput.jsx";
import { DEFAULT_TERMINAL_WIDTH_80 } from "../../../ui-shared/constants.js";

export interface SelectSubmenuProps {
  title: string;
  description?: string;
  options: SelectItem[];
  currentValue?: string;
  onSelect: (value: string) => void;
  onCancel: () => void;
  onHighlight?: (value: string) => void;
  /** Cho phép gõ để lọc mờ. */
  searchable?: boolean;
  width?: number;
}

function renderSubmenuHeader(title: string, description: string | undefined): React.ReactNode {
  return (
    <>
      <Text bold>{fg("accent", title)}</Text>
      {description ? (
        <>
          <Text> </Text>
          <Text>{fg("muted", description)}</Text>
        </>
      ) : null}
      <Text> </Text>
    </>
  );
}

function renderSearchInput(searchable: boolean, query: string, setQuery: React.Dispatch<string>): React.ReactNode {
  return searchable ? (
    <>
      <Text> </Text>
      <TextInput value={query} placeholder="Gõ để lọc…" onChange={setQuery} />
    </>
  ) : null;
}

function renderSelectHint(): React.ReactNode {
  return (
    <>
      <Text> </Text>
      <Text>{fg("dim", "  Enter để chọn · Esc để quay lại")}</Text>
    </>
  );
}

export const SelectSubmenu: React.FC<SelectSubmenuProps> = ({
  title,
  description,
  options,
  currentValue,
  onSelect,
  onCancel,
  onHighlight,
  searchable = false,
  width = DEFAULT_TERMINAL_WIDTH_80,
}) => {
  const [query, setQuery] = useState("");

  const filtered = useMemo(() => {
    if (!query.trim()) return options;
    const q = query.toLowerCase();
    return options.filter((item) =>
      `${item.label} ${item.description ?? ""}`.toLowerCase().includes(q),
    );
  }, [options, query]);

  return (
    <Box flexDirection="column">
      {renderSubmenuHeader(title, description)}
      {renderSearchInput(searchable, query, setQuery)}
      <SelectList
        items={filtered}
        initialValue={currentValue}
        onSelect={(item) => onSelect(item.value)}
        onCancel={onCancel}
        onHighlight={(item) => onHighlight?.(item?.value)}
        width={width}
      />
      {renderSelectHint()}
    </Box>
  );
};

export interface SteppedSubmenuStep {
  /** Khóa lưu giá trị bước này trong context. */
  key: string;
  title: string | ((context: Record<string, string>) => string);
  description: string | ((context: Record<string, string>) => string);
  options: (context: Record<string, string>) => SelectItem[];
  preselect?: (context: Record<string, string>) => string | undefined;
  searchable?: boolean;
}

export interface SteppedSubmenuProps {
  steps: SteppedSubmenuStep[];
  onComplete: (context: Record<string, string>) => void;
  onCancel: () => void;
  initialContext?: Record<string, string>;
  /** Xong bước cuối thì quay lại bước 0 thay vì đóng. */
  loop?: boolean;
  width?: number;
}

function renderStepTitle(
  step: SteppedSubmenuStep,
  context: Record<string, string>,
  stepIndex: number,
  stepsLength: number,
): string {
  const title = typeof step.title === "function" ? step.title(context) : step.title;
  const stepLabel = stepsLength > 1 ? `Bước ${stepIndex + 1}/${stepsLength} · ` : "";
  return `${stepLabel}${title}`;
}

function renderStepDescription(
  step: SteppedSubmenuStep,
  context: Record<string, string>,
  stepIndex: number,
  stepsLength: number,
): string {
  const description =
    typeof step.description === "function" ? step.description(context) : step.description;
  const stepLabel = stepsLength > 1 ? `Bước ${stepIndex + 1}/${stepsLength} · ` : "";
  return `${stepLabel}${description}`;
}

function advanceStep(
  value: string,
  stepIndex: number,
  step: SteppedSubmenuStep,
  context: Record<string, string>,
  stepsLength: number,
  setContext: React.Dispatch<React.SetStateAction<Record<string, string>>>,
  setStepIndex: React.Dispatch<React.SetStateAction<number>>,
  onComplete: (context: Record<string, string>) => void,
  loop: boolean,
  onCancel: () => void,
): void {
  const nextContext = { ...context, [step.key]: value };
  setContext(nextContext);
  if (stepIndex < stepsLength - 1) {
    setStepIndex(stepIndex + 1);
    return;
  }
  onComplete({ ...nextContext });
  if (loop) {
    setContext({});
    setStepIndex(0);
  } else {
    onCancel();
  }
}

function backStep(
  stepIndex: number,
  step: SteppedSubmenuStep,
  context: Record<string, string>,
  setContext: React.Dispatch<React.SetStateAction<Record<string, string>>>,
  setStepIndex: React.Dispatch<React.SetStateAction<number>>,
  onCancel: () => void,
): void {
  if (stepIndex > 0) {
    const next = { ...context };
    delete next[step.key];
    setContext(next);
    setStepIndex(stepIndex - 1);
  } else {
    onCancel();
  }
}

export const SteppedSubmenu: React.FC<SteppedSubmenuProps> = ({
  steps,
  onComplete,
  onCancel,
  initialContext,
  loop = false,
  width = DEFAULT_TERMINAL_WIDTH_80,
}) => {
  const [stepIndex, setStepIndex] = useState(0);
  const [context, setContext] = useState<Record<string, string>>({ ...initialContext });

  const step = steps[stepIndex];
  if (!step) {
    onComplete({ ...context });
    return null;
  }

  const title = renderStepTitle(step, context, stepIndex, steps.length);
  const description = renderStepDescription(step, context, stepIndex, steps.length);
  const options = step.options(context);
  const preselect = step.preselect?.(context);

  const handleAdvance = (value: string) => {
    advanceStep(value, stepIndex, step, context, steps.length, setContext, setStepIndex, onComplete, loop, onCancel);
  };

  const handleBack = () => {
    backStep(stepIndex, step, context, setContext, setStepIndex, onCancel);
  };

  return (
    <Box flexDirection="column">
      <DynamicBorder />
      <SelectSubmenu
        title={title}
        description={description}
        options={options}
        currentValue={preselect}
        onSelect={handleAdvance}
        onCancel={handleBack}
        searchable={step.searchable}
        width={width}
      />
      <DynamicBorder />
    </Box>
  );
};
