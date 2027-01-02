// SPDX-License-Identifier: Apache-2.0
/* eslint-disable complexity, @typescript-eslint/no-explicit-any */
/**
 * Session transfer (export/import) — pure helpers tách từ SessionManager.
 *
 * Toàn bộ hàm ở đây KHÔNG phụ thuộc instance state (input → output), nên
 * chuyển sang module function để SessionManager giữ lớp mỏng. Logic, thông
 * báo lỗi và thứ tự kiểm tra giữ nguyên từng dòng so với bản static cũ
 * (parseSessionJson / decryptSessionData / validateAndBuildEntries /
 * rebuildIndexes / buildSessionExport).
 */

import {
  CURRENT_SESSION_VERSION,
  decryptSessionText,
  encryptSessionTextSecure,
  decryptSessionTextSecure,
} from "./session-manager-helpers.js";
import type {
  SessionEntry,
  SessionHeader,
  FileEntry,
} from "./session-manager-types.js";

/**
 * Parse JSON string. Trả về null nếu nội dung là JSONL (để importSession
 * gọi importFromJsonlText). Ném lỗi nếu không phải JSON và không phải JSONL.
 */
export function parseSessionJson(
  json: string
): Record<string, unknown> | null {
  let wrapper: unknown;
  try {
    wrapper = JSON.parse(json);
  } catch {
    const looksLikeJsonl = json
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .every((line) => line.startsWith("{") && line.endsWith("}"));
    if (!looksLikeJsonl) {
      throw new Error("Invalid JSON");
    }
    return null;
  }
  if (
    typeof wrapper !== "object" ||
    wrapper === null ||
    Array.isArray(wrapper)
  ) {
    throw new Error("Invalid JSON");
  }
  return wrapper as Record<string, unknown>;
}

/**
 * Giải mã nếu session được mã hóa, ngược lại trả về wrapper nguyên bản.
 */
export function decryptSessionData(
  wrapper: Record<string, unknown>,
  password?: string
): Record<string, unknown> {
  const alg = wrapper['alg'];
  const isEncrypted =
    alg === "aes-256-gcm" || alg === "xor" || wrapper['encrypted'] || wrapper['v'] === 1;
  if (!isEncrypted) {
    return wrapper;
  }
  if (!password) {
    throw new Error("Password required for encrypted session");
  }
  if (typeof wrapper['data'] !== "string") {
    throw new Error("Failed to decrypt session: invalid password or corrupted data");
  }
  try {
    // F-22: v2 = AES-256-GCM (throw khi sai password qua auth tag);
    // v1/không alg = XOR legacy (giữ tương thích ngược export cũ).
    const decrypted =
      alg === "aes-256-gcm"
        ? decryptSessionTextSecure(wrapper['data'], password)
        : decryptSessionText(wrapper['data'], password);
    const parsed = JSON.parse(decrypted);
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      throw new Error("Failed to decrypt session: invalid password or corrupted data");
    }
    return parsed as Record<string, unknown>;
  } catch (e) {
    throw new Error(
      "Failed to decrypt session: invalid password or corrupted data",
      { cause: e }
    );
  }
}

/**
 * Validate schema và build mảng entries. Header là bắt buộc.
 */
export function validateAndBuildEntries(
  sessionData: Record<string, unknown>
): FileEntry[] {
  if (
    !sessionData ||
    typeof sessionData !== "object" ||
    !sessionData['header']
  ) {
    throw new Error("Invalid session data: missing header");
  }
  const entries: FileEntry[] = [
    sessionData['header'] as SessionHeader,
  ];
  entries['push'](...((sessionData["entries"] as FileEntry[]) || []));
  return entries;
}

/**
 * Xây dựng indexes (byId, labelsById, labelTimestampsById, leafId) từ entries.
 */
export function rebuildIndexes(entries: FileEntry[]): {
  byId: Map<string, SessionEntry>;
  labelsById: Map<string, string>;
  labelTimestampsById: Map<string, string>;
  leafId: string | null;
} {
  const byId = new Map<string, SessionEntry>();
  const labelsById = new Map<string, string>();
  const labelTimestampsById = new Map<string, string>();
  let leafId: string | null = null;

  for (const entry of entries) {
    if (entry.type === "session") continue;
    byId.set(entry.id, entry);
    leafId = entry.id;
    if (entry.type === "label" && entry.label) {
      labelsById.set(entry.targetId, entry.label);
      labelTimestampsById.set(entry.targetId, entry.timestamp);
    }
  }

  return { byId, labelsById, labelTimestampsById, leafId };
}

/**
 * Dựng payload export (JSON, tùy chọn mã hóa AES-256-GCM). Giữ nguyên
 * F-22 (AUDIT.md): wrapper v1 XOR chỉ còn được ĐỌC khi import, không ghi mới.
 */
export function buildSessionExport(
  header: SessionHeader | null,
  entries: SessionEntry[],
  labelsById: Map<string, string>,
  labelTimestampsById: Map<string, string>,
  encrypt: boolean,
  password?: string,
): string {
  const sessionData = {
    version: CURRENT_SESSION_VERSION,
    header,
    entries,
    labels: Object.fromEntries(labelsById),
    labelTimestamps: Object.fromEntries(labelTimestampsById),
  };

  const json = JSON.stringify(sessionData, null, 2);

  if (encrypt && password) {
    const encrypted = encryptSessionTextSecure(json, password);
    return JSON.stringify({ v: 2, alg: 'aes-256-gcm', data: encrypted });
  }

  return json;
}