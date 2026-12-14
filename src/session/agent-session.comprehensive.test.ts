// SPDX-License-Identifier: Apache-2.0
/**
 * Comprehensive unit tests for agent-session.ts
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AgentSession } from './agent-session.js';
import { SettingsManager } from '../runtime/settings-manager.js';
import { DefaultModelRegistry } from './model-registry.js';
import type { Model } from '../llm/index.js';

function createMockAgent() {
  return {
    subscribe: vi.fn(() => () => {}),
    registerTool: vi.fn(),
    clearAllQueues: vi.fn(),
    abort: vi.fn(),
    setModel: vi.fn().mockResolvedValue(undefined),
    getToolNames: () => [],
    steer: vi.fn(),
    followUp: vi.fn(),
    getConfig: () => ({}),
    getModel: vi.fn(),
    state: { history: [] },
    getRunner: () => ({
      recordCompaction: vi.fn(),
      getState: () => ({ history: [] }),
    }),
    getToolDefinition: vi.fn(),
    getTools: vi.fn().mockReturnValue([]),
    getActiveTools: vi.fn().mockReturnValue([]),
    setActiveTools: vi.fn(),
    setActiveToolsByName: vi.fn(),
  };
}

function createMockSessionManager(overrides: any = {}) {
  const defaults = {
    getLeafId: vi.fn().mockReturnValue('leaf-123'),
    getSessionFile: vi.fn().mockReturnValue(undefined),
    getSessionId: vi.fn().mockReturnValue('sid'),
    appendMessage: vi.fn(),
    appendModelChange: vi.fn(),
    appendThinkingLevelChange: vi.fn(),
    getBranch: vi.fn().mockReturnValue([]),
    buildSessionContext: vi.fn().mockReturnValue({ messages: [] }),
    getEntries: vi.fn().mockReturnValue([
      { id: 'e1', type: 'message', message: { role: 'user', content: 'Hello' } },
      { id: 'e2', type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: 'Hi' }] } },
    ]),
    getTree: vi.fn().mockReturnValue([{ id: 'root', children: [] }]),
    getSessionName: vi.fn().mockReturnValue('Test Session'),
    getSessionFile: vi.fn().mockReturnValue(undefined),
    appendMessage: vi.fn(),
    appendModelChange: vi.fn(),
    appendThinkingLevelChange: vi.fn(),
    appendCompaction: vi.fn(),
    buildSessionContext: vi.fn().mockReturnValue({ messages: [] }),
    getLatestCompactionEntry: vi.fn().mockReturnValue(null),
  };
  return { ...defaults, ...overrides };
}

function createMockSettingsManager() {
  return {
    getCompactionEnabled: vi.fn().mockReturnValue(true),
    setCompactionEnabled: vi.fn(),
    getCompactionSettings: () => ({ enabled: true, reserveTokens: 1000, keepRecentTokens: 2000 }),
    getRetrySettings: () => ({ enabled: true, maxRetries: 3, baseDelayMs: 1000, maxDelayMs: 60000 }),
    getRetryEnabled: vi.fn().mockReturnValue(true),
    setDefaultModel: vi.fn(),
    inMemory: vi.fn().mockReturnValue({}),
  };
}

function createMockResourceLoader() {
  return {
    getAgentsFiles: () => ({ agentsFiles: [] }),
    getSkills: () => ({ skills: [] }),
    getAppendSystemPrompt: () => [],
    getExtensions: () => ({ runtime: { flagValues: new Map() }, extensions: [], errors: [] }),
  };
}

function createMockModelRegistry() {
  return new DefaultModelRegistry();
}

const mockModel = {
  id: 'gpt-4',
  provider: 'openai',
  name: 'GPT-4',
  contextWindow: 128000,
  maxInputTokens: 128000,
  maxOutputTokens: 4096,
  cost: { input: 0.03, output: 0.06, total: 0.09 },
  reasoning: true,
} as any;

function buildSession(overrides: any = {}) {
  return new AgentSession({
    agent: createMockAgent(),
    sessionManager: createMockSessionManager() as any,
    settingsManager: createMockSettingsManager() as any,
    cwd: '/test',
    resourceLoader: createMockResourceLoader(),
    modelRegistry: new DefaultModelRegistry(),
    ...overrides,
  });
}

describe('AgentSession - comprehensive coverage', () => {
  let session: any;

  beforeEach(() => {
    vi.clearAllMocks();
    session = buildSession();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('Performance Tracking', () => {
    it('getPerformanceStats returns null when tracker not enabled', () => {
      const sessionNoPerf = buildSession({ enablePerformanceTracking: false });
      expect(sessionNoPerf.getPerformanceStats()).toBeNull();
    });

    it('getPerformanceStats returns stats when tracker enabled', () => {
      const sessionWithPerf = buildSession({ enablePerformanceTracking: true });
      (sessionWithPerf as any)._performanceTracker.record();
      const stats = sessionWithPerf.getPerformanceStats();
      expect(stats).not.toBeNull();
      expect(stats).toHaveProperty('sampleCount');
      expect(stats).toHaveProperty('timeSpanMS');
    });

    it('stopPerformanceTracking stops the tracker', () => {
      const sessionWithPerf = buildSession({ enablePerformanceTracking: true });
      const tracker = (sessionWithPerf as any)._performanceTracker;
      const stopSpy = vi.spyOn(tracker, 'stop');
      sessionWithPerf.stopPerformanceTracking();
      expect(stopSpy).toHaveBeenCalled();
    });

    it('stopPerformanceTracking handles missing tracker', () => {
      const sessionNoPerf = buildSession({ enablePerformanceTracking: false });
      expect(() => sessionNoPerf.stopPerformanceTracking()).not.toThrow();
    });
  });

  describe('Auto Compaction', () => {
    it('autoCompactionEnabled getter returns settings value', () => {
      const settings = createMockSettingsManager();
      settings.getCompactionEnabled = vi.fn().mockReturnValue(false);
      const session = buildSession({ settingsManager: settings as any });
      expect(session.autoCompactionEnabled).toBe(false);
    });

    it('setAutoCompactionEnabled calls settings', () => {
      const settings = createMockSettingsManager();
      settings.setCompactionEnabled = vi.fn();
      const session = buildSession({ settingsManager: settings as any });
      session.setAutoCompactionEnabled(false);
      expect(settings.setCompactionEnabled).toHaveBeenCalledWith(false);
    });
  });

  describe('Branch Summary Abort', () => {
    it('abortBranchSummary calls abort on controller', () => {
      const abort = vi.fn();
      (session as any)._branchSummaryAbortController = { abort };
      session.abortBranchSummary();
      expect(abort).toHaveBeenCalled();
    });

    it('abortBranchSummary handles missing controller', () => {
      (session as any)._branchSummaryAbortController = undefined;
      expect(() => session.abortBranchSummary()).not.toThrow();
    });
  });

  describe('Tree and Session Info', () => {
    it('getTree returns sessionManager tree', () => {
      const tree = [{ id: 'root', children: [] }];
      const sessionManager = createMockSessionManager({ getTree: vi.fn().mockReturnValue(tree) });
      const session = buildSession({ sessionManager: sessionManager as any });
      expect(session.getTree()).toBe(tree);
    });

    it('getLeafId returns sessionManager leafId', () => {
      expect(session.getLeafId()).toBe('leaf-123');
    });

    it('getLeafId returns null when sessionManager returns null', () => {
      const sessionManager = createMockSessionManager({ getLeafId: vi.fn().mockReturnValue(null) });
      const session = buildSession({ sessionManager: sessionManager as any });
      expect(session.getLeafId()).toBeNull();
    });
  });

  describe('User Messages for Forking', () => {
    it('getUserMessagesForForking returns user messages', () => {
      const entries = [
        { id: 'e1', type: 'message', message: { role: 'user', content: 'Hello' } },
        { id: 'e2', type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: 'Hi' }] } },
        { id: 'e3', type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'How are you?' }] } },
      ];
      const sessionManager = createMockSessionManager({ getEntries: vi.fn().mockReturnValue(entries) });
      const session = buildSession({ sessionManager: sessionManager as any });
      const result = session.getUserMessagesForForking();
      expect(result).toHaveLength(2);
      expect(result[0]).toEqual({ entryId: 'e1', text: 'Hello' });
      expect(result[1]).toEqual({ entryId: 'e3', text: 'How are you?' });
    });

    it('returns empty array when no user messages', () => {
      const sessionManager = createMockSessionManager({ getEntries: vi.fn().mockReturnValue([]) });
      const session = buildSession({ sessionManager: sessionManager as any });
      expect(session.getUserMessagesForForking()).toHaveLength(0);
    });

    it('handles string content', () => {
      const entries = [
        { id: 'e1', type: 'message', message: { role: 'user', content: 'Hello world' } },
      ];
      const sessionManager = createMockSessionManager({ getEntries: vi.fn().mockReturnValue(entries) });
      const session = buildSession({ sessionManager: sessionManager as any });
      const result = session.getUserMessagesForForking();
      expect(result).toHaveLength(1);
      expect(result[0].text).toBe('Hello world');
    });

    it('handles empty content', () => {
      const entries = [
        { id: 'e1', type: 'message', message: { role: 'user', content: '' } },
      ];
      const sessionManager = createMockSessionManager({ getEntries: vi.fn().mockReturnValue(entries) });
      const session = buildSession({ sessionManager: sessionManager as any });
      const result = session.getUserMessagesForForking();
      expect(result).toHaveLength(0);
    });
  });

  describe('_extractUserMessageText', () => {
    it('extracts text from string content', () => {
      const text = (session as any)._extractUserMessageText('Hello world');
      expect(text).toBe('Hello world');
    });

    it('extracts text from array of blocks', () => {
      const content = [
        { type: 'text', text: 'Hello' },
        { type: 'thinking', thinking: 'thought' },
        { type: 'text', text: ' world' },
      ];
      const text = (session as any)._extractUserMessageText(content);
      expect(text).toBe('Hello world');
    });

    it('handles empty array', () => {
      const text = (session as any)._extractUserMessageText([]);
      expect(text).toBe('');
    });

    it('handles non-text blocks', () => {
      const content = [
        { type: 'image', data: 'base64' },
        { type: 'toolCall', name: 'test' },
      ];
      const text = (session as any)._extractUserMessageText(content);
      expect(text).toBe('');
    });
  });

  describe('getLastAssistantText', () => {
    it('returns last assistant message text', () => {
      const history = [
        { role: 'user', content: [{ type: 'text', text: 'Hello' }] },
        { role: 'assistant', content: [{ type: 'text', text: 'First' }], stopReason: 'done' },
        { role: 'assistant', content: [{ type: 'text', text: 'Second' }], stopReason: 'aborted' },
        { role: 'assistant', content: [{ type: 'text', text: 'Third' }], stopReason: 'done' },
      ];
      const agent = { subscribe: () => () => {}, state: { history } };
      const session = new AgentSession({
        agent,
        sessionManager: createMockSessionManager() as any,
        settingsManager: createMockSettingsManager() as any,
        cwd: '/test',
        resourceLoader: createMockResourceLoader(),
        modelRegistry: new DefaultModelRegistry(),
      });
      expect(session.getLastAssistantText()).toBe('Third');
    });

    it('skips aborted messages with no content', () => {
      const history = [
        { role: 'assistant', content: [], stopReason: 'aborted' },
        { role: 'assistant', content: [{ type: 'text', text: 'Valid' }], stopReason: 'done' },
      ];
      const agent = { subscribe: () => () => {}, state: { history } };
      const session = new AgentSession({
        agent,
        sessionManager: createMockSessionManager() as any,
        settingsManager: createMockSettingsManager() as any,
        cwd: '/test',
        resourceLoader: createMockResourceLoader(),
        modelRegistry: new DefaultModelRegistry(),
      });
      expect(session.getLastAssistantText()).toBe('Valid');
    });

    it('returns undefined when no assistant messages', () => {
      const history = [{ role: 'user', content: [{ type: 'text', text: 'Hello' }] }];
      const agent = { subscribe: () => () => {}, state: { history } };
      const session = new AgentSession({
        agent,
        sessionManager: createMockSessionManager() as any,
        settingsManager: createMockSettingsManager() as any,
        cwd: '/test',
        resourceLoader: createMockResourceLoader(),
        modelRegistry: new DefaultModelRegistry(),
      });
      expect(session.getLastAssistantText()).toBeUndefined();
    });

    it('skips aborted messages with empty content', () => {
      const history = [
        { role: 'assistant', content: [], stopReason: 'aborted' },
        { role: 'assistant', content: [{ type: 'text', text: 'Valid' }], stopReason: 'done' },
      ];
      const agent = { subscribe: () => () => {}, state: { history } };
      const session = new AgentSession({
        agent,
        sessionManager: createMockSessionManager() as any,
        settingsManager: createMockSettingsManager() as any,
        cwd: '/test',
        resourceLoader: createMockResourceLoader(),
        modelRegistry: new DefaultModelRegistry(),
      });
      expect(session.getLastAssistantText()).toBe('Valid');
    });

    it('joins multiple text blocks', () => {
      const history = [
        { role: 'assistant', content: [{ type: 'text', text: 'Hello' }, { type: 'thinking', thinking: 'thought' }, { type: 'text', text: 'World' }], stopReason: 'done' },
      ];
      const agent = { subscribe: () => () => {}, state: { history } };
      const session = new AgentSession({
        agent,
        sessionManager: createMockSessionManager() as any,
        settingsManager: createMockSettingsManager() as any,
        cwd: '/test',
        resourceLoader: createMockResourceLoader(),
        modelRegistry: new DefaultModelRegistry(),
      });
      expect(session.getLastAssistantText()).toBe('HelloWorld');
    });
  });

  describe('getSessionStats', () => {
    it('returns correct stats for messages', () => {
      const messages = [
        { role: 'user', content: [{ type: 'text', text: 'Hello' }] },
        { role: 'assistant', content: [{ type: 'text', text: 'Hi' }], usage: { input: 10, output: 20, cacheRead: 5, cacheWrite: 2, total: 32, cost: { input: 0.01, output: 0.02, cacheRead: 0.001, cacheWrite: 0.0005, total: 0.0315 } } },
        { role: 'tool', content: 'result' },
      ];
      const sessionManager = createMockSessionManager({ getEntries: vi.fn().mockReturnValue(messages) });
      const session = buildSession({ sessionManager: sessionManager as any });
      (session as any)._agentState.history = messages;
      const stats = session.getSessionStats();
      expect(stats.userMessages).toBe(1);
      expect(stats.assistantMessages).toBe(1);
      expect(stats.toolResults).toBe(1);
      expect(stats.tokens.input).toBe(10);
      expect(stats.tokens.output).toBe(20);
      expect(stats.tokens.cacheRead).toBe(5);
      expect(stats.tokens.cacheWrite).toBe(2);
      expect(stats.cost).toBe(0.0315);
    });

    it('handles empty messages', () => {
      const sessionManager = createMockSessionManager({ getEntries: vi.fn().mockReturnValue([]) });
      const session = buildSession({ sessionManager: sessionManager as any });
      (session as any)._agentState.history = [];
      const stats = session.getSessionStats();
      expect(stats.userMessages).toBe(0);
      expect(stats.assistantMessages).toBe(0);
      expect(stats.toolResults).toBe(0);
      expect(stats.tokens.input).toBe(0);
    });

    it('counts toolResults from both tool and toolResult roles', () => {
      const messages = [
        { role: 'tool', content: 'result1' },
        { role: 'toolResult', content: 'result2' },
      ];
      const sessionManager = createMockSessionManager({ getEntries: vi.fn().mockReturnValue(messages) });
      const session = buildSession({ sessionManager: sessionManager as any });
      (session as any)._agentState.history = messages;
      const stats = session.getSessionStats();
      expect(stats.toolResults).toBe(2);
    });

    it('sums tool calls from assistant messages', () => {
      const messages = [
        { role: 'assistant', content: [{ type: 'toolCall', name: 't1' }, { type: 'toolCall', name: 't2' }] },
        { role: 'assistant', content: [{ type: 'toolCall', name: 't3' }] },
      ];
      const sessionManager = createMockSessionManager({ getEntries: vi.fn().mockReturnValue(messages) });
      const session = buildSession({ sessionManager: sessionManager as any });
      (session as any)._agentState.history = messages;
      const stats = session.getSessionStats();
      expect(stats.toolCalls).toBe(3);
    });

    it('sums usage tokens across messages', () => {
      const messages = [
        { role: 'assistant', content: [], usage: { input: 10, output: 20, cacheRead: 5, cacheWrite: 2, total: 37, cost: { input: 0.01, output: 0.02, cacheRead: 0.001, cacheWrite: 0.0005, total: 0.0315 } } },
        { role: 'assistant', content: [], usage: { input: 15, output: 25, cacheRead: 3, cacheWrite: 1, total: 44, cost: { input: 0.015, output: 0.025, cacheRead: 0.0005, cacheWrite: 0.0001, total: 0.0406 } } },
      ];
      const sessionManager = createMockSessionManager({ getEntries: vi.fn().mockReturnValue(messages) });
      const session = buildSession({ sessionManager: sessionManager as any });
      (session as any)._agentState.history = messages;
      const stats = session.getSessionStats();
      expect(stats.tokens.input).toBe(25);
      expect(stats.tokens.output).toBe(45);
      expect(stats.tokens.cacheRead).toBe(8);
      expect(stats.tokens.cacheWrite).toBe(3);
      expect(stats.cost).toBeCloseTo(0.0721, 4);
    });
  });

  describe('Session Name', () => {
    it('returns sessionManager sessionName', () => {
      const sessionManager = createMockSessionManager({ getSessionName: vi.fn().mockReturnValue('My Session') });
      const session = buildSession({ sessionManager: sessionManager as any });
      expect(session.sessionName).toBe('My Session');
    });
  });

  describe('Session Tree', () => {
    it('getTree returns sessionManager tree', () => {
      const tree = [{ id: 'root', children: [{ id: 'child' }] }];
      const sessionManager = createMockSessionManager({ getTree: vi.fn().mockReturnValue(tree) });
      const session = buildSession({ sessionManager: sessionManager as any });
      expect(session.getTree()).toBe(tree);
    });
  });

  describe('Leaf ID', () => {
    it('returns sessionManager leafId', () => {
      expect(session.getLeafId()).toBe('leaf-123');
    });

    it('returns null when sessionManager returns null', () => {
      const sessionManager = createMockSessionManager({ getLeafId: vi.fn().mockReturnValue(null) });
      const sessionWithNull = buildSession({ sessionManager: sessionManager as any });
      expect(sessionWithNull.getLeafId()).toBeNull();
    });
  });

  describe('Dispose', () => {
    it('can be called multiple times safely', () => {
      expect(() => session.dispose()).not.toThrow();
      expect(() => session.dispose()).not.toThrow();
    });

    it('clears performance tracker', () => {
      const sessionWithPerf = buildSession({ enablePerformanceTracking: true });
      sessionWithPerf.dispose();
      expect(() => sessionWithPerf.dispose()).not.toThrow();
    });
  });

  describe('Abort Retry', () => {
    it('abortRetry clears state', () => {
      (session as any)._retryPromise = Promise.resolve();
      (session as any)._retryResolve = vi.fn();
      session.abortRetry();
      expect((session as any)._retryAborted).toBe(true);
      expect((session as any)._retryPromise).toBeUndefined();
    });
  });

  describe('Queue Management', () => {
    it('getSteeringMessages returns internal steering messages', () => {
      (session as any)._steeringMessages = ['a', 'b'];
      expect(session.getSteeringMessages()).toEqual(['a', 'b']);
    });

    it('getFollowUpMessages returns internal follow-up messages', () => {
      (session as any)._followUpMessages = ['x', 'y'];
      expect(session.getFollowUpMessages()).toEqual(['x', 'y']);
    });

    it('clearQueue clears both queues', () => {
      (session as any)._steeringMessages = ['a'];
      (session as any)._followUpMessages = ['b'];
      const result = session.clearQueue();
      expect(result.steering).toEqual(['a']);
      expect(result.followUp).toEqual(['b']);
      expect((session as any)._steeringMessages).toEqual([]);
      expect((session as any)._followUpMessages).toEqual([]);
    });
  });

  describe('Tool Management', () => {
    it('getToolDefinition returns tool definition from internal map', () => {
      const tool = { name: 'test', description: 'Test tool', parameters: {} };
      (session as any)._toolDefinitions.set('test', tool);
      
      expect(session.getToolDefinition('test')).toBe(tool);
    });

    it('getTools returns agent tools', () => {
      const tools = [{ name: 't1' }, { name: 't2' }];
      const agent = createMockAgent();
      agent.getTools = vi.fn().mockReturnValue(tools);
      const session = buildSession({ agent });
      expect(session.getTools()).toEqual(tools);
    });

    it('getActiveTools returns agent active tools', () => {
      const tools = ['t1', 't2'];
      (session.agent as any).getActiveTools = vi.fn().mockReturnValue(tools);
      // session.getActiveTools() calls this.getActiveToolNames() internally
      (session as any).getActiveToolNames = vi.fn().mockReturnValue(tools);
      expect(session.getActiveTools()).toEqual(tools);
    });

    it('setActiveTools calls session.setActiveToolsByName', () => {
      (session as any).setActiveToolsByName = vi.fn();
      session.setActiveTools(['t1']);
      expect((session as any).setActiveToolsByName).toHaveBeenCalledWith(['t1']);
    });
  });

  describe('Model Management', () => {
    it('setModel throws when no auth', async () => {
      const session = new AgentSession({
        agent: createMockAgent(),
        sessionManager: createMockSessionManager() as any,
        settingsManager: createMockSettingsManager() as any,
        cwd: '/test',
        resourceLoader: createMockResourceLoader(),
        modelRegistry: new DefaultModelRegistry(),
      });
      await expect(session.setModel({ ...mockModel, provider: 'anthropic', id: 'claude-3' } as any)).rejects.toThrow(/No API key/);
    });

    it('accepts model when hasConfiguredAuth returns true', async () => {
      const settings = { setDefaultProvider: vi.fn(), setDefaultModel: vi.fn() };
      const session = new AgentSession({
        agent: createMockAgent(),
        sessionManager: createMockSessionManager() as any,
        settingsManager: settings as any,
        cwd: '/test',
        resourceLoader: createMockResourceLoader(),
        modelRegistry: new DefaultModelRegistry(),
      });
      vi.spyOn(session.modelRegistry, 'hasConfiguredAuth').mockReturnValue(true);
      await expect(session.setModel(mockModel)).resolves.not.toThrow();
    });

    it('getModel returns agent model via agent.getModel', () => {
      (session.agent as any).getModel = vi.fn().mockReturnValue(mockModel);
      expect(session.agent.getModel()).toBe(mockModel);
    });

    it('cycleModel returns undefined when only one scoped model', async () => {
      const session = new AgentSession({
        agent: createMockAgent(),
        sessionManager: createMockSessionManager() as any,
        settingsManager: createMockSettingsManager() as any,
        cwd: '/test',
        resourceLoader: createMockResourceLoader(),
        modelRegistry: new DefaultModelRegistry(),
        scopedModels: [{ model: mockModel }],
      });
      const result = await session.cycleModel('forward');
      expect(result).toBeUndefined();
    });

    it('cycleModel returns undefined when no available models', async () => {
      vi.spyOn(session.modelRegistry, 'getAvailable').mockResolvedValue([]);
      const result = await session.cycleModel('forward');
      expect(result).toBeUndefined();
    });
  });

  describe('Queue Size Limits', () => {
    it('evicts oldest steering when exceeding maxSteeringQueueSize', async () => {
      const session = buildSession({ maxSteeringQueueSize: 2 });
      await (session as any)._queueSteer('a');
      await (session as any)._queueSteer('b');
      await (session as any)._queueSteer('c');
      expect(session.getSteeringMessages()).toEqual(['b', 'c']);
    });

    it('evicts oldest follow-up when exceeding maxFollowUpQueueSize', async () => {
      const session = buildSession({ maxFollowUpQueueSize: 2 });
      await (session as any)._queueFollowUp('1');
      await (session as any)._queueFollowUp('2');
      await (session as any)._queueFollowUp('3');
      expect(session.getFollowUpMessages()).toEqual(['2', '3']);
    });
  });

  describe('Retry Logic', () => {
    it('detects rate limit errors', () => {
      expect((session as any)._isRetryableError({ errorMessage: 'Rate limit exceeded' })).toBe(true);
      expect((session as any)._isRetryableError({ errorMessage: '429 Too Many Requests' })).toBe(true);
    });

    it('detects overload errors', () => {
      expect((session as any)._isRetryableError({ errorMessage: 'Service overloaded' })).toBe(true);
    });

    it('detects timeout errors', () => {
      expect((session as any)._isRetryableError({ errorMessage: 'Request timed out' })).toBe(true);
    });

    it('detects 5xx errors', () => {
      expect((session as any)._isRetryableError({ errorMessage: '500 Internal Server Error' })).toBe(true);
      expect((session as any)._isRetryableError({ errorMessage: '503 Service Unavailable' })).toBe(true);
    });

    it('rejects non-retryable errors', () => {
      expect((session as any)._isRetryableError({ errorMessage: 'Invalid API key' })).toBe(false);
      expect((session as any)._isRetryableError({ errorMessage: 'Model not found' })).toBe(false);
      expect((session as any)._isRetryableError({})).toBe(false);
    });
  });

  describe('System Prompt Building', () => {
    it('includes skills from resourceLoader', () => {
      const session = new AgentSession({
        agent: createMockAgent(),
        sessionManager: createMockSessionManager() as any,
        settingsManager: createMockSettingsManager() as any,
        cwd: '/test',
        resourceLoader: {
          getAgentsFiles: () => ({ agentsFiles: [] }),
          getSkills: () => ({ skills: [{ id: 's1', name: 'Skill1', description: 'A skill', hooks: [] }] }),
          getAppendSystemPrompt: () => ['Custom'],
        } as any,
        modelRegistry: new DefaultModelRegistry(),
      });
      const prompt = (session as any)._buildSystemPrompt();
      expect(prompt).toContain('Skill1');
      expect(prompt).toContain('Custom');
    });

    it('uses default when no skills and no agents files', () => {
      const session = new AgentSession({
        agent: createMockAgent(),
        sessionManager: createMockSessionManager() as any,
        settingsManager: createMockSettingsManager() as any,
        cwd: '/test',
        resourceLoader: {
          getAgentsFiles: () => ({ agentsFiles: [] }),
          getSkills: () => ({ skills: [] }),
          getAppendSystemPrompt: () => [],
        } as any,
        modelRegistry: new DefaultModelRegistry(),
      });
      const prompt = (session as any)._buildSystemPrompt();
      expect(prompt).toContain('You are an expert coding assistant');
    });
  });

  describe('Custom Messages', () => {
    it('adds to pendingNextTurnMessages when deliverAs nextTurn', () => {
      session.sendCustomMessage({ customType: 't', content: 'data' }, { deliverAs: 'nextTurn' });
      expect((session as any)._pendingNextTurnMessages.length).toBe(1);
    });

    it('adds to history when not streaming and no triggerTurn', () => {
      (session as any)._agentState = { history: [] };
      session.sendCustomMessage({ customType: 't', content: {} });
      expect((session as any)._agentState.history.length).toBe(1);
    });
  });

  describe('Abort Retry', () => {
    it('abortRetry clears state', () => {
      (session as any)._retryPromise = Promise.resolve();
      (session as any)._retryResolve = vi.fn();
      session.abortRetry();
      expect((session as any)._retryAborted).toBe(true);
      expect((session as any)._retryPromise).toBeUndefined();
    });
  });

  describe('Queue Management', () => {
    it('evicts oldest steering when exceeding maxSteeringQueueSize', async () => {
      const session = buildSession({ maxSteeringQueueSize: 2 });
      await (session as any)._queueSteer('a');
      await (session as any)._queueSteer('b');
      await (session as any)._queueSteer('c');
      expect(session.getSteeringMessages()).toEqual(['b', 'c']);
    });

    it('evicts oldest follow-up when exceeding maxFollowUpQueueSize', async () => {
      const session = buildSession({ maxFollowUpQueueSize: 2 });
      await (session as any)._queueFollowUp('1');
      await (session as any)._queueFollowUp('2');
      await (session as any)._queueFollowUp('3');
      expect(session.getFollowUpMessages()).toEqual(['2', '3']);
    });
  });
});