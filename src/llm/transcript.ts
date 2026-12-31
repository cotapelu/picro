/**
 * Transcript tool-state helpers.
 *
 * Replays the tool deltas carried by system messages (`toolsAdded`/`toolsRemoved`)
 * to compute the tool set visible at any point in a conversation, and diffs two
 * tool sets into a declaration. Mirrors the semantics the agent loop needs without
 * depending on any external package.
 */

import type { Tool } from "./types.js";

/** Minimal shape of a transcript entry that may carry tool deltas. */
export interface ToolStateMessage {
  role: string;
  toolsAdded?: unknown[];
  toolsRemoved?: unknown[];
}

/** Reference to a tool by name only (used when a tool stops being available). */
export interface ToolReference {
  name: string;
}

/** Delta between two complete tool states. */
export interface ToolStateChanges {
  toolsAdded: Tool[];
  toolsRemoved: ToolReference[];
}

function toolName(entry: unknown): string | undefined {
  if (entry && typeof entry === "object" && "name" in entry) {
    const name = (entry as { name?: unknown }).name;
    return typeof name === "string" ? name : undefined;
  }
  return undefined;
}

function isSystemMessage(message: ToolStateMessage): boolean {
  return message.role === "system";
}

/** Strip runtime-only fields; keep only the declaration the model sees. */
export function toToolDeclaration(tool: Partial<Tool> & { name: string }): Tool {
  const declaration: Tool = {
    name: tool.name,
    description: typeof tool.description === "string" ? tool.description : "",
    parameters: tool.parameters === undefined ? {} : (JSON.parse(JSON.stringify(tool.parameters)) as Tool["parameters"]),
  };
  return declaration;
}

/** Whether two tools declare the same interface to the model. */
export function declarationsEqual(left: Tool, right: Tool): boolean {
  return JSON.stringify(toToolDeclaration(left)) === JSON.stringify(toToolDeclaration(right));
}

/** Resolve the tools available after applying every transcript delta in order. */
export function getCurrentTools(messages: readonly ToolStateMessage[]): Tool[] {
  const tools = new Map<string, Tool>();
  for (const message of messages) {
    if (!isSystemMessage(message)) continue;
    applyToolStateMessage(message, tools);
  }
  return [...tools.values()];
}

/** Apply one system message's tool removals then additions. */
function applyToolStateMessage(message: ToolStateMessage, tools: Map<string, Tool>): void {
  for (const entry of message.toolsRemoved ?? []) {
    const name = toolName(entry);
    if (name !== undefined) tools.delete(name);
  }
  for (const entry of message.toolsAdded ?? []) {
    const name = toolName(entry);
    if (name !== undefined) tools.set(name, entry as Tool);
  }
}

/**
 * Compare two complete tool states. A changed definition is a removal followed
 * by an addition.
 */
export function getToolStateChanges(
  previous: readonly Tool[],
  current: readonly Tool[],
): ToolStateChanges {
  const previousTools = new Map(previous.map((tool) => [tool.name, tool]));
  const currentTools = new Map(current.map((tool) => [tool.name, tool]));
  return {
    toolsAdded: current
      .filter((tool) => {
        const previousTool = previousTools.get(tool.name);
        return previousTool === undefined || !declarationsEqual(previousTool, tool);
      })
      .map(toToolDeclaration),
    toolsRemoved: previous
      .filter((tool) => {
        const currentTool = currentTools.get(tool.name);
        return currentTool === undefined || !declarationsEqual(tool, currentTool);
      })
      .map((tool) => ({ name: tool.name })),
  };
}
