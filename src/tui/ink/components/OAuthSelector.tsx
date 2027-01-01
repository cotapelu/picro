// OAuthSelector - chọn nhà cung cấp và phương thức xác thực
// Bắt chước nguyên tắc pi-mono components/oauth-selector.ts:
//   - Mỗi nhà cung cấp có thể hiện nhiều phương thức (oauth / api_key)
//   - Hậu tố mô tả trạng thái: "✓ configured", "env: XXX", "• not configured"
//   - Đánh dấu ✦ cho nhà cung cấp đối tác
//   - Ô tìm kiếm lọc mờ; nhà cung cấp đối tác được tô màu thương hiệu
// Port sang Ink TSX, khon copy code truc iep.

import React, { useMemo, useState } from "react";
import { Box, Text, useInput } from "ink";
import { getTheme } from "../theme/index.js";
import { DynamicBorder } from "./DynamicBorder.js";
import { TextInput } from "./TextInput.js";
import { fuzzyFilter } from "../../../ui-shared/fuzzy/Fuzzy.js";
import { formatAuthType, formatAuthStatus, type AuthType, type AuthSelectorProvider } from "../../../ui-shared/select/auth-format.js";
import { isPrintableText } from "../core/input-chunk.js";
import { DEFAULT_TERMINAL_WIDTH } from "../../../ui-shared/constants.js";
export { formatAuthType, formatAuthStatus } from "../../../ui-shared/select/auth-format.js";
export type { AuthType, AuthSelectorProvider } from "../../../ui-shared/select/auth-format.js";

const MAX_VISIBLE = 8;

function renderOAuthProviderRow(
  provider: AuthSelectorProvider,
  isSelected: boolean,
  showTypes: boolean,
  t: ReturnType<typeof getTheme>,
): React.ReactNode {
  const cursor = isSelected ? t.fg("accent", "→ ") : "  ";
  const partner = provider.preferred ? t.fg("muted", " ✦") : "";
  const typeLabel = showTypes
    ? t.fg("muted", ` [${formatAuthType(provider.authType, provider.subscription)}]`)
    : "";
  const status = formatAuthStatus(provider, t);
  const name = isSelected ? t.fg("accent", provider.name) : t.fg("text", provider.name);
  return (
    <Text key={`${provider.id}-${provider.authType}`}>
      {cursor}
      {name}
      {partner}
      {typeLabel}
      {status}
    </Text>
  );
}

function handleOAuthSelectorKey(
  data: string,
  key: any,
  query: string,
  setQuery: React.Dispatch<React.SetStateAction<string>>,
  selected: number,
  setSelected: React.Dispatch<React.SetStateAction<number>>,
  filtered: AuthSelectorProvider[],
  clamped: number,
  onSelect: (providerId: string, authType: AuthType) => void,
  onCancel: () => void,
): void {
  void query;
  void selected;
  if (matchesEscape(data, key)) {
    onCancel();
    return;
  }
  if (key.return) {
    const provider = filtered[clamped];
    if (provider) onSelect(provider.id, provider.authType);
    return;
  }
  if (key.upArrow) setSelected((i) => (i <= 0 ? filtered.length - 1 : i - 1));
  if (key.downArrow) setSelected((i) => (i >= filtered.length - 1 ? 0 : i + 1));
  if (key.backspace) setQuery((q) => q.slice(0, -1));
  if (!key.ctrl && isPrintableText(data)) setQuery((q) => q + data);
}

export const OAuthSelector: React.FC<{
  mode: "login" | "logout";
  providers: AuthSelectorProvider[];
  onSelect: (providerId: string, authType: AuthType) => void;
  onCancel: () => void;
  initialSearch?: string;
  width?: number;
}> = ({ mode, providers, onSelect, onCancel, initialSearch, width = DEFAULT_TERMINAL_WIDTH }) => {
  const t = getTheme();
  const [query, setQuery] = useState(initialSearch ?? "");
  const [selected, setSelected] = useState(0);
  const showTypes = useMemo(() => new Set(providers.map((p) => p.authType)).size > 1, [providers]);

  const filtered = useMemo(
    () =>
      query.trim()
        ? fuzzyFilter(providers, query, (p) => `${p.name} ${p.id} ${p.authType} ${p.methodName ?? ""}`)
        : providers,
    [providers, query],
  );

  const clamped = Math.max(0, Math.min(selected, filtered.length - 1));
  const start = Math.max(0, Math.min(clamped - Math.floor(MAX_VISIBLE / 2), filtered.length - MAX_VISIBLE));
  const visible = filtered.slice(start, start + MAX_VISIBLE);

  useInput((data, key) => {
    handleOAuthSelectorKey(data, key, query, setQuery, selected, setSelected, filtered, clamped, onSelect, onCancel);
  });

  const title = mode === "login" ? "Chọn nhà cung cấp để cấu hình:" : "Chọn nhà cung cấp để đăng xuất:";

  return (
    <Box flexDirection="column" width={width}>
      <DynamicBorder />
      <Text bold>{t.fg("accent", title)}</Text>
      <Text> </Text>
      <TextInput value={query} placeholder="Tìm nhà cung cấp…" onChange={setQuery} />
      <Text> </Text>
      {visible.length === 0 ? (
        <Text>{t.fg("muted", "  Không có nhà cung cấp")}</Text>
      ) : (
        visible.map((provider, offset) => {
          const index = start + offset;
          const isSelected = index === clamped;
          return renderOAuthProviderRow(provider, isSelected, showTypes, t);
        })
      )}
      {start > 0 || visible.length < filtered.length ? (
        <Text>{t.fg("muted", `  (${clamped + 1}/${filtered.length})`)}</Text>
      ) : null}
      <Text> </Text>
      <DynamicBorder />
    </Box>
  );
};

function matchesEscape(data: string, key: { ctrl?: boolean; meta?: boolean }): boolean {
  return data === "\u001b" && !key.ctrl && !key.meta;
}
