// ScopedModelsSelector - UI Components
// Extracted from ScopedModelsSelector.tsx

import React from "react";
import { Text } from "ink";
import { ModelItemInput } from "./ScopedModelsSelector.js";
import { getTheme } from "../theme/index.js";
import { getDistinctModelName } from "../core/ModelSearch.js";

interface VisibleItemProps {
  id: string;
  isSelected: boolean;
  model: ModelItemInput | undefined;
  on: boolean;
}

function getCursor(isSelected: boolean, t: ReturnType<typeof getTheme>): string {
  return isSelected ? t.fg("accent", "→ ") : "  ";
}

function getMark(on: boolean, t: ReturnType<typeof getTheme>): string {
  return on ? t.fg("accent", "✓ ") : "  ";
}

function getLabel(model: ModelItemInput | undefined): string {
  return model?.id ?? "";
}

function getNameText(model: ModelItemInput | undefined, t: ReturnType<typeof getTheme>): string {
  const name = model ? getDistinctModelName(model) : undefined;
  return name ? t.fg("muted", ` (${name})`) : "";
}

function getBadge(model: ModelItemInput | undefined, t: ReturnType<typeof getTheme>): string {
  return t.fg("muted", ` [${model?.provider ?? "không rõ"}]`);
}

function renderItemContent(
  isSelected: boolean,
  model: ModelItemInput | undefined,
  on: boolean,
  t: ReturnType<typeof getTheme>,
): string {
  const cursor = getCursor(isSelected, t);
  const mark = getMark(on, t);
  const label = getLabel(model);
  const nameText = getNameText(model, t);
  const badge = getBadge(model, t);
  return isSelected
    ? t.fg("accent", `${cursor}${mark}${label}${nameText}${badge}`)
    : `${cursor}${mark}${model ? label : t.strikethrough(label)}${nameText}${badge}`;
}

export const VisibleItem: React.FC<VisibleItemProps> = ({ id, isSelected, model, on }) => {
  const t = getTheme();
  return <Text key={id}>{renderItemContent(isSelected, model, on, t)}</Text>;
};

interface EmptyStateProps {
  theme: ReturnType<typeof getTheme>;
}

export const EmptyState: React.FC<EmptyStateProps> = ({ theme }) => {
  return <Text>{theme.fg("muted", "  Không có mô hình")}</Text>;
};

interface PaginationInfoProps {
  clamped: number;
  filteredLength: number;
  theme: ReturnType<typeof getTheme>;
}

export const PaginationInfo: React.FC<PaginationInfoProps> = ({ clamped, filteredLength, theme }) => {
  return <Text>{theme.fg("dim", `  (${clamped + 1}/${filteredLength})`)}</Text>;
};

interface FooterProps {
  isDirty: boolean;
  enabled: EnabledIds;
  allIds: string[];
  theme: ReturnType<typeof getTheme>;
}

export type EnabledIds = string[] | null;

function getStatusText(enabled: EnabledIds, allIds: string[]): string {
  const enabledCount = enabled === null ? allIds.length : enabled.length;
  return enabled === null ? "tất cả" : `${enabledCount}/${allIds.length}`;
}

export const Footer: React.FC<FooterProps> = ({ isDirty, enabled, allIds, theme }) => {
  const t = theme;
  const statusText = getStatusText(enabled, allIds);
  return (
    <Text>
      {t.fg("dim", "  Enter đổi · Ctrl+A tất cả · Ctrl+X tắt · Ctrl+B provider · Ctrl+[ ] sắp xếp · Ctrl+S lưu")}
      {isDirty ? t.fg("warning", " (chưa lưu)") : ""}
      {` · ${statusText}`}
    </Text>
  );
};

interface HeaderProps {
  theme: ReturnType<typeof getTheme>;
}

export const Header: React.FC<HeaderProps> = ({ theme }) => {
  const t = theme;
  return (
    <>
      <DynamicBorder />
      <Text bold>{t.fg("accent", "Cấu hình mô hình")}</Text>
      <Text>{t.fg("muted", "Chỉ áp cho phiên. Ctrl+S để lưu vào settings.")}</Text>
      <Text> </Text>
    </>
  );
};

import { DynamicBorder } from "./DynamicBorder.js";