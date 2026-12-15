// auth-format — bộ định dạng nhãn/ trạng thái xác thực, tách từ
// component OAuthSelector.tsx (thuần, chỉ formatAuthStatus dùng theme
// để tô màu — sẽ tách theme ở bước của LEAD).
import { getTheme } from "../../tui/ink/theme/index.js";

export type AuthType = "oauth" | "api_key";

export interface AuthSelectorProvider {
  id: string;
  name: string;
  authType: AuthType;
  /** Tên phương thức (vd "API key", "OAuth"). */
  methodName?: string;
  status?: { type: AuthType; source?: string };
  /** Đăng nhập subscription hay account. */
  subscription?: boolean;
  /** Nhà cung cấp đối tác. */
  preferred?: boolean;
}

export function formatAuthType(type: AuthType, subscription?: boolean): string {
  if (type === "api_key") return "API key";
  return subscription === false ? "account" : "subscription";
}

/** Hậu tố mô tả cách nhà cung cấp đã được cấu hình. */
export function formatAuthStatus(provider: AuthSelectorProvider): string {
  const t = getTheme();
  if (!provider.status) return t.fg("muted", " • chưa cấu hình");
  if (provider.status.type !== provider.authType) {
    const label = `${formatAuthType(provider.status.type, provider.subscription)} đã cấu hình`;
    return `${t.fg("muted", " • ")}${t.fg("warning", label)}`;
  }
  const source = provider.status.source;
  if (!source || source === "OAuth" || source === "stored credential") {
    return t.fg("success", " ✓ đã cấu hình");
  }
  const isEnv = /^[A-Z][A-Z0-9_]*(?:, [A-Z][A-Z0-9_]*)*$/.test(source);
  return t.fg("success", ` ✓ ${isEnv ? `env: ${source}` : source}`);
}