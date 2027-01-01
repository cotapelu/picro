// AppOverlays - cửa sổ phụ (overlay) đang mở do controller yêu cầu.
// Tách từ App.tsx (Iteration 104, max-lines-per-function): renderOverlay +
// mỗi kind một hàm render riêng.

/* eslint-disable complexity, @typescript-eslint/no-explicit-any */

import React from "react";
import { Box } from "ink";
import type { AgentSessionRuntimeInterface } from "../../runtime/index.js";
import type { InteractiveControllerLike } from "./controller-bridge.js";
import { ModelSelector, type ModelItem } from "./components/ModelSelector.js";
import { SessionSelector, type SessionInfo } from "./components/SessionSelector.js";
import { SettingsSelector, type SettingRow } from "./components/SettingsSelector.js";
import { ThemeSelector } from "./components/ThemeSelector.js";
import { ThinkingSelector } from "./components/ThinkingSelector.js";
import { TreeSelector } from "./components/TreeSelector.js";
import { UserMessageSelector } from "./components/UserMessageSelector.js";
import { TrustSelector } from "./components/TrustSelector.js";
import { HelpBody } from "./components/HelpBody.js";
import { LoginPanel } from "./components/LoginPanel.js";

/** Cửa sổ phụ đang mở, thay thế ô nhập. */
export type OverlayKind =
  | "none"
  | "model"
  | "session"
  | "settings"
  | "theme"
  | "thinking"
  | "help"
  | "login"
  | "tree"
  | "fork"
  | "trust";

export interface OverlayRenderOptions {
  kind: OverlayKind;
  props: Record<string, unknown>;
  controller: InteractiveControllerLike;
  runtime: AgentSessionRuntimeInterface;
  width: number;
  onClose: () => void;
}

function renderModelOverlay({ props, controller, runtime, width, onClose }: OverlayRenderOptions): React.ReactNode {
  const all = ((runtime as any).services?.modelRegistry?.getAll?.() ?? []) as Array<{
    id: string;
    provider: string;
    name?: string;
  }>;
  const models: ModelItem[] = all.map((m) => ({ id: m.id, provider: m.provider, name: m.name }));
  // Scoped models của phiên — cùng nguồn với lệnh /scoped-models của
  // controller. Trước đây App KHÔNG truyền ⇒ ModelSelector luôn nhận
  // scopedModels=[] ⇒ Tab đổi phạm vi all↔scoped là tính năng chết.
  const session = (runtime as any).session;
  const scoped: any[] = session?._scopedModels ?? session?.scopedModels ?? [];
  const scopedModels = scoped.map((m: any) => ({ id: m.id, provider: m.provider, name: m.name }));
  return (
    <ModelSelector
      models={models}
      scopedModels={scopedModels}
      currentModel={String(props["current"] ?? "")}
      onSelect={(model) => {
        void controller.runCommand("model", `${model.provider}/${model.id}`);
        onClose();
      }}
      onCancel={onClose}
      width={width}
    />
  );
}

function renderSessionOverlay({ props, controller, width, onClose }: OverlayRenderOptions): React.ReactNode {
  const sessions = (props["sessions"] as SessionInfo[] | undefined) ?? [];
  return (
    <SessionSelector
      sessions={sessions}
      onSelect={(sessionId) => {
        void controller.runCommand("sessions", sessionId);
        onClose();
      }}
      onCancel={onClose}
      onScopeToggle={(all) => {
        void controller.setSessionScope?.(all ? "all" : "current");
      }}
      width={width}
    />
  );
}

function renderSettingsOverlay({ props, controller, width, onClose }: OverlayRenderOptions): React.ReactNode {
  const rows = (props["settings"] as SettingRow[] | undefined) ?? [];
  return (
    <SettingsSelector
      settings={rows}
      onChange={(id, value) => controller.updateSetting?.(id, value)}
      onCancel={onClose}
      width={width}
    />
  );
}

function renderThemeOverlay({ props, controller, width, onClose }: OverlayRenderOptions): React.ReactNode {
  const themes = (props["themes"] as string[] | undefined) ?? ["dark", "light"];
  return (
    <ThemeSelector
      themes={themes}
      currentTheme={String(props["current"] ?? "dark")}
      onSelect={(name) => {
        void controller.runCommand("theme", name);
        onClose();
      }}
      onCancel={onClose}
      width={width}
    />
  );
}

