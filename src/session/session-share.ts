// Session Share - chia sẻ phiên qua Radius hoặc gist
// Bắt chước pi-mono core/session-share.ts
/* eslint-disable complexity, @typescript-eslint/no-explicit-any */

import { writeFileSync, rmSync, mkdtempSync, readFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { spawn, spawnSync } from "child_process";
import type { AgentSessionInterface } from "../runtime/agent-session-interfaces.js";
// G-05 (GDPR audit): serialize JSONL chung — nguồn duy nhất nằm ở session-export.ts.
import { serializeSessionLines } from "./session-export.js";

const MIN_OAUTH_VALIDITY_MS = 60000;
const RADIUS_GATEWAY = "https://radius.earendil.net";

/**
 * F-21 (AUDIT.md): escape nội dung session vào HTML — session chứa
 * `</pre><script>` không được trở thành script active (bản cũ nhét JSONL thô
 * vào <pre>). Escape & trước để không double-escape.
 */
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * F-21: pattern secret phổ biến — quét TRƯỚC khi upload vì tool output trong
 * session có thể chứa key (liên quan F-35). Phát hiện chỉ là CẢNH BÁO + xác
 * nhận (user là chủ data; pattern có thể false-positive) — không chặn cứng.
 * Regex không có /g để .test() stateless.
 */
export const SECRET_PATTERNS: ReadonlyArray<{ name: string; pattern: RegExp }> = [
  { name: "OpenAI/Anthropic-style key", pattern: /sk-(?:ant-)?[A-Za-z0-9_-]{20,}/ },
  { name: "GitHub token", pattern: /gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{20,}/ },
  { name: "AWS access key", pattern: /AKIA[0-9A-Z]{16}/ },
  { name: "Slack token", pattern: /xox[abpsr]-[A-Za-z0-9-]{10,}/ },
  { name: "Google API key", pattern: /AIza[0-9A-Za-z_-]{35}/ },
  { name: "Private key block", pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
];

/** Trả về tên các nhóm secret pattern xuất hiện trong text (dedup). */
export function scanForSecrets(text: string): string[] {
  const hits: string[] = [];
  for (const { name, pattern } of SECRET_PATTERNS) {
    if (pattern.test(text)) hits.push(name);
  }
  return hits;
}

export interface SessionShareOptions {
  destination?: "radius" | "gist";
}

/** Chia sẻ phiên hiện tại. */
export async function shareSession(
  session: AgentSessionInterface,
  options: SessionShareOptions = {},
  callbacks: {
    showStatus: (message: string) => void;
    showError: (message: string) => void;
    copyToClipboard?: (text: string) => Promise<void>;
    confirm?: (message: string) => Promise<boolean>;
  },
): Promise<void> {
  const tempDir = mkdtempSync(join(tmpdir(), "pi-share-"));
  const jsonlFile = join(tempDir, "session.jsonl");
  const htmlFile = join(tempDir, "session.html");

  try {
    const jsonlText = await exportSessionToJSONL(session, jsonlFile, callbacks);
    if (!jsonlText) return;

    // F-21: quét secret pattern TRƯỚC khi upload (cả radius lẫn gist).
    const secretHits = scanForSecrets(jsonlText);
    if (secretHits.length > 0) {
      const confirmed = await confirmSecretUpload(secretHits, callbacks);
      if (!confirmed) return;
    }

    const destination = options.destination ?? "gist";

    if (destination === "radius") {
      if (await tryShareViaRadius(jsonlFile, session, callbacks)) return;
      callbacks.showError("Radius authentication is not configured. Run '/login radius' first.");
      return;
    }

    // Default to gist
    await shareViaGist(htmlFile, jsonlFile, session, callbacks);
  } finally {
    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }
  }
}

/** Xuất session ra file JSONL, trả về nội dung text hoặc null nếu lỗi. */
async function exportSessionToJSONL(
  session: AgentSessionInterface,
  jsonlFile: string,
  callbacks: {
    showError: (message: string) => void;
  },
): Promise<string | null> {
  try {
    const sessionManager = session.sessionManager as any;
    const entries = sessionManager.getEntries();
    const header = sessionManager.getHeader?.();
    // G-05: expression serialize dùng chung (hành vi byte-identical).
    const lines = serializeSessionLines(entries, header);
    const jsonlText = `${lines.join("\n")}\n`;
    writeFileSync(jsonlFile, jsonlText, "utf8");
    return jsonlText;
  } catch (error: unknown) {
    callbacks.showError(`Failed to export session: ${error instanceof Error ? error.message : "Unknown error"}`);
    return null;
  }
}

/** Xác nhận upload khi phát hiện secret pattern. */
async function confirmSecretUpload(
  secretHits: string[],
  callbacks: {
    showError: (message: string) => void;
    confirm?: (message: string) => Promise<boolean>;
  },
): Promise<boolean> {
  const warning =
    `Phát hiện ${secretHits.length} nhóm pattern giống secret (${secretHits.join(", ")}) trong session. ` +
    `Gist là secret gist nhưng link vẫn có thể bị forwarding — secret có thể lộ. Vẫn tải lên? (y/N)`;
  if (callbacks.confirm) {
    const ok = await callbacks.confirm(warning);
    if (!ok) {
      callbacks.showError("Đã hủy chia sẻ — secret không được upload.");
    }
    return ok;
  }
  // Fail-closed: không có khả năng xác nhận → không upload.
  callbacks.showError(
    `Hủy chia sẻ — phát hiện secret pattern (${secretHits.join(", ")}) và caller không hỗ trợ xác nhận.`,
  );
  return false;
}

/** Thử chia sẻ qua Radius. */
async function tryShareViaRadius(
  jsonlFile: string,
  session: AgentSessionInterface,
  callbacks: { showStatus: (message: string) => void; showError: (message: string) => void; copyToClipboard?: (text: string) => Promise<void> },
): Promise<boolean> {
  // Check if radius provider is available
  const provider = (session as any).modelRuntime?.getProvider?.("radius");
  if (!provider) return false;

  // Get auth token
  const auth = await (session as any).modelRuntime?.getAuth?.("radius", { minOAuthValidityMs: 5 * MIN_OAUTH_VALIDITY_MS });
  const token = auth?.apiKey;
  if (!token) return false;

  callbacks.showStatus("Uploading to Radius...");

  try {
    const body = readFileSync(jsonlFile);
    const shareUrl = await uploadRadiusArtifact(body, token, callbacks);
    callbacks.showStatus(`Share URL: ${shareUrl}`);
    if (callbacks.copyToClipboard) await callbacks.copyToClipboard(shareUrl);
    return true;
  } catch (error: unknown) {
    callbacks.showError(`Failed to upload Radius artifact: ${error instanceof Error ? error.message : "Unknown error"}`);
    return true;
  }
}

/** Tải artifact lên Radius, trả về share URL hoặc ném lỗi. */
async function uploadRadiusArtifact(
  body: Buffer,
  token: string,
  _callbacks: { showStatus: (message: string) => void; showError: (message: string) => void },
): Promise<string> {
  const url = new URL("/v1/artifacts", RADIUS_GATEWAY);
  url.searchParams.set("visibility", "organization");
  url.searchParams.set("title", "Pi session");
  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/x-ndjson",
      "Content-Length": String(body.byteLength),
    },
    body: body as unknown as BodyInit,
  });

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`Failed to upload Radius artifact: ${text || response.statusText}`);
  }

  const json = (await response.json().catch(() => null)) as { artifact?: { canonical_url: string } } | null;
  if (!json?.artifact) {
    throw new Error("Failed to upload Radius artifact: no artifact URL returned");
  }

  return json.artifact.canonical_url;
}

