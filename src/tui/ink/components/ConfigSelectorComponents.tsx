// ConfigSelector - Render components

import React from "react";
import { Box, Text } from "ink";
import { getTheme } from "../theme/index.js";
import { DynamicBorder } from "./DynamicBorder.js";
import { truncateToWidth } from "../core/index.js";

import type {
  ConfigWriteScope,
  FlatEntry,
} from "../../../ui-shared/select/config-types.js";

import {
  isGroupEntry,
  isSubgroupEntry,
  isItemEntry,
  truncatePath,
  TYPE_LABELS,
} from "./ConfigSelectorHelpers.js";

interface EntryRendererProps {
  entry: FlatEntry;
  index: number;
  clamped: number;
  writeScope: ConfigWriteScope;
  width: number;
  theme: ReturnType<typeof getTheme>;
}

const renderGroup = (entry: FlatEntry, index: number, writeScope: ConfigWriteScope, theme: ReturnType<typeof getTheme>) => {
  if (!isGroupEntry(entry)) return null;
  const t = theme;
  const inherited = writeScope === "project" && entry.group.scope === "user";
  return (
    <Text key={`g-${entry.group.label}-${index}`}>
      {t.fg(inherited ? "dim" : "accent", t.bold(`  ${entry.group.label}${inherited ? " · kế thừa toàn cục" : ""}`))}
    </Text>
  );
};

const renderSubgroup = (entry: FlatEntry, index: number, writeScope: ConfigWriteScope, theme: ReturnType<typeof getTheme>) => {
  if (!isSubgroupEntry(entry)) return null;
  const t = theme;
  const color = writeScope === "project" && entry.group.scope === "user" ? "dim" : "muted";
  return <Text key={`sg-${entry.subgroup.label}-${index}`}>{t.fg(color, `    ${TYPE_LABELS[entry.subgroup.type]}`)}</Text>;
};

const renderItem = (entry: FlatEntry, index: number, clamped: number, writeScope: ConfigWriteScope, width: number, theme: ReturnType<typeof getTheme>) => {
  void writeScope;
  if (!isItemEntry(entry)) return null;
  const t = theme;
  const isSelected = index === clamped;
  const item = entry.item;
  const cursor = isSelected ? "> " : "  ";
  const box = item.enabled ? t.fg("success", "[x]") : t.fg("dim", "[ ]");
  const name = isSelected ? t.bold(item.displayName) : item.displayName;
  const tail = truncatePath(item.path);
  return (
    <Text key={`i-${item.path}-${index}`}>
      {truncateToWidth(`${cursor}    ${box} ${name} ${t.fg("dim", tail)}`, width, "...")}
    </Text>
  );
};

export const EntryRenderer: React.FC<EntryRendererProps> = ({
  entry,
  index,
  clamped,
  writeScope,
  width,
  theme,
}) => {
  if (entry.type === "group") return renderGroup(entry, index, writeScope, theme);
  if (entry.type === "subgroup") return renderSubgroup(entry, index, writeScope, theme);
  return renderItem(entry, index, clamped, writeScope, width, theme);
};

interface HeaderProps {
  theme: ReturnType<typeof getTheme>;
  writeScope: ConfigWriteScope;
  projectModeAvailable: boolean;
}

export const Header: React.FC<HeaderProps> = ({ theme, writeScope, projectModeAvailable }) => {
  const t = theme;
  return (
    <>
      <DynamicBorder />
      <Box flexDirection="row" justifyContent="space-between">
        <Text bold>{t.fg("accent", writeScope === "project" ? "Tài nguyên cục bộ dự án" : "Tài nguyên toàn cục")}</Text>
        <Text>
          {t.fg("dim", projectModeAvailable ? "Tab đổi phạm vi · " : "")}
          {t.fg("dim", "Space bật/tắt")}
          {t.fg("dim", " · Esc đóng")}
        </Text>
      </Box>
      <Text>{t.fg("muted", writeScope === "project" ? ".picro/settings.json" : "~/.picro/agent/settings.json")}</Text>
      <Text> </Text>
    </>
  );
};

interface FlashMessageProps {
  theme: ReturnType<typeof getTheme>;
  flash: string | undefined;
}

export const FlashMessage: React.FC<FlashMessageProps> = ({ theme, flash }) =>
  flash !== undefined && flash !== "" ? (
    <>
      <Text> </Text>
      <Text>{theme.fg("success", `  ${flash}`)}</Text>
    </>
  ) : null;

interface FooterProps {
  theme: ReturnType<typeof getTheme>;
  start: number;
  visible: FlatEntry[];
  filtered: FlatEntry[];
  clamped: number;
}

export const Footer: React.FC<FooterProps> = ({ theme, start, visible, filtered, clamped }) => {
  const t = theme;
  return (
    <>
      {start > 0 || visible.length < filtered.length ? (
        <Text>{t.fg("dim", `  (${clamped + 1}/${filtered.length})`)}</Text>
      ) : null}
      <DynamicBorder />
    </>
  );
};

interface EmptyStateProps {
  theme: ReturnType<typeof getTheme>;
}

export const EmptyState: React.FC<EmptyStateProps> = ({ theme }) => (
  <Text>{theme.fg("muted", "  Không có tài nguyên")}</Text>
);