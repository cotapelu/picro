/**
 * Context Window Overflow Handler
 *
 * Automatically truncates conversation history to fit within model's context window.
 * Strategy: remove oldest messages entirely (no partial truncation) to preserve structure.
 */

import type { Message, Tool } from './types.js';

/**
 * Rough token estimation: 1 token ≈ 3 characters (conservative).
 *
 * The old 4 chars/token heuristic UNDER-estimates for Vietnamese (diacritics =
 * multi-byte UTF-8) and code (braces, quotes, punctuation). Under-estimation
 * means the system thinks context fits when it actually overflows, so it
 * sends an oversized payload to the LLM provider → HTTP 400.
 *
 * We intentionally over-estimate slightly to truncate earlier rather than
 * risk sending a request the provider rejects.
 */
function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3);
}

/** Approx base64 image token cost — conservative over-estimate to truncate early. */
const IMAGE_APPROX_TOKEN_COST = 85;

/**
 * Estimate tokens for a single message
 */
function estimateMessageTokens(msg: Message): number {
  let tokens = 0;
  if (typeof msg.content === 'string') {
    tokens += estimateTokens(msg.content);
  } else {
    tokens += estimateBlockTokens(msg.content);
  }
  // Add overhead for role and formatting (roughly 5 tokens)
  tokens += 5;
  return tokens;
}

/** Estimate tokens from an array of content blocks. */
function estimateBlockTokens(blocks: any[]): number {
  let tokens = 0;
  for (const block of blocks) {
    const b = block as any;
    if (b.type === 'text') {
      tokens += estimateTokens(b.text);
    } else if (b.type === 'image') {
      tokens += IMAGE_APPROX_TOKEN_COST;
    } else if (b.type === 'thinking') {
      tokens += estimateTokens(b.thinking);
    } else if (b.type === 'toolCall') {
      tokens += estimateTokens(b.name);
      tokens += estimateTokens(JSON.stringify(b.arguments ?? {}));
    } else if (b.type === 'toolResult') {
      tokens += estimateToolResultTokens(b);
    }
  }
  return tokens;
}

/** Estimate tokens for a toolResult block. */
function estimateToolResultTokens(b: any): number {
  if (typeof b.text === 'string') {
    return estimateTokens(b.text);
  }
  if (typeof b.content === 'string') {
    return estimateTokens(b.content);
  }
  return estimateTokens(JSON.stringify(b));
}

/**
 * Estimate total tokens in context
 */
export function estimateContextTokens(context: {
  systemPrompt?: string;
  messages: Message[];
}): number {
  let total = 0;
  if (context.systemPrompt) total += estimateTokens(context.systemPrompt);
  for (const msg of context.messages) {
    total += estimateMessageTokens(msg);
  }
  return total;
}

function findStartIdx(
  messages: Message[],
  messageTokens: number[],
  currentTokens: number,
  availableForMessages: number,
): { startIdx: number; currentTokens: number } {
  let startIdx = 0;
  let tokens = currentTokens;
  while (startIdx < messages.length - 1) {
    const tokensAtStart = messageTokens[startIdx];
    if (tokensAtStart === undefined) break;
    const tokensIfRemoved = tokens - tokensAtStart;
    if (tokensIfRemoved <= availableForMessages) {
      tokens = tokensIfRemoved;
      startIdx++;
    } else {
      break;
    }
  }

  // If still too large, drop more messages even if it leaves only one
  while (startIdx < messages.length && tokens > availableForMessages) {
    if (messages.length - startIdx <= 1) break; // Keep at least one message
    const tokensAtStart = messageTokens[startIdx];
    if (tokensAtStart === undefined) break;
    tokens -= tokensAtStart;
    startIdx++;
  }

  return { startIdx, currentTokens: tokens };
}

/**
 * Truncate context to fit within maxTokens
 *
 * Strategy:
 * 1. Keep system prompt intact
 * 2. Remove oldest messages one by one (FIFO) until we fit
 * 3. Always keep at least the most recent user message
 * 4. Never partially truncate a message (to preserve structure for transformMessages)
 * 5. If a single message is too large, we still keep it (caller must handle)
 *
 * @returns Truncated context (or original if already fits)
 */
function truncateSystemPrompt(
  systemPrompt: string | undefined,
  availableTokens: number,
): string {
  const maxChars = Math.max(0, availableTokens * 4);
  return maxChars > 0 ? systemPrompt?.slice(-maxChars) || '' : '';
}