/** Chia sẻ qua GitHub gist. */
async function shareViaGist(
  htmlFile: string,
  jsonlFile: string,
  session: AgentSessionInterface,
  callbacks: { showStatus: (message: string) => void; showError: (message: string) => void; copyToClipboard?: (text: string) => Promise<void> },
): Promise<void> {
  void session;
  // Check gh CLI
  try {
    const authResult = spawnSync("gh", ["auth", "status"], { encoding: "utf-8" });
    if (authResult.status !== 0) {
      callbacks.showError("GitHub CLI is not logged in. Run 'gh auth login' first.");
      return;
    }
  } catch {
    callbacks.showError("GitHub CLI (gh) is not installed. Install it from https://cli.github.com/");
    return;
  }

  // Export HTML — F-21: escape nội dung JSONL; bản cũ nhét thô vào <pre> nên
  // `</pre><script>` trong session thành script active khi xem HTML.
  const htmlContent = `<!DOCTYPE html><html><body><pre>${escapeHtml(readFileSync(jsonlFile, "utf8"))}</pre></body></html>`;
  writeFileSync(htmlFile, htmlContent, "utf8");

  callbacks.showStatus("Creating gist...");

  try {
    const result = await runGhGistCreate(htmlFile);

    if (result.code !== 0) {
      callbacks.showError(`Failed to create gist: ${result.stderr?.trim() || "Unknown error"}`);
      return;
    }

    // F-21: dùng URL gist THẬT từ đầu ra gh — bản cũ dựng URL giả
    // https://pi.dev/share/<id> không tồn tại (user copy về link chết).
    const gistUrl = result.stdout?.trim();
    if (!gistUrl) {
      callbacks.showError("Failed to parse gist URL from gh output");
      return;
    }

    callbacks.showStatus(`Share URL (secret gist): ${gistUrl}`);
    if (callbacks.copyToClipboard) await callbacks.copyToClipboard(gistUrl);
  } catch (error: unknown) {
    callbacks.showError(`Failed to create gist: ${error instanceof Error ? error.message : "Unknown error"}`);
  }
}

/** Chạy `gh gist create`, trả về {stdout, stderr, code}. */
function runGhGistCreate(htmlFile: string): Promise<{ stdout: string; stderr: string; code: number | null }> {
  return new Promise((resolve) => {
    const proc = spawn("gh", ["gist", "create", "--public=false", htmlFile]);
    let stdout = "";
    let stderr = "";
    proc.stdout?.on("data", (data) => { stdout += data.toString(); });
    proc.stderr?.on("data", (data) => { stderr += data.toString(); });
    proc.on("error", (error) => resolve({ stdout, stderr: stderr || error.message, code: null }));
    proc.on("close", (code) => resolve({ stdout, stderr, code }));
  });
}