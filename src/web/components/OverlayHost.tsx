// OverlayHost (Web) — router cửa sổ phụ theo kind. Kind có selector riêng thì
// dùng selector; kind còn lại render bảng JSON từ props (contract JSON-safe).
import React from "react";
import type { HttpControllerBridge } from "../http-controller-bridge.js";
import type { OverlayRequest, SessionInfo } from "../../modes/interactive/controller-bridge.js";
import type { SettingRow } from "../../modes/interactive/types.js";
import { ModelSelector, type WebModelItem } from "./selectors/ModelSelector.js";
import { SessionSelector } from "./selectors/SessionSelector.js";
import { SettingsSelector } from "./selectors/SettingsSelector.js";
import { ThemeSelector } from "./selectors/ThemeSelector.js";

const OVERLAY_JSON_PREVIEW_MAX_CHARS = 4000;
import { ThinkingSelector } from "./selectors/ThinkingSelector.js";
import { TreeSelector } from "./selectors/TreeSelector.js";
import { ForkSelector } from "./selectors/ForkSelector.js";
import { HelpOverlay } from "./selectors/HelpOverlay.js";
import { TrustOverlay } from "./selectors/TrustOverlay.js";
import { LoginOverlay } from "./selectors/LoginOverlay.js";

const overlayBox: React.CSSProperties = {
  position: "fixed",
  inset: 0,
  background: "rgba(1,4,9,.7)",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  zIndex: 10,
};

const panel: React.CSSProperties = {
  background: "#0d1117",
  border: "1px solid #30363d",
  borderRadius: 8,
  padding: 16,
  minWidth: 360,
  maxWidth: "80vw",
  maxHeight: "80vh",
  overflow: "auto",
};

function renderModelOverlay(bridge: HttpControllerBridge, props: Record<string, any>): React.ReactNode {
  return (
    <ModelSelector
      bridge={bridge}
      models={(props["models"] as WebModelItem[]) ?? []}
      current={props["current"] as string | undefined}
    />
  );
}

function renderSessionOverlay(bridge: HttpControllerBridge, props: Record<string, any>): React.ReactNode {
  return (
    <SessionSelector
      bridge={bridge}
      sessions={(props["sessions"] as SessionInfo[]) ?? []}
    />
  );
}

function renderSettingsOverlay(bridge: HttpControllerBridge, props: Record<string, any>): React.ReactNode {
  return <SettingsSelector bridge={bridge} settings={(props["settings"] as SettingRow[]) ?? []} />;
}

function renderThemeOverlay(bridge: HttpControllerBridge, props: Record<string, any>): React.ReactNode {
  return (
    <ThemeSelector
      bridge={bridge}
      themes={(props["themes"] as string[]) ?? []}
      current={props["current"] as string | undefined}
    />
  );
}

function renderThinkingOverlay(bridge: HttpControllerBridge, props: Record<string, any>): React.ReactNode {
  return (
    <ThinkingSelector
      bridge={bridge}
      levels={(props["levels"] as string[]) ?? []}
      current={props["current"] as string | undefined}
    />
  );
}

function renderTreeOverlay(bridge: HttpControllerBridge, props: Record<string, any>): React.ReactNode {
  return (
    <TreeSelector
      bridge={bridge}
      tree={(props["tree"] as unknown[]) ?? []}
      currentLeafId={(props["currentLeafId"] as string | null) ?? null}
    />
  );
}

function renderForkOverlay(bridge: HttpControllerBridge, props: Record<string, any>): React.ReactNode {
  return (
    <ForkSelector
      bridge={bridge}
      messages={(props["messages"] as Array<{ entryId: string; text: string }>) ?? []}
      initialSelectedId={props["initialSelectedId"] as string | undefined}
    />
  );
}

function renderTrustOverlay(bridge: HttpControllerBridge, props: Record<string, any>): React.ReactNode {
  return (
    <TrustOverlay
      bridge={bridge}
      cwd={props["cwd"] as string | undefined}
      projectTrusted={props["projectTrusted"] === true}
    />
  );
}

/** Bảng JSON dự phòng — mọi overlay props đều serializable. */
function GenericOverlay({ request, onClose }: { request: OverlayRequest; onClose: () => void }) {
  return (
    <div style={overlayBox} onClick={onClose} data-testid="web-overlay">
      <div style={panel} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 8 }}>
          <b>Cửa sổ: {request.kind}</b>
          <button onClick={onClose} style={{ background: "transparent", color: "#8b949e", border: 0, cursor: "pointer" }}>
            ✕ (Esc)
          </button>
        </div>
        <pre style={{ fontSize: 12, color: "#8b949e" }}>
          {JSON.stringify(request.props ?? {}, null, 2).slice(0, OVERLAY_JSON_PREVIEW_MAX_CHARS)}
        </pre>
      </div>
    </div>
  );
}

type OverlayBodyRenderer = (
  bridge: HttpControllerBridge,
  props: Record<string, any>,
) => React.ReactNode;

const OVERLAY_BODY_RENDERERS: Partial<Record<OverlayRequest["kind"], OverlayBodyRenderer>> = {
  model: (bridge, props) => renderModelOverlay(bridge, props),
  session: (bridge, props) => renderSessionOverlay(bridge, props),
  settings: (bridge, props) => renderSettingsOverlay(bridge, props),
  theme: (bridge, props) => renderThemeOverlay(bridge, props),
  thinking: (bridge, props) => renderThinkingOverlay(bridge, props),
  tree: (bridge, props) => renderTreeOverlay(bridge, props),
  fork: (bridge, props) => renderForkOverlay(bridge, props),
  help: () => <HelpOverlay />,
  login: (bridge, props) => <LoginOverlay bridge={bridge} mode={props["mode"] as string | undefined} />,
  trust: (bridge, props) => renderTrustOverlay(bridge, props),
};

function renderOverlayBody(
  bridge: HttpControllerBridge,
  overlay: OverlayRequest,
  props: Record<string, any>,
): React.ReactNode | null {
  const renderer = OVERLAY_BODY_RENDERERS[overlay.kind];
  if (renderer === undefined) return null;
  return renderer(bridge, props);
}

export const OverlayHost: React.FC<{
  bridge: HttpControllerBridge;
  overlay: OverlayRequest;
}> = ({ bridge, overlay }) => {
  const props = overlay.props ?? {};
  const body = renderOverlayBody(bridge, overlay, props);

  if (!body) return <GenericOverlay request={overlay} onClose={() => bridge.handleEscape()} />;

  return (
    <div style={overlayBox} onClick={() => bridge.handleEscape()} data-testid={`web-overlay-${overlay.kind}`}>
      <div style={panel} onClick={(e) => e.stopPropagation()}>
        {body}
      </div>
    </div>
  );
};

export default OverlayHost;