function computeStartIdx(
  messages: Message[],
  currentTokens: number,
  availableForMessages: number,
): number {
  const messageTokens = messages.map(estimateMessageTokens);
  const { startIdx } = findStartIdx(messages, messageTokens, currentTokens, availableForMessages);
  return startIdx;
}

function computeTruncationParams(
  context: { systemPrompt?: string; messages: Message[]; tools?: Tool[] },
  maxTokens: number,
  reservedOutputTokens: number,
): { availableTokens: number; currentTokens: number; systemPromptTokens: number; availableForMessages: number } {
  const availableTokens = maxTokens - reservedOutputTokens;
  const currentTokens = estimateContextTokens(context);
  const systemPromptTokens = context.systemPrompt ? estimateTokens(context.systemPrompt) : 0;
  const availableForMessages = availableTokens - systemPromptTokens;
  return { availableTokens, currentTokens, systemPromptTokens, availableForMessages };
}

function truncateSystemPromptOnly(
  context: { systemPrompt?: string; messages: Message[]; tools?: Tool[] },
  availableTokens: number,
): { systemPrompt?: string; messages: Message[]; tools?: Tool[] } {
  return {
    systemPrompt: truncateSystemPrompt(context.systemPrompt, availableTokens),
    messages: [],
    tools: context.tools,
  };
}

export function truncateContext(
  context: { systemPrompt?: string; messages: Message[]; tools?: Tool[] },
  maxTokens: number,
  /** Tokens to reserve for the model response — comes from model.maxTokens. */
  reservedOutputTokens: number
): { systemPrompt?: string; messages: Message[]; tools?: Tool[] } {
  const params = computeTruncationParams(context, maxTokens, reservedOutputTokens);

  if (params.currentTokens <= params.availableTokens) {
    return context; // No truncation needed
  }

  // Clone to avoid mutating original
  const messages = [...context.messages];

  if (params.availableForMessages <= 0) {
    // System prompt alone exceeds context - must truncate it to a snippet.
    // Chú ý: slice(-0) === slice(0) trả về NGUYÊN chuỗi — phải guard maxChars > 0.
    return truncateSystemPromptOnly(context, params.availableTokens);
  }

  const startIdx = computeStartIdx(messages, params.currentTokens, params.availableForMessages);

  // Final check: if the remaining message(s) still exceed limit, we have to keep them anyway
  // (can't partially truncate). In practice, models have large context windows so this is rare.

  let truncatedMessages = messages.slice(startIdx);

  // --------------------------------------------------------------------------
  // Tool-call / tool-result pairing repair
  // --------------------------------------------------------------------------
  // OpenAI-compatible providers reject a request with HTTP 400 when:
  //   * a tool result references a tool_call_id that was never sent, or
  //   * an assistant message advertises tool_calls without any result.
  // FIFO truncation above can orphan either side (e.g. drop an old assistant
  // message that carried tool_call ids while keeping its tool results). Repair
  // by dropping orphaned tool results. The complementary direction
  // (assistant call without result) is repaired by transformMessages().
  truncatedMessages = truncateOrphanedToolResults(truncatedMessages);

  return {
    systemPrompt: context.systemPrompt,
    messages: truncatedMessages,
    tools: context.tools,
  };
}

/**
 * Collect the set of tool_call ids advertised by assistant messages.
 */
function collectAssistantCallIds(messages: Message[]): Set<string> {
  const ids = new Set<string>();
  for (const m of messages) {
    if (m.role === "assistant" && Array.isArray(m.content)) {
      for (const b of m.content) {
        if (b.type === "toolCall" && b.id) ids.add(b.id);
      }
    }
  }
  return ids;
}

/**
 * Drop tool results whose tool_call_id has no matching assistant tool_call in
 * the kept messages. Keeps the conversation valid for OpenAI-compatible
 * providers (a tool result without a preceding call → HTTP 400).
 */
function truncateOrphanedToolResults(messages: Message[]): Message[] {
  const keptCallIds = collectAssistantCallIds(messages);
  return messages.filter((m) => {
    if (m.role === "toolResult" && m.toolCallId) {
      return keptCallIds.has(m.toolCallId);
    }
    return true;
  });
}

/**
 * Smart truncation that preserves conversation structure.
 * This is a thin wrapper; complex preservation is handled by transformMessages.
 */
export function smartTruncate(
  context: { systemPrompt?: string; messages: Message[]; tools?: Tool[] },
  maxTokens: number,
  reservedOutputTokens: number
): { systemPrompt?: string; messages: Message[]; tools?: Tool[] } {
  return truncateContext(context, maxTokens, reservedOutputTokens);
}
