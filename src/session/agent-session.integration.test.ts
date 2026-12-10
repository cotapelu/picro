// SPDX-License-Identifier: Apache-2.0
/**
 * Integration tests for AgentSession.
 *
 * These tests exercise the full agent session lifecycle:
 * - Session creation
 * - Prompt → response flow
 * - Model switching
 * - Event subscription
 * - Session persistence (save/load)
 *
 * Uses a mock LLM provider to avoid real API calls.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { existsSync, mkdirSync, rmSync, readFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { AgentSession } from './agent-session.js';
import { SessionManager } from './session-manager.js';
import { SettingsManager } from '../runtime/settings-manager.js';
import { DefaultModelRegistry } from './model-registry.js';
import { DefaultResourceLoader } from '../runtime/resource-loader.js';
import { AuthStorage } from './auth-storage.js';
import { ExtensionRunner } from '../extensions/runner.js';
import { createExtensionRuntime } from '../extensions/runner.js';
import { Agent } from '../agent/agent.js';
import { ToolExecutor } from '../agent/tool-executor.js';
import { ContextBuilder } from '../agent/context-manager.js';
import { EventEmitter } from '../events/event-emitter.js';
import type { Model } from '../llm/index.js';

// Mock LLM that returns a simple response without tool calls
function createMockLLM(response: string, toolCalls: any[] = []) {
  return async (prompt: string, tools: any[], options?: any): Promise<any> => {
    return {
      content: response,
      stopReason: 'stop',
      usage: { input: 100, output: 50, totalTokens: 150, cost: { input: 0, output: 0, total: 0 } },
      toolCalls,
    };
  };
}

// Mock LLM with sequential responses
function createSequentialMockLLM(responses: string[]) {
  let idx = 0;
  return async (prompt: string, tools: any[], options?: any): Promise<any> => {
    const response = responses[idx % responses.length];
    idx++;
    return {
      content: response,
      stopReason: 'stop',
      usage: { input: 100, output: 50, totalTokens: 150, cost: { input: 0, output: 0, total: 0 } },
      toolCalls: [],
    };
  };
}

/**
 * Streaming twin of createSequentialMockLLM.
 *
 * The session now drives the streaming path, so tests that only inject a
 * non-streaming provider via setLLMProvider() no longer supply any LLM at all.
 * setModel() reassigns both llmComplete and llmStream, so the stream provider
 * must be injected AFTER setModel for it to survive.
 *
 * Yields the same contract as openai-compatible.ts: one `output` object per
 * request, mutated in place, passed as `partial` on every event.
 */
function createSequentialMockStreamLLM(responses: string[]) {
  let idx = 0;
  return async function* (_prompt: string, _tools: any[]) {
    const text = responses[idx % responses.length];
    idx += 1;
    const partial: any = { role: 'assistant', content: [], stopReason: 'stop', timestamp: Date.now() };
    yield { type: 'start', partial };
    partial.content.push({ type: 'text', text });
    yield { type: 'text_delta', contentIndex: 0, delta: text, partial };
    yield { type: 'done', reason: 'stop', message: partial };
  };
}

/** Extract the assistant turn's text, so assertions check the answer not just the shape. */
function assistantText(turn: any): string {
  const blocks = Array.isArray(turn?.content) ? turn.content : [];
  return blocks
    .filter((b: any) => b?.type === 'text' && typeof b.text === 'string')
    .map((b: any) => b.text)
    .join('');
}

// Minimal test model
const mockModel: Model = {
  id: 'mock-model',
  name: 'Mock Model',
  api: 'openai',
  provider: 'openai',
  baseUrl: 'https://api.openai.com',
  reasoning: false,
  input: ['text'],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 128000,
  maxTokens: 4096,
};

// Helper to create a complete services setup
async function createTestServices(testDir: string) {
  const agentDir = join(testDir, '.pi', 'agent');
  mkdirSync(agentDir, { recursive: true });

  const authStorage = AuthStorage.create(join(agentDir, 'auth.json'));
  const settingsManager = SettingsManager.create(testDir, agentDir);
  // Stubbed modelRegistry that accepts any model
  const modelRegistry = {
    hasConfiguredAuth: () => true,
    getApiKeyAndHeaders: async () => ({ ok: true, apiKey: 'test', headers: {} }),
  } as any;
  const resourceLoader = new DefaultResourceLoader({ cwd: testDir, agentDir, settingsManager });

  return {
    authStorage,
    settingsManager,
    modelRegistry,
    resourceLoader,
    agentDir,
  };
}

// Helper to create Agent with simple tools (bash, read, write, edit, ls)
function createTestAgent(cwd: string, customTools?: any[]) {
  // We'll use ToolExecutor directly to build tools
  const toolExecutor = new ToolExecutor();
  // Register tools would be done via AgentSession
  return new Agent(undefined, [], {
    maxRounds: 5,
    verbose: false,
    toolTimeout: 30000,
    cacheResults: false,
    toolExecutionStrategy: 'parallel',
    contextBuilder: { maxTokens: 128000, reservedTokens: 4096, minMessages: 5, enableMemoryInjection: true },
    executor: { timeout: 30000, cacheEnabled: false, toolExecutionStrategy: 'parallel' },
    enableLogging: false,
    steeringMode: 'dequeue-one',
    followUpMode: 'dequeue-one',
    debug: false,
    compaction: { enabled: true, autoCompact: true },
  });
}

describe('AgentSession Integration', () => {
  let testDir: string;
  let services: any;
  let sessionManager: SessionManager;
  let agent: Agent;
  let session: AgentSession;

  beforeEach(async () => {
    testDir = join(tmpdir(), `picro-integration-${Date.now()}`);
    mkdirSync(testDir, { recursive: true });

    services = await createTestServices(testDir);
    sessionManager = SessionManager.continueRecent(testDir, services.settingsManager.getSessionDir() ?? join(services.agentDir, 'sessions'));
    agent = createTestAgent(testDir);

    session = new AgentSession({
      agent,
      sessionManager,
      settingsManager: services.settingsManager,
      cwd: testDir,
      resourceLoader: services.resourceLoader,
      modelRegistry: services.modelRegistry,
    });
  });

  afterEach(() => {
    try {
      rmSync(testDir, { recursive: true, force: true });
    } catch {}
  });

  describe('session lifecycle', () => {
    it('should create session with empty state', () => {
      // Session starts with no model set
      // but agent session should be initialized
      expect(session).toBeDefined();
    });

    it('should set model and emit event', async () => {
      const events: any[] = [];
      session.subscribe((ev) => events.push(ev));

      await session.setModel(mockModel);

      expect(events.some(e => e.type === 'model_change')).toBe(true);
    });
  });

  describe('prompt flow', () => {
    it('should run a simple prompt and produce answer', async () => {
      const llmProvider = createMockLLM('Hello, I am AI.');
      await session.setModel(mockModel);
      agent.setLLMProvider(llmProvider);
      agent.setStreamProvider(createSequentialMockStreamLLM(['Hello, I am AI.']) as any);

      // Send a prompt
      await session.prompt('Hi');

      // Check state via agent
      const state = session.agent.getState();
      expect(state.history.length).toBeGreaterThan(0);
      const last = state.history[state.history.length - 1];
      expect(last.role).toBe('assistant');
      expect(assistantText(last)).toBe('Hello, I am AI.');
    });
  });

  describe('event subscription', () => {
    it('should receive events during execution', async () => {
      const llmProvider = createMockLLM('Result');
      await session.setModel(mockModel);
      agent.setLLMProvider(llmProvider);
      agent.setStreamProvider(createSequentialMockStreamLLM(['Result']) as any);

      const events: any[] = [];
      session.subscribe((ev) => events.push(ev));

      await session.prompt('Test');

      expect(events.length).toBeGreaterThan(0);
      expect(events.some(e => e.type === 'agent_start')).toBe(true);
      expect(events.some(e => e.type === 'agent_end')).toBe(true);
    });
  });

  describe('session persistence', () => {
    it('should record entries in session manager', async () => {
      const llmProvider = createMockLLM('Answer');
      await session.setModel(mockModel);
      agent.setLLMProvider(llmProvider);
      agent.setStreamProvider(createSequentialMockStreamLLM(['Answer']) as any);
      await session.prompt('First');

      // The session manager should have recorded entries
      const branch = sessionManager.getBranch();
      expect(branch.length).toBeGreaterThan(0);

      // We can create a new AgentSession using the same manager and it should still have entries
      const newSession = new AgentSession({
        agent: createTestAgent(testDir),
        sessionManager: sessionManager,
        settingsManager: services.settingsManager,
        cwd: testDir,
        resourceLoader: services.resourceLoader,
        modelRegistry: services.modelRegistry,
      });
      // New session's manager has same branch
      expect(newSession['sessionManager'].getBranch().length).toBeGreaterThan(0);
    });

    it('should maintain context across multiple prompts (multi-turn)', async () => {
      // Mock LLM that returns responses sequentially. Both providers are needed:
      // setModel() reassigns both, so inject them in this order.
      const llmProvider = createSequentialMockLLM(['Nice to meet you!', 'Your name is Alice.']);
      const streamProvider = createSequentialMockStreamLLM(['Nice to meet you!', 'Your name is Alice.']);
      await session.setModel(mockModel);
      agent.setLLMProvider(llmProvider as any);
      agent.setStreamProvider(streamProvider as any);

      // First prompt: introduce
      await session.prompt('My name is Alice');
      const state1 = session.agent.getState();
      const len1 = state1.history.length; // capture immediately
      expect(len1).toBe(2);
      expect(state1.history[1].role).toBe('assistant');
      // The answer must actually be the mock's, not an empty error turn. This is
      // what the old assertion hid: it counted history length, and an empty
      // assistant turn was recorded even when the LLM call failed.
      expect(assistantText(state1.history[1])).toBe('Nice to meet you!');

      // Second prompt: ask about name
      await session.prompt('What is my name?');
      const state2 = session.agent.getState();
      const len2 = state2.history.length;
      // After second prompt: should have 2 more messages
      expect(len2).toBe(4);
      expect(assistantText(state2.history[3])).toBe('Your name is Alice.');
      // Ensure history grew
      expect(len2).toBeGreaterThan(len1);
    });
  });
});
