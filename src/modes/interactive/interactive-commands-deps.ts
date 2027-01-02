// SPDX-License-Identifier: Apache-2.0

/**
 * Shared CommandDeps bag for the interactive slash-command modules
 * (interactive-commands-session / -config / -io). Extracted from
 * interactive-controller-base.ts (iteration 131 slice 4b-2 — God Object split).
 *
 * Field categorization (AGENT_PROFILE mutable-field rule):
 *  - messages/history: getter+setter in the Base wiring (commands reassign them)
 *  - onMessageCallback: getter (read-only inside commands)
 *  - runtime/platform/status/env/fs/_*Deps: stable objects, passed by value
 *  - methods: arrow closures (lazy — read the live instance on call)
 */
import type { AgentSessionRuntimeInterface } from '../../runtime/index.js';
import type { OverlayRequest, SettingRow } from './types.js';
import type { PlatformAdapter } from './utils/platform.js';
import type { EnvReader } from './utils/env.js';
import type { FileSystemAdapter } from './utils/fs.js';
import { type SessionMgmtDeps } from './interactive-session-mgmt.js';
import { type TranscriptDeps } from './interactive-transcript-ops.js';
import { type StatusDeps } from './interactive-status.js';
// Type-only imports (erased at runtime — no value cycle): types defined+exported by base.
import type { ChatMessage, RuntimeStatus, ToastItem } from './interactive-controller-base.js';

export interface CommandDeps {
  runtime: AgentSessionRuntimeInterface;
  platform: PlatformAdapter;
  status: RuntimeStatus;
  env: EnvReader;
  fs: FileSystemAdapter;
  messages: ChatMessage[];
  history: string[];
  onMessageCallback: ((messages: ChatMessage[]) => void) | null;
  addToast: (message: string, type?: ToastItem['type']) => void;
  requestOverlay: (request: OverlayRequest) => void;
  isStreaming: () => boolean;
  resubscribeToRuntime: () => void;
  loadTranscript: () => void;
  copyText: (text: string, okMessage: string) => Promise<void>;
  buildSettingRows: () => SettingRow[];
  shutdown: () => Promise<void>;
  getAuthProviders: () => Array<{ id: string; name: string; hasKey: boolean }>;
  applyTheme: (themeName: string) => Promise<void>;
  _transcriptDeps: TranscriptDeps;
  _statusDeps: StatusDeps;
  _sessionMgmtDeps: SessionMgmtDeps;
}