function renderThinkingOverlay({ props, controller, width, onClose }: OverlayRenderOptions): React.ReactNode {
  const levels = (props["levels"] as string[] | undefined) ?? ["off", "minimal", "low", "medium", "high", "xhigh"];
  return (
    <ThinkingSelector
      currentLevel={String(props["current"] ?? "off")}
      availableLevels={levels}
      onSelect={(level) => {
        void controller.runCommand("thinking", level);
        onClose();
      }}
      onCancel={onClose}
      width={width}
    />
  );
}

function renderHelpOverlay({ width, onClose }: OverlayRenderOptions): React.ReactNode {
  return (
    <Box flexDirection="column" width={width}>
      <HelpBody onClose={onClose} />
    </Box>
  );
}

function renderLoginOverlay({ props, controller, width, onClose }: OverlayRenderOptions): React.ReactNode {
  const providers = (props["providers"] as Array<{ id: string; name: string; hasKey: boolean }>) ?? [];
  return (
    <LoginPanel
      providers={providers}
      mode={props["mode"] as string | undefined}
      onSetKey={(provider, apiKey) => void controller.setApiKey?.(provider, apiKey)}
      onRemoveKey={(provider) => void controller.removeApiKey?.(provider)}
      onCancel={onClose}
      width={width}
    />
  );
}

function renderTreeOverlay({ props, controller, runtime, width, onClose }: OverlayRenderOptions): React.ReactNode {
  const tree = (props["tree"] as never[]) ?? [];
  return (
    <TreeSelector
      tree={tree}
      currentLeafId={(props["currentLeafId"] as string | null) ?? null}
      onSelect={(entryId) => {
        const rt = runtime as unknown as {
          navigateTree(id: string): Promise<{ cancelled: boolean }>;
        };
        void rt.navigateTree(entryId).then((result: { cancelled: boolean }) => {
          if (!result.cancelled) {
            controller.loadTranscript?.();
            onClose();
          }
        });
      }}
      onCancel={onClose}
      width={width}
    />
  );
}

function renderForkOverlay({ props, controller, runtime, width, onClose }: OverlayRenderOptions): React.ReactNode {
  const messages = (props["messages"] as Array<{ entryId: string; text: string }> | undefined) ?? [];
  return (
    <UserMessageSelector
      messages={messages.map((m) => ({ id: m.entryId, text: m.text }))}
      initialSelectedId={props["initialSelectedId"] as string | undefined}
      onSelect={async (id) => {
        const result = await runtime.fork(id);
        if (!result.cancelled) {
          controller.loadTranscript?.();
          onClose();
        }
      }}
      onCancel={onClose}
      width={width}
    />
  );
}

function renderTrustOverlay({ props, runtime, width, onClose }: OverlayRenderOptions): React.ReactNode {
  return (
    <TrustSelector
      cwd={String(props["cwd"] ?? runtime.cwd ?? ".")}
      savedDecision={(props["savedDecision"] as null | undefined) ?? null}
      projectTrusted={props["projectTrusted"] === true}
      trustOptions={(props["trustOptions"] as never[]) ?? []}
      onSelect={() => onClose()}
      onCancel={onClose}
      width={width}
    />
  );
}

/** Cửa sổ phụ (overlay) đang mở do controller yêu cầu. */
export function renderOverlay(options: OverlayRenderOptions): React.ReactNode {
  switch (options.kind) {
    case "model": return renderModelOverlay(options);
    case "session": return renderSessionOverlay(options);
    case "settings": return renderSettingsOverlay(options);
    case "theme": return renderThemeOverlay(options);
    case "thinking": return renderThinkingOverlay(options);
    case "help": return renderHelpOverlay(options);
    case "login": return renderLoginOverlay(options);
    case "tree": return renderTreeOverlay(options);
    case "fork": return renderForkOverlay(options);
    case "trust": return renderTrustOverlay(options);
    default:
      return null;
  }
}