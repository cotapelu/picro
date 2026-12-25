// SPDX-License-Identifier: Apache-2.0
/**
 * Deep branch-coverage tests for agent-session.ts.
 *
 * Scope: raise branch coverage of src/session/agent-session.ts by exercising
 * guard clauses, getter fallbacks, compaction/navigation/retry orchestration
 * and error paths. Every expectation below was derived empirically (scratch
 * probe run + log of real values), never guessed.
 *
 * No network: the LLM is never called. Auth branches are driven through
 * DefaultModelRegistry in-memory keys or by stubbing
 * modelRegistry.getApiKeyAndHeaders. Session files (when a real SessionManager
 * is used) live in an OS tmpdir and are removed after each test.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { mkdtempSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentSession, parseSkillBlock } from './agent-session.js';
import { SessionManager } from './session-manager.js';
import { SettingsManager } from '../runtime/settings-manager.js';
import { DefaultModelRegistry } from './model-registry.js';
import * as compaction from './compaction.js';
import * as branchSummarization from './branch-summarization.js';
import * as retryPolicy from '../agent/retry-policy.js';
import { resetCircuitBreaker } from '../agent/retry-policy.js';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const MODEL = {
  id: 'gpt-4',
  provider: 'openai',
  name: 'GPT-4',
  contextWindow: 128000,
  maxInputTokens: 128000,
  maxOutputTokens: 4096,
  cost: { input: 0.03, output: 0.06, total: 0.09 },
  reasoning: true,
} as any;

const tmpDirs: string[] = [];

function makeTmpDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

function makeAgent(overrides: any = {}) {
  return {
    subscribe: vi.fn(() => () => {}),
    registerTool: vi.fn(),
    unregisterTool: vi.fn(),
    clearAllQueues: vi.fn(),
    abort: vi.fn(),
    setModel: vi.fn(),
    setSystemPrompt: vi.fn(),
    getToolNames: () => [],
    getTools: () => [],
    steer: vi.fn(),
    followUp: vi.fn(),
    getModel: vi.fn().mockReturnValue(undefined),
    getState: vi.fn(function (this: any) {
      return (this as any).state ?? { history: [] };
    }),
    getConfig: () => ({}),
    getRunner: () => ({ recordCompaction: vi.fn(), getState: () => ({ history: [] }) }),
    run: vi.fn().mockResolvedValue(undefined),
    resume: vi.fn().mockResolvedValue(undefined),
    runStream: vi.fn().mockImplementation(async function* () {}),
    resumeStream: vi.fn().mockImplementation(async function* () {}),
    canStream: () => true,
    state: { history: [] },
    ...overrides,
  };
}

function makeSessionManager(overrides: any = {}) {
  return {
    getLeafId: vi.fn().mockReturnValue('leaf-123'),
    getSessionFile: vi.fn().mockReturnValue(undefined),
    getSessionId: vi.fn().mockReturnValue('sid'),
    getSessionName: vi.fn().mockReturnValue('Test Session'),
    getEntries: vi.fn().mockReturnValue([]),
    getTree: vi.fn().mockReturnValue([]),
    getEntry: vi.fn().mockReturnValue(undefined),
    getBranch: vi.fn().mockReturnValue([]),
    getLatestCompactionEntry: vi.fn().mockReturnValue(null),
    buildSessionContext: vi.fn().mockReturnValue({ messages: [] }),
    appendMessage: vi.fn(),
    appendModelChange: vi.fn(),
    appendThinkingLevelChange: vi.fn(),
    appendCompaction: vi.fn(),
    appendLabelChange: vi.fn(),
    branch: vi.fn(),
    resetLeaf: vi.fn(),
    branchWithSummary: vi.fn().mockReturnValue('bs-1'),
    exportToHtml: vi.fn().mockReturnValue('<html/>'),
    exportToJsonl: vi.fn().mockReturnValue('{"jsonl":true}'),
    setSessionName: vi.fn(),
    reload: vi.fn(),
    ...overrides,
  };
}

function makeSettings(overrides: any = {}) {
  return SettingsManager.inMemory({
    retry: { enabled: true, maxRetries: 2, baseDelayMs: 1, maxDelayMs: 5 },
    ...overrides,
  });
}

function makeRegistry(apiKey = 'test-key') {
  const registry = new DefaultModelRegistry();
  if (apiKey) registry.setApiKey('openai', apiKey);
  return registry;
}

function makeResourceLoader(overrides: any = {}) {
  return {
    getAgentsFiles: () => ({ agentsFiles: [] }),
    getSkills: () => ({ skills: [] }),
    getAppendSystemPrompt: () => [],
    ...overrides,
  };
}

/** Build a session with all mocks wired. `config` lands on AgentSession config. */
function buildSession(opts: {
  agent?: any;
  sessionManager?: any;
  settingsManager?: any;
  modelRegistry?: any;
  resourceLoader?: any;
  config?: Record<string, unknown>;
} = {}) {
  return new AgentSession({
    agent: opts.agent ?? makeAgent(),
    sessionManager: opts.sessionManager ?? makeSessionManager(),
    settingsManager: opts.settingsManager ?? makeSettings(),
    cwd: makeTmpDir('agent-session-deepcov-'),
    resourceLoader: opts.resourceLoader ?? makeResourceLoader(),
    modelRegistry: opts.modelRegistry ?? makeRegistry(),
    ...(opts.config ?? {}),
  } as any);
}

describe('AgentSession deep branch coverage', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    while (tmpDirs.length) {
      const dir = tmpDirs.pop()!;
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        /* best effort */
      }
    }
  });

  // =========================================================================
  // 1. Simple getters / fallbacks
  // =========================================================================

  describe('simple getters and fallbacks', () => {
    it('promptTemplates prefers resourceLoader.getPromptTemplates()', () => {
      const session = buildSession({
        resourceLoader: { getPromptTemplates: () => [{ name: 'from-getter' }] },
      });
      expect(session.promptTemplates).toEqual([{ name: 'from-getter' }]);
    });

    it('promptTemplates falls back to _promptTemplates when no getter exists', () => {
      const session = buildSession({ resourceLoader: { _promptTemplates: [{ name: 'legacy' }] } });
      expect(session.promptTemplates).toEqual([{ name: 'legacy' }]);
    });

    it('promptTemplates returns [] when the loader exposes neither shape', () => {
      const session = buildSession({ resourceLoader: {} });
      expect(session.promptTemplates).toEqual([]);
    });

    it('model / thinkingLevel / retryAttempt / sessionFile / sessionId / sessionName getters', () => {
      const session = buildSession();
      expect(session.model).toBeUndefined();
      expect(session.thinkingLevel).toBe('medium');
      expect(session.retryAttempt).toBe(0);
      expect(session.sessionFile).toBeUndefined();
      expect(session.sessionId).toBe('sid');
      expect(session.sessionName).toBe('Test Session');
    });

    it('scopedModels defaults to [] and is populated from config', () => {
      const session = buildSession();
      expect(session.scopedModels).toEqual([]);
      const scoped = buildSession({ config: { scopedModels: [{ model: MODEL }] } });
      expect(scoped.scopedModels).toHaveLength(1);
    });

    it('extensionRunner getter reflects the injected runner', () => {
      expect(buildSession().extensionRunner).toBeUndefined();
      const runner = { emit: vi.fn() };
      expect(buildSession({ config: { extensionRunner: runner } }).extensionRunner).toBe(runner);
    });

    it('bash compatibility getters return null', () => {
      const session = buildSession();
      expect(session.getBashExecutor()).toBeNull();
      expect(session.getBashOperations()).toBeNull();
    });

    it('isStreaming reflects underlying agent state', () => {
      const agent = makeAgent({ state: { history: [], isRunning: true } });
      const session = buildSession({ agent });
      expect(session.isStreaming).toBe(true);
    });

    it('isCompacting is true while any abort controller is active', () => {
      const session = buildSession();
      expect(session.isCompacting).toBe(false);
      (session as any)._compactionAbortController = new AbortController();
      expect(session.isCompacting).toBe(true);
      (session as any)._compactionAbortController = undefined;
      (session as any)._autoCompactionAbortController = new AbortController();
      expect(session.isCompacting).toBe(true);
      (session as any)._autoCompactionAbortController = undefined;
      (session as any)._branchSummaryAbortController = new AbortController();
      expect(session.isCompacting).toBe(true);
    });

    it('pendingMessageCount / getSteeringMessages / getFollowUpMessages', () => {
      const session = buildSession();
      expect(session.pendingMessageCount).toBe(0);
      (session as any)._steeringMessages = ['a', 'b'];
      (session as any)._followUpMessages = ['c'];
      expect(session.pendingMessageCount).toBe(3);
      expect(session.getSteeringMessages()).toEqual(['a', 'b']);
      expect(session.getFollowUpMessages()).toEqual(['c']);
    });

    it('state getter spreads agent state and attaches the model', () => {
      const agent = makeAgent({ state: { history: [{ role: 'user', content: 'x' }] } });
      const session = buildSession({ agent });
      (session as any)._model = MODEL;
      const state = session.state as any;
      expect(state.history).toHaveLength(1);
      expect(state.model).toBe(MODEL);
    });

    it('followUpMode / steeringMode getters and setters delegate to settings', () => {
      const session = buildSession();
      expect(session.followUpMode).toBe('one-at-a-time');
      expect(session.steeringMode).toBe('one-at-a-time');
      session.setFollowUpMode('all');
      session.setSteeringMode('all');
      // in-memory settings persist the write, so both getters observe 'all'
      expect(session.followUpMode).toBe('all');
      expect(session.steeringMode).toBe('all');
    });

    it('getExtensionFlag / setExtensionFlag are no-ops without a runner', () => {
      const session = buildSession();
      expect(session.getExtensionFlag('x')).toBeUndefined();
      expect(() => session.setExtensionFlag('x', 'y')).not.toThrow();
    });
  });

  // =========================================================================
  // 2. Tool management
  // =========================================================================

  describe('tool management', () => {
    it('getActiveToolNames returns [] when the agent has no getToolNames', () => {
      const agent = makeAgent();
      delete (agent as any).getToolNames;
      const session = buildSession({ agent });
      expect(session.getActiveToolNames()).toEqual([]);
      expect(session.getActiveTools()).toEqual([]);
    });

    it('getActiveToolNames delegates to agent.getToolNames when present', () => {
      const agent = makeAgent({ getToolNames: () => ['t1'] });
      const session = buildSession({ agent });
      expect(session.getActiveToolNames()).toEqual(['t1']);
    });

    it('constructor stores allowedToolNames as a Set when provided', () => {
      const session = buildSession({ config: { allowedToolNames: ['a', 'b'] } });
      expect((session as any)._allowedToolNames.has('a')).toBe(true);
    });

    it('custom tools are registered with snippets, guides, label and handler', () => {
      const handler = vi.fn().mockResolvedValue({});
      const session = buildSession({
        config: {
          customTools: [
            {
              name: 'ct',
              description: 'd',
              parameters: {},
              promptSnippet: 'SNIP',
              promptGuides: ['G'],
              label: 'L',
              handler,
            },
          ],
        },
      });
      expect(session.getToolDefinition('ct')).toMatchObject({
        name: 'ct',
        promptSnippet: 'SNIP',
        promptGuides: ['G'],
        label: 'L',
      });
      expect((session as any)._toolRegistry.get('ct').handler).toBe(handler);
      expect((session as any)._toolPromptSnippets.get('ct')).toBe('SNIP');
      expect((session as any)._toolPromptGuides.get('ct')).toEqual(['G']);
    });

    it('custom tools without handler are defined but not registered on the agent', () => {
      const agent = makeAgent();
      const session = buildSession({
        agent,
        config: { customTools: [{ name: 'nh', description: 'd', parameters: {} }] },
      });
      expect(session.getToolDefinition('nh')).toBeDefined();
      expect((session as any)._toolRegistry.has('nh')).toBe(false);
      expect(agent.registerTool).not.toHaveBeenCalled();
    });

    it('agent-provided tools contribute definition, snippet, guides and label', () => {
      const agent = makeAgent({
        getTools: () => [
          {
            name: 'bt',
            description: 'b',
            parameters: {},
            promptSnippet: 'B',
            promptGuides: ['BG'],
            label: 'BL',
          },
        ],
      });
      const session = buildSession({ agent });
      expect(session.getToolDefinition('bt')).toMatchObject({ label: 'BL', promptSnippet: 'B' });
      expect((session as any)._toolPromptSnippets.get('bt')).toBe('B');
      expect((session as any)._toolPromptGuides.get('bt')).toEqual(['BG']);
      expect(session.getAllTools().map((t) => t.name)).toContain('bt');
    });

    it('setActiveToolsByName unregisters tools that dropped out of the selection', () => {
      const agent = makeAgent({ getToolNames: () => ['ct'] });
      const session = buildSession({
        agent,
        config: { customTools: [{ name: 'ct', description: 'd', parameters: {}, handler: async () => ({}) }] },
      });
      session.setActiveToolsByName([]);
      expect(agent.unregisterTool).toHaveBeenCalledWith('ct');
      expect(agent.setSystemPrompt).toHaveBeenCalled();
    });

    it('setActiveToolsByName ignores unknown tool names', () => {
      const agent = makeAgent();
      const session = buildSession({ agent });
      expect(() => session.setActiveToolsByName(['nope'])).not.toThrow();
      expect(agent.registerTool).not.toHaveBeenCalled();
    });

    it('setActiveToolsByName works when the agent lacks unregisterTool/setSystemPrompt', () => {
      const agent: any = makeAgent();
      delete agent.unregisterTool;
      delete agent.setSystemPrompt;
      const session = buildSession({
        agent,
        config: { customTools: [{ name: 'ct', description: 'd', parameters: {}, handler: async () => ({}) }] },
      });
      (agent as any).getToolNames = () => ['ct'];
      expect(() => session.setActiveToolsByName(['ct'])).not.toThrow();
    });

    it('setActiveTools delegates to setActiveToolsByName', () => {
      const session = buildSession();
      const spy = vi.spyOn(session, 'setActiveToolsByName').mockImplementation(() => {});
      session.setActiveTools(['t1']);
      expect(spy).toHaveBeenCalledWith(['t1']);
    });
  });

  // =========================================================================
  // 3. Model / thinking level management
  // =========================================================================

  describe('model and thinking level management', () => {
    it('setModel throws without configured auth', async () => {
      const session = buildSession({ modelRegistry: new DefaultModelRegistry() });
      await expect(session.setModel({ ...MODEL, provider: 'anthropic', id: 'claude-3' })).rejects.toThrow(
        /No API key/,
      );
    });

    it('setModel applies model, persists settings and emits model_change', async () => {
      const session = buildSession();
      const events: any[] = [];
      session.subscribe((e: any) => events.push(e));
      await session.setModel(MODEL);
      expect(session.model).toBe(MODEL);
      expect((session.sessionManager as any).appendModelChange).toHaveBeenCalledWith('openai', 'gpt-4');
      expect(session.settingsManager.getDefaultModel?.() ?? undefined).toBeDefined();
      expect(events).toEqual([
        { type: 'model_change', model: MODEL, previousModel: undefined },
      ]);
    });

    it('setModel works when the agent has no setModel method', async () => {
      const agent: any = makeAgent();
      delete agent.setModel;
      const session = buildSession({ agent });
      await expect(session.setModel(MODEL)).resolves.toBeUndefined();
    });

    it('setModel clamps an unsupported thinking level and records the change', async () => {
      const session = buildSession();
      await session.setModel(MODEL);
      (session as any)._thinkingLevel = 'xhigh'; // supported only by reasoning models
      await session.setModel({ id: 'nr', provider: 'openai' } as any);
      expect(session.thinkingLevel).toBe('off');
      expect((session.sessionManager as any).appendThinkingLevelChange).toHaveBeenCalledWith('off');
    });

    it('getAvailableThinkingLevels differs by model reasoning support', () => {
      const session = buildSession();
      (session as any)._model = MODEL;
      expect(session.getAvailableThinkingLevels()).toEqual(['off', 'minimal', 'low', 'medium', 'high', 'xhigh']);
      (session as any)._model = { id: 'nr', provider: 'openai' };
      expect(session.getAvailableThinkingLevels()).toEqual(['off', 'minimal', 'low', 'medium', 'high']);
    });

    it('setThinkingLevel applies a supported level directly', () => {
      const session = buildSession();
      session.setThinkingLevel('high');
      expect(session.thinkingLevel).toBe('high');
      expect((session.sessionManager as any).appendThinkingLevelChange).toHaveBeenCalledWith('high');
    });

    it('setThinkingLevel clamps an unsupported level', () => {
      const session = buildSession();
      (session as any)._model = { id: 'nr', provider: 'openai' };
      session.setThinkingLevel('xhigh' as any);
      expect(session.thinkingLevel).toBe('off');
    });

    it('cycleThinkingLevel defaults to the forward direction', async () => {
      const session = buildSession();
      await session.setModel(MODEL);
      session.setThinkingLevel('medium');
      session.cycleThinkingLevel();
      expect(session.thinkingLevel).toBe('high');
    });

    it('cycleThinkingLevel walks forward and backward through available levels', async () => {
      const session = buildSession();
      await session.setModel(MODEL);
      session.setThinkingLevel('off');
      const forward: string[] = [];
      for (let i = 0; i < 7; i++) {
        session.cycleThinkingLevel('forward');
        forward.push(session.thinkingLevel);
      }
      expect(forward).toEqual(['minimal', 'low', 'medium', 'high', 'xhigh', 'off', 'minimal']);
      const backward: string[] = [];
      for (let i = 0; i < 7; i++) {
        session.cycleThinkingLevel('backward');
        backward.push(session.thinkingLevel);
      }
      expect(backward).toEqual(['off', 'xhigh', 'high', 'medium', 'low', 'minimal', 'off']);
    });

    it('cycleThinkingLevel returns early when there are no available levels', async () => {
      const session = buildSession();
      vi.spyOn(session, 'getAvailableThinkingLevels').mockReturnValue([]);
      // With no available levels, setThinkingLevel clamps everything to 'off'
      session.setThinkingLevel('high');
      expect(session.thinkingLevel).toBe('off');
      expect(() => session.cycleThinkingLevel('forward')).not.toThrow();
      expect(session.thinkingLevel).toBe('off');
    });

    it('_clampThinkingLevel handles unknown / narrow / empty level sets', () => {
      const session = buildSession();
      const clamp = (session as any)._clampThinkingLevel.bind(session);
      expect(clamp('xhigh', ['off', 'minimal', 'low', 'medium', 'high'])).toBe('off');
      expect(clamp('high', ['off', 'minimal'])).toBe('minimal');
      expect(clamp('off', ['high'])).toBe('high');
      expect(clamp('bogus', ['off', 'high'])).toBe('off');
      expect(clamp('high', [])).toBe('off');
    });

    it('_getThinkingLevelForModelSwitch honours override, clamps otherwise', () => {
      const session = buildSession();
      expect((session as any)._getThinkingLevelForModelSwitch()).toBe('medium');
      expect((session as any)._getThinkingLevelForModelSwitch('high')).toBe('high');
      (session as any)._model = { id: 'nr', provider: 'openai' };
      (session as any)._thinkingLevel = 'xhigh';
      expect((session as any)._getThinkingLevelForModelSwitch()).toBe('off');
    });

    it('cycleModel cycles scoped models forward and backward', async () => {
      const registry = makeRegistry();
      vi.spyOn(registry, 'hasConfiguredAuth').mockReturnValue(true);
      const m1 = { id: 'a', provider: 'openai', contextWindow: 10 } as any;
      const m2 = { id: 'b', provider: 'openai', contextWindow: 10 } as any;
      const session = buildSession({
        modelRegistry: registry,
        config: { scopedModels: [{ model: m1, thinkingLevel: 'high' }, { model: m2 }] },
      });
      const first = await session.cycleModel('forward');
      expect(first).toMatchObject({ model: m2, thinkingLevel: 'medium', isScoped: true });
      const back = await session.cycleModel('backward');
      expect(back).toMatchObject({ model: m1, thinkingLevel: 'high', isScoped: true });
      expect((session.sessionManager as any).appendModelChange).toHaveBeenCalledWith('openai', 'a');
    });

    it('cycleModel with a single scoped model returns undefined', async () => {
      const session = buildSession({ config: { scopedModels: [{ model: MODEL }] } });
      expect(await session.cycleModel('forward')).toBeUndefined();
    });

    it('cycleModel falls back to index 0 when the current model is not scoped', async () => {
      const registry = makeRegistry();
      vi.spyOn(registry, 'hasConfiguredAuth').mockReturnValue(true);
      const m1 = { id: 'a', provider: 'openai', contextWindow: 10 } as any;
      const m2 = { id: 'b', provider: 'openai', contextWindow: 10 } as any;
      const session = buildSession({ modelRegistry: registry, config: { scopedModels: [{ model: m1 }, { model: m2 }] } });
      (session as any)._model = { id: 'zzz', provider: 'openai' };
      const result = await session.cycleModel('forward');
      expect(result).toMatchObject({ model: m2, isScoped: true });
    });

    it('cycleModel cycles available models when no scoped models exist', async () => {
      const registry = makeRegistry();
      vi.spyOn(registry, 'hasConfiguredAuth').mockReturnValue(true);
      const m1 = { id: 'a', provider: 'openai', contextWindow: 10 } as any;
      const m2 = { id: 'b', provider: 'openai', contextWindow: 10 } as any;
      vi.spyOn(registry, 'getAvailable').mockResolvedValue([m1, m2]);
      const session = buildSession({ modelRegistry: registry });
      expect(await session.cycleModel('forward')).toMatchObject({ model: m2, isScoped: false });
      expect(await session.cycleModel('backward')).toMatchObject({ model: m1, isScoped: false });
    });

    it('cycleModel returns undefined when only one available model has auth', async () => {
      const registry = makeRegistry();
      vi.spyOn(registry, 'getAvailable').mockResolvedValue([MODEL]);
      vi.spyOn(registry, 'hasConfiguredAuth').mockReturnValue(true);
      const session = buildSession({ modelRegistry: registry });
      expect(await session.cycleModel('forward')).toBeUndefined();
    });

    it('scoped switch clamps a thinking level the new model cannot support', async () => {
      const registry = makeRegistry();
      vi.spyOn(registry, 'hasConfiguredAuth').mockReturnValue(true);
      const m1 = { id: 'a', provider: 'openai', contextWindow: 10 } as any;
      const m2 = { id: 'b', provider: 'openai', contextWindow: 10 } as any;
      const session = buildSession({
        modelRegistry: registry,
        config: { scopedModels: [{ model: m1, thinkingLevel: 'xhigh' as any }, { model: m2 }] },
      });
      (session as any)._model = { id: 'nr', provider: 'openai' };
      (session as any)._thinkingLevel = 'xhigh';
      const result = await session.cycleModel('forward');
      expect(result).toMatchObject({ model: m2, thinkingLevel: 'off', isScoped: true });
    });

    it('_modelsEqual compares provider and id, treating undefined as unequal', () => {
      const session = buildSession();
      const eq = (session as any)._modelsEqual.bind(session);
      expect(eq(MODEL, undefined)).toBe(false);
      expect(eq(MODEL, { ...MODEL })).toBe(true);
      expect(eq(MODEL, { ...MODEL, id: 'other' })).toBe(false);
    });
  });

  // =========================================================================
  // 4. Prompting
  // =========================================================================

  describe('prompting', () => {
    it('prompt throws when no model is selected', async () => {
      const session = buildSession();
      await expect(session.prompt('hi')).rejects.toThrow(/No model selected/);
    });

    it('prompt throws when the model has no API key', async () => {
      const registry = new DefaultModelRegistry();
      const session = buildSession({ modelRegistry: registry });
      (session as any)._model = MODEL;
      await expect(session.prompt('hi')).rejects.toThrow(/No API key found for openai/);
    });

    it('prompt runs the streaming path with a single user turn', async () => {
      const agent = makeAgent();
      const session = buildSession({ agent });
      (session as any)._model = MODEL;
      await session.prompt('hello');
      expect(agent.runStream).toHaveBeenCalledTimes(1);
      const turns = agent.runStream.mock.calls[0][0];
      expect(turns).toHaveLength(1);
      expect(turns[0]).toMatchObject({ role: 'user', content: [{ type: 'text', text: 'hello' }] });
      expect(session.isStreaming).toBe(false); // _isPromptRunning reset in finally
    });

    it('prompt appends images to the user turn content', async () => {
      const agent = makeAgent();
      const session = buildSession({ agent });
      (session as any)._model = MODEL;
      await session.prompt('with image', { images: [{ type: 'image', data: 'b64' }] });
      const turns = agent.runStream.mock.calls[0][0];
      expect(turns[0].content).toHaveLength(2);
      expect(turns[0].content[1]).toEqual({ type: 'image', data: 'b64' });
    });

    it('prompt falls back to agent.run() when the agent cannot stream', async () => {
      const agent = makeAgent({ canStream: () => false });
      const session = buildSession({ agent });
      (session as any)._model = MODEL;
      await session.prompt('hi');
      expect(agent.run).toHaveBeenCalledTimes(1);
      expect(agent.runStream).not.toHaveBeenCalled();
    });

    it('prompt resumes the streamed loop when history already exists', async () => {
      const agent = makeAgent({ state: { history: [{ role: 'user', content: 'prev' }] } });
      const session = buildSession({ agent });
      (session as any)._model = MODEL;
      await session.prompt('next');
      expect(agent.resumeStream).toHaveBeenCalledTimes(1);
      expect(agent.steer).toHaveBeenCalledTimes(1);
      expect(agent.runStream).not.toHaveBeenCalled();
    });

    it('prompt with history falls back to agent.resume() when streaming is unavailable', async () => {
      const agent = makeAgent({
        canStream: () => false,
        state: { history: [{ role: 'user', content: 'prev' }] },
      });
      const session = buildSession({ agent });
      (session as any)._model = MODEL;
      await session.prompt('next');
      expect(agent.resume).toHaveBeenCalledTimes(1);
    });

    it('prompt without streamingBehavior while streaming throws', async () => {
      const agent = makeAgent({ state: { history: [], isRunning: true } });
      const session = buildSession({ agent });
      await expect(session.prompt('queued')).rejects.toThrow(/already processing/);
    });

    it('prompt queues steer/followUp when streaming', async () => {
      const agent = makeAgent({ state: { history: [], isRunning: true } });
      const session = buildSession({ agent });
      await session.prompt('s', { streamingBehavior: 'steer' });
      await session.prompt('f', { streamingBehavior: 'followUp' });
      expect(session.getSteeringMessages()).toEqual(['s']);
      expect(session.getFollowUpMessages()).toEqual(['f']);
      expect(agent.steer).toHaveBeenCalledTimes(1);
      expect(agent.followUp).toHaveBeenCalledTimes(1);
    });
  });

  // =========================================================================
  // 5. Queue management
  // =========================================================================

  describe('queue management', () => {
    it('evicts the oldest steering message at maxSteeringQueueSize', async () => {
      const session = buildSession({ config: { maxSteeringQueueSize: 2 } });
      await (session as any)._queueSteer('a');
      await (session as any)._queueSteer('b');
      await (session as any)._queueSteer('c');
      expect(session.getSteeringMessages()).toEqual(['b', 'c']);
    });

    it('evicts the oldest follow-up message at maxFollowUpQueueSize', async () => {
      const session = buildSession({ config: { maxFollowUpQueueSize: 2 } });
      await (session as any)._queueFollowUp('1');
      await (session as any)._queueFollowUp('2');
      await (session as any)._queueFollowUp('3');
      expect(session.getFollowUpMessages()).toEqual(['2', '3']);
    });

    it('steer/followUp forward images into the agent turn', async () => {
      const agent = makeAgent();
      const session = buildSession({ agent });
      await session.steer('t', [{ type: 'image', data: 'd' }]);
      await session.followUp('t2', [{ type: 'image', data: 'd2' }]);
      expect(agent.steer).toHaveBeenCalledTimes(1);
      expect(agent.followUp).toHaveBeenCalledTimes(1);
      const steerTurn = agent.steer.mock.calls[0][0];
      expect(steerTurn.content).toHaveLength(2);
      expect(session.pendingMessageCount).toBe(2);
    });

    it('clearQueue returns and clears both queues', async () => {
      const agent = makeAgent();
      const session = buildSession({ agent });
      await session.steer('a');
      await session.followUp('b');
      const cleared = session.clearQueue();
      expect(cleared).toEqual({ steering: ['a'], followUp: ['b'] });
      expect(session.pendingMessageCount).toBe(0);
      expect(agent.clearAllQueues).toHaveBeenCalledTimes(1);
    });

    it('subscribe returns an unsubscribe fn that is idempotent', () => {
      const session = buildSession();
      const seen: string[] = [];
      const unsubscribe = session.subscribe((e: any) => seen.push(e.type));
      (session as any)._emit({ type: 'first' });
      expect(seen).toEqual(['first']);
      unsubscribe();
      unsubscribe(); // second call finds index -1 and does nothing
      (session as any)._emit({ type: 'second' });
      expect(seen).toEqual(['first']);
    });
  });

  // =========================================================================
  // 6. Custom messages
  // =========================================================================

  describe('sendCustomMessage', () => {
    it('queues for the next turn when deliverAs is nextTurn', async () => {
      const session = buildSession();
      await session.sendCustomMessage({ customType: 't', content: 'data' }, { deliverAs: 'nextTurn' });
      expect((session as any)._pendingNextTurnMessages).toHaveLength(1);
    });

    it('appends to history when idle and no triggerTurn', async () => {
      const session = buildSession();
      (session as any)._agentState = { history: [] };
      await session.sendCustomMessage({ customType: 't', content: {} });
      expect((session as any)._agentState.history).toHaveLength(1);
    });

    it('steers/follows-up against the live agent while streaming', async () => {
      const agent = makeAgent({ state: { history: [], isRunning: true } });
      const session = buildSession({ agent });
      await session.sendCustomMessage({ customType: 't', content: 'x' }, { deliverAs: 'steer' });
      await session.sendCustomMessage({ customType: 't', content: 'x' }, { deliverAs: 'followUp' });
      expect(agent.steer).toHaveBeenCalledTimes(1);
      expect(agent.followUp).toHaveBeenCalledTimes(1);
    });

    it('runs a turn when triggerTurn is set', async () => {
      const agent = makeAgent();
      const session = buildSession({ agent });
      await session.sendCustomMessage({ customType: 't', content: 'x' }, { triggerTurn: true });
      expect(agent.run).toHaveBeenCalledTimes(1);
    });

    it('consumes pending next-turn messages on the next prompt', async () => {
      const agent = makeAgent();
      const session = buildSession({ agent });
      (session as any)._model = MODEL;
      await session.sendCustomMessage({ customType: 't', content: 'x' }, { deliverAs: 'nextTurn' });
      await session.prompt('go');
      const turns = agent.runStream.mock.calls[0][0];
      expect(turns).toHaveLength(2);
      expect((session as any)._pendingNextTurnMessages).toHaveLength(0);
    });
  });

  // =========================================================================
  // 7. Bash helpers
  // =========================================================================

  describe('bash execution helpers', () => {
    it('executeBash runs REAL bash and returns structured output', async () => {
      // Regression: the old implementation delegated to agent.executeBash /
      // agent.getTool — neither exists on Agent — so it ALWAYS returned
      // {output:'', exitCode:1} and `!cmd` in the TUI was silently broken.
      const session = buildSession();
      const result = await session.executeBash('echo hello');
      expect(result.exitCode).toBe(0);
      expect(result.output).toContain('hello');
    });

    it('executeBash reports non-zero exit codes and flags', async () => {
      const session = buildSession();
      const result = await session.executeBash('exit 3');
      expect(result.exitCode).toBe(3);
      expect(result.cancelled).toBe(false);
      expect(result.truncated).toBe(false);
    });

    it('executeBash honors the cwd option', async () => {
      const session = buildSession();
      const result = await session.executeBash('pwd', { cwd: process.cwd() });
      expect(result.exitCode).toBe(0);
      // bash `pwd` prints the physical path; compare realpath to stay
      // symlink-safe (macOS tmpdir/home layouts differ).
      expect(realpathSync(result.output.trim())).toBe(realpathSync(process.cwd()));
    });

    it('recordBashResult persists history when idle and buffers when streaming', () => {
      const agent = makeAgent();
      const session = buildSession({ agent });
      (session as any)._agentState = { history: [] };
      session.recordBashResult('c', 'o', 0, false, false, '/p');
      expect((session as any)._agentState.history).toHaveLength(1);
      expect((session.sessionManager as any).appendMessage).toHaveBeenCalledTimes(1);

      (agent as any).state = { history: [], isRunning: true };
      session.recordBashResult('c2', 'o', 1, true, false, undefined, { excludeFromContext: true });
      expect(session.hasPendingBashMessages).toBe(true);
      (session as any)._flushPendingBashMessages();
      expect(session.hasPendingBashMessages).toBe(false);
      expect((session.sessionManager as any).appendMessage).toHaveBeenCalledTimes(2);
    });

    it('_flushPendingBashMessages is a no-op with an empty buffer', () => {
      const session = buildSession();
      expect(() => (session as any)._flushPendingBashMessages()).not.toThrow();
    });

    it('abortBash and isBashRunning track the bash abort controller', () => {
      const session = buildSession();
      expect(session.isBashRunning).toBe(false);
      (session as any)._bashAbortController = new AbortController();
      expect(session.isBashRunning).toBe(true);
      expect(() => session.abortBash()).not.toThrow();
      expect((session as any)._bashAbortController.signal.aborted).toBe(true);
    });
  });

  // =========================================================================
  // 8. Session-level exports / name / reload
  // =========================================================================

  describe('session exports and metadata', () => {
    it('exportToHtml / exportToJsonl delegate to the session manager', async () => {
      const session = buildSession();
      expect(await session.exportToHtml()).toBe('<html/>');
      expect(await session.exportToJsonl()).toBe('{"jsonl":true}');
    });

    it('exportToHtml / exportToJsonl fall back to empty string', async () => {
      const sm = makeSessionManager();
      delete (sm as any).exportToHtml;
      delete (sm as any).exportToJsonl;
      const session = buildSession({ sessionManager: sm });
      expect(await session.exportToHtml()).toBe('');
      expect(await session.exportToJsonl()).toBe('');
    });

    it('setSessionName delegates when the manager supports it', () => {
      const session = buildSession();
      session.setSessionName('n');
      expect((session.sessionManager as any).setSessionName).toHaveBeenCalledWith('n');
    });

    it('setSessionName is a no-op when the manager lacks the method', () => {
      const sm = makeSessionManager();
      delete (sm as any).setSessionName;
      const session = buildSession({ sessionManager: sm });
      expect(() => session.setSessionName('n')).not.toThrow();
    });

    it('reload delegates when supported and is a no-op otherwise', async () => {
      const session = buildSession();
      await session.reload();
      expect((session.sessionManager as any).reload).toHaveBeenCalled();
      const sm = makeSessionManager();
      delete (sm as any).reload;
      await buildSession({ sessionManager: sm }).reload();
    });
  });

  // =========================================================================
  // 9. Manual compaction (compact)
  // =========================================================================

  describe('compact()', () => {
    it('returns early when a compaction is already running', async () => {
      const session = buildSession();
      (session as any)._compactionAbortController = new AbortController();
      await session.compact();
      expect(session.isCompacting).toBe(true);
    });

    it('returns early when compaction is disabled in config', async () => {
      const session = buildSession({ config: { compaction: { enabled: false } } });
      await session.compact();
      expect(session.isCompacting).toBe(false);
      expect((session.sessionManager as any).appendCompaction).not.toHaveBeenCalled();
    });

    it('enabled path proceeds when config.compaction is provided', async () => {
      const session = buildSession({ config: { compaction: { enabled: true } } });
      (session as any)._model = MODEL;
      vi.spyOn(compaction, 'prepareCompaction').mockReturnValue(null);
      await session.compact();
      expect(compaction.prepareCompaction).toHaveBeenCalled();
    });

    it('throws when no model is selected', async () => {
      const session = buildSession();
      await expect(session.compact()).rejects.toThrow('No model selected for compaction');
    });

    it('throws when the model has no API key', async () => {
      const registry = new DefaultModelRegistry();
      const session = buildSession({ modelRegistry: registry });
      (session as any)._model = MODEL;
      vi.spyOn(registry, 'getApiKeyAndHeaders').mockResolvedValue({ ok: false, error: 'nope' });
      await expect(session.compact()).rejects.toThrow('No API key for openai/gpt-4');
    });

    it('emits compaction_end without result when prepareCompaction returns null', async () => {
      const session = buildSession();
      (session as any)._model = MODEL;
      vi.spyOn(compaction, 'prepareCompaction').mockReturnValue(null);
      const events: any[] = [];
      session.subscribe((e: any) => events.push(e));
      await session.compact();
      expect(events).toEqual([
        { type: 'compaction_start', reason: 'manual' },
        { type: 'compaction_end', reason: 'manual', result: undefined, aborted: false, willRetry: false },
      ]);
      expect((session as any)._compactionAbortController).toBeUndefined();
    });

    it('rethrows compaction failures and reports the error message', async () => {
      const session = buildSession();
      (session as any)._model = MODEL;
      vi.spyOn(compaction, 'prepareCompaction').mockReturnValue({
        firstKeptEntryId: 'e1',
        messagesToSummarize: [],
        tokensBefore: 0,
      } as any);
      vi.spyOn(compaction, 'compact').mockRejectedValue(new Error('boom'));
      const events: any[] = [];
      session.subscribe((e: any) => events.push(e));
      await expect(session.compact()).rejects.toThrow('boom');
      const end = events.find((e) => e.type === 'compaction_end');
      expect(end).toMatchObject({ aborted: false, result: undefined, errorMessage: 'boom' });
      expect((session as any)._compactionAbortController).toBeUndefined();
    });

    it('emits an aborted compaction_end instead of throwing when aborted mid-flight', async () => {
      const session = buildSession();
      (session as any)._model = MODEL;
      vi.spyOn(compaction, 'prepareCompaction').mockImplementation(() => {
        (session as any)._compactionAbortController.abort();
        return { firstKeptEntryId: 'e1', messagesToSummarize: [], tokensBefore: 0 } as any;
      });
      vi.spyOn(compaction, 'compact').mockRejectedValue(new Error('aborted-mid-flight'));
      const events: any[] = [];
      session.subscribe((e: any) => events.push(e));
      await expect(session.compact()).resolves.toBeUndefined();
      const end = events.find((e) => e.type === 'compaction_end');
      expect(end).toMatchObject({ aborted: true, result: undefined });
      expect(end.errorMessage).toBeUndefined();
    });

    it('completes a successful manual compaction end-to-end', async () => {
      const session = buildSession();
      (session as any)._model = MODEL;
      vi.spyOn(compaction, 'prepareCompaction').mockReturnValue({
        firstKeptEntryId: 'e1',
        messagesToSummarize: [],
        tokensBefore: 5,
      } as any);
      vi.spyOn(compaction, 'compact').mockResolvedValue({
        summary: 'SUM',
        details: { a: 1 },
        firstKeptEntryId: 'e1',
        tokensBefore: 5,
        tokensAfter: 1,
      } as any);
      const events: any[] = [];
      session.subscribe((e: any) => events.push(e));
      await session.compact();
      expect((session.sessionManager as any).appendCompaction).toHaveBeenCalledWith(
        'SUM',
        'e1',
        5,
        { a: 1 },
        false,
      );
      expect((session.sessionManager as any).buildSessionContext).toHaveBeenCalled();
      expect(events.at(-1)).toEqual({
        type: 'compaction_end',
        reason: 'manual',
        result: { summary: 'SUM', tokensBefore: 5, entriesAdded: 1 },
        aborted: false,
        willRetry: false,
      });
    });
  });

  // =========================================================================
  // 9b. abort helpers
  // =========================================================================

  describe('abort helpers', () => {
    it('abort() aborts retries and the agent', () => {
      const agent = makeAgent();
      const session = buildSession({ agent });
      session.abort();
      expect(agent.abort).toHaveBeenCalledTimes(1);
    });

    it('abortRetry aborts the controller and resolves the pending promise', async () => {
      const session = buildSession();
      (session as any)._retryAbortController = new AbortController();
      (session as any)._retryResolve = vi.fn();
      (session as any)._retryPromise = Promise.resolve();
      session.abortRetry();
      expect((session as any)._retryAborted).toBe(true);
      expect((session as any)._retryAbortController).toBeUndefined();
      expect((session as any)._retryPromise).toBeUndefined();
    });

    it('abortRetry is safe without any retry state', () => {
      const session = buildSession();
      expect(() => session.abortRetry()).not.toThrow();
    });

    it('abortCompaction aborts both manual and auto controllers', () => {
      const session = buildSession();
      (session as any)._compactionAbortController = { abort: vi.fn() };
      (session as any)._autoCompactionAbortController = { abort: vi.fn() };
      session.abortCompaction();
      expect((session as any)._compactionAbortController.abort).toHaveBeenCalled();
      expect((session as any)._autoCompactionAbortController.abort).toHaveBeenCalled();
    });

    it('waitForRetry awaits a pending retry promise', async () => {
      const session = buildSession();
      let resolved = false;
      (session as any)._retryPromise = Promise.resolve().then(() => {
        resolved = true;
      });
      await session.waitForRetry();
      expect(resolved).toBe(true);
    });

    it('waitForRetry resolves immediately without a pending retry', async () => {
      const session = buildSession();
      await expect(session.waitForRetry()).resolves.toBeUndefined();
    });
  });
  // =========================================================================
  // 10. Agent event forwarding (_handleAgentEvent)
  // =========================================================================

  describe('agent event forwarding', () => {
    it('forwards every whitelisted colon event with a converted payload', () => {
      const session = buildSession();
      const events: any[] = [];
      session.subscribe((e: any) => events.push(e));
      const handler = (session as any)._handleAgentEvent.bind(session);
      handler({ type: 'agent:start', timestamp: 1, initialPrompt: 'p' });
      handler({ type: 'agent:end', timestamp: 1, result: { success: true } });
      handler({ type: 'turn:start', timestamp: 1, round: 1, promptLength: 4 });
      handler({ type: 'turn:end', timestamp: 1, round: 1, toolCallsExecuted: 2 });
      handler({ type: 'message:start', timestamp: 1, turn: { role: 'user', content: 'x' } });
      handler({ type: 'message:end', timestamp: 1, turn: { role: 'user', content: 'x' } });
      handler({ type: 'message:update', timestamp: 1, message: { role: 'assistant', content: [] } });
      handler({ type: 'tool:call:start', timestamp: 1, toolCallId: 'c', toolName: 't', arguments: { a: 1 } });
      handler({ type: 'tool:call:end', timestamp: 1, result: { toolCallId: 'c', toolName: 't', result: 'R' } });
      handler({ type: 'tool:progress', timestamp: 1, toolCallId: 'c', partialResult: 'P' });
      handler({ type: 'tool:progress', timestamp: 1, toolCallId: 'c', partialResult: 'P', details: { d: 1 } });
      handler({ type: 'tool:error', timestamp: 1, toolCallId: 'c', toolName: 't', errorMessage: 'E' });
      handler({ type: 'memory:retrieve', timestamp: 1, query: 'q', memoriesRetrieved: 2 });
      expect(events.map((e) => e.type)).toEqual([
        'agent_start',
        'agent_end',
        'turn_start',
        'turn_end',
        'message_start',
        'message_end',
        'message_update',
        'tool_execution_start',
        'tool_execution_end',
        'tool_execution_update',
        'tool_execution_update',
        'tool_execution_end',
        'memory_retrieve',
      ]);
      expect(events[0]).toMatchObject({ type: 'agent_start', prompt: 'p' });
      expect(events[1]).toMatchObject({ type: 'agent_end', result: { success: true } });
      expect(events[2]).toMatchObject({ promptLength: 4 });
      expect(events[3]).toMatchObject({ toolCallsExecuted: 2 });
      expect(events[5]).toMatchObject({ message: { role: 'user', content: 'x' } });
      expect(events[6]).toMatchObject({ message: { role: 'assistant', content: [] } });
      expect(events[7]).toMatchObject({ toolCallId: 'c', toolName: 't', args: { a: 1 } });
      expect(events[8]).toMatchObject({ result: 'R', isError: undefined });
      expect(events[10]).toMatchObject({ details: { d: 1 } });
      expect(events[11]).toMatchObject({ result: 'E', isError: true });
      expect(events[12]).toMatchObject({ query: 'q', memoriesRetrieved: 2 });
    });

    it('does not forward events outside the whitelist', () => {
      const session = buildSession();
      const events: any[] = [];
      session.subscribe((e: any) => events.push(e));
      (session as any)._handleAgentEvent({ type: 'some:other:event', timestamp: 1 });
      // Colon events outside the whitelist are dropped; plain (colon-free)
      // events still reach listeners via _processAgentEvent's _emit path.
      (session as any)._handleAgentEvent({ type: 'plain_type', timestamp: 1 });
      expect(events).toEqual([{ type: 'plain_type', timestamp: 1 }]);
    });

    it('sanitizes generic "error" messages and keeps both field names', () => {
      const session = buildSession();
      const events: any[] = [];
      session.subscribe((e: any) => events.push(e));
      (session as any)._handleAgentEvent({ type: 'error', timestamp: 1, message: 'error' });
      expect(events[0]).toEqual({
        timestamp: 1,
        error: 'Unknown error (see logs for details)',
        message: 'Unknown error (see logs for details)',
        type: 'error',
      });
    });

    it('passes through errorMessage / error fields verbatim', () => {
      const session = buildSession();
      const events: any[] = [];
      session.subscribe((e: any) => events.push(e));
      (session as any)._handleAgentEvent({ type: 'error', timestamp: 1, errorMessage: 'EM' });
      (session as any)._handleAgentEvent({ type: 'error', timestamp: 1, error: 'ER' });
      expect(events[0]).toMatchObject({ error: 'EM', message: 'EM' });
      expect(events[1]).toMatchObject({ error: 'ER', message: 'ER' });
    });

    it('exposes error results from tool:call:end payloads', () => {
      const session = buildSession();
      const events: any[] = [];
      session.subscribe((e: any) => events.push(e));
      (session as any)._handleAgentEvent({
        type: 'tool:call:end',
        timestamp: 1,
        result: { toolCallId: 'c', toolName: 't', result: 'R' },
      });
      (session as any)._handleAgentEvent({
        type: 'tool:call:end',
        timestamp: 1,
        result: { toolCallId: 'c', toolName: 't', error: 'ERR' },
      });
      expect(events[0].result).toBe('R');
      expect(events[1].result).toBe('ERR');
    });

    it('forwards convertible events to the extension runner and skips others', async () => {
      const emit = vi.fn().mockResolvedValue(undefined);
      const session = buildSession({ config: { extensionRunner: { emit, hasHandlers: () => false } } });
      (session as any)._handleAgentEvent({ type: 'turn:start', timestamp: 1, round: 3, promptLength: 4 });
      (session as any)._handleAgentEvent({ type: 'not:convertible', timestamp: 1 });
      expect(emit).toHaveBeenCalledTimes(1);
      expect(emit.mock.calls[0][0]).toEqual({ type: 'turn_start', round: 3, promptLength: 4 });
    });
  });

  describe('_convertAgentEventToExtensionEvent', () => {
    const convert = (event: any, session: any) => (session as any)._convertAgentEventToExtensionEvent(event);

    it('maps tool:call:end payload variants', () => {
      const session = buildSession();
      expect(convert({ type: 'tool:call:end', result: { isError: false, toolName: 't', toolCallId: 'c', result: 'R' } }, session))
        .toMatchObject({ type: 'tool_result', result: 'R', isError: false });
      expect(convert({ type: 'tool:call:end', result: { isError: false, toolName: 't', toolCallId: 'c', content: [{ type: 'text', text: 'A' }, { type: 'text', text: 'B' }] } }, session))
        .toMatchObject({ result: 'A\nB' });
      expect(convert({ type: 'tool:call:end', result: { isError: false, toolName: 't', toolCallId: 'c', content: 'plain' } }, session))
        .toMatchObject({ result: 'plain' });
      expect(convert({ type: 'tool:call:end', result: { isError: true, toolName: 't', toolCallId: 'c', error: 'E' } }, session))
        .toMatchObject({ result: 'E', isError: true });
    });

    it('maps the remaining convertible events and returns undefined otherwise', () => {
      const session = buildSession();
      expect(convert({ type: 'agent:start', initialPrompt: 'p' }, session)).toEqual({ type: 'agent_start', prompt: 'p', model: undefined });
      expect(convert({ type: 'agent:end', result: { success: true } }, session)).toEqual({
        type: 'agent_end',
        messages: [],
        success: true,
      });
      expect(convert({ type: 'message:start', turn: { role: 'user' } }, session)).toEqual({ type: 'message_start', turn: { role: 'user' } });
      expect(convert({ type: 'tool:call:start', toolName: 't', toolCallId: 'c', arguments: { a: 1 } }, session)).toMatchObject({
        type: 'tool_call',
        toolName: 't',
        toolCallId: 'c',
        input: { a: 1 },
      });
      expect(convert({ type: 'memory:retrieve', query: 'q', memoriesRetrieved: 2 }, session)).toEqual({
        type: 'memory_retrieve',
        query: 'q',
        memoriesRetrieved: 2,
      });
      expect(convert({ type: 'unknown:type' }, session)).toBeUndefined();
    });
  });

  // =========================================================================
  // 11. _processAgentEvent
  // =========================================================================

  describe('_processAgentEvent', () => {
    it('drains a steering message once its user turn starts', async () => {
      const session = buildSession();
      (session as any)._agentState = { history: [] };
      (session as any)._steeringMessages = ['pending'];
      await (session as any)._processAgentEvent({ type: 'message:start', message: { role: 'user', content: 'pending' } });
      expect(session.getSteeringMessages()).toEqual([]);
    });

    it('drains a follow-up message once its user turn starts', async () => {
      const session = buildSession();
      (session as any)._agentState = { history: [] };
      (session as any)._followUpMessages = ['fu'];
      await (session as any)._processAgentEvent({ type: 'message:start', turn: { role: 'user', content: 'fu' } });
      expect(session.getFollowUpMessages()).toEqual([]);
    });

    it('keeps queued text when a user message carries no text blocks', async () => {
      const session = buildSession();
      (session as any)._agentState = { history: [] };
      (session as any)._steeringMessages = ['keep'];
      await (session as any)._processAgentEvent({ type: 'message:start', message: { role: 'user', content: [{ type: 'image' }] } });
      expect(session.getSteeringMessages()).toEqual(['keep']);
    });

    it('persists user/assistant/tool messages but not other roles', async () => {
      const sm = makeSessionManager();
      const session = buildSession({ sessionManager: sm });
      (session as any)._agentState = { history: [] };
      await (session as any)._processAgentEvent({ type: 'message:end', message: { role: 'user', content: 'u' } });
      await (session as any)._processAgentEvent({ type: 'message:end', message: { role: 'assistant', content: [], stopReason: 'stop' } });
      await (session as any)._processAgentEvent({ type: 'message:end', message: { role: 'tool', content: 'x' } });
      await (session as any)._processAgentEvent({ type: 'message:end', message: { role: 'custom', content: 'x' } });
      expect((sm.appendMessage as any).mock.calls).toHaveLength(3);
    });

    it('does not emit auto_retry_end when the assistant stopped with an error', async () => {
      const session = buildSession();
      (session as any)._agentState = { history: [] };
      (session as any)._lastAssistantMessage = { role: 'assistant', errorMessage: 'Rate limit exceeded' };
      (session as any)._retryAttempt = 2;
      const events: any[] = [];
      session.subscribe((e: any) => events.push(e));
      await (session as any)._processAgentEvent({ type: 'message:end', message: { role: 'assistant', content: [], stopReason: 'error' } });
      expect(events).toEqual([]);
    });

    it('emits auto_retry_end and resets bookkeeping after a successful assistant message', async () => {
      const session = buildSession();
      (session as any)._agentState = { history: [] };
      (session as any)._lastAssistantMessage = { role: 'assistant', errorMessage: 'Rate limit exceeded' };
      (session as any)._retryAttempt = 2;
      (session as any)._currentRetryRequestId = 'req-1';
      (session as any)._currentRetryCircuitBreakerKey = 'openai:gpt-4';
      const events: any[] = [];
      session.subscribe((e: any) => events.push(e));
      await (session as any)._processAgentEvent({ type: 'message:end', message: { role: 'assistant', content: [], stopReason: 'stop' } });
      expect(events).toEqual([
        {
          type: 'auto_retry_end',
          success: true,
          attempt: 2,
          requestId: 'req-1',
          circuitBreakerKey: 'openai:gpt-4',
        },
      ]);
      expect(session.retryAttempt).toBe(0);
    });

    it('auto_retry_end clears the retry-aborted flag', async () => {
      const session = buildSession();
      (session as any)._agentState = { history: [] };
      (session as any)._retryAborted = true;
      await (session as any)._processAgentEvent({ type: 'auto_retry_end' });
      expect((session as any)._retryAborted).toBe(false);
    });

    it('agent:end with a non-retryable last message clears state and skips retry', async () => {
      const session = buildSession();
      (session as any)._agentState = { history: [] };
      (session as any)._lastAssistantMessage = { role: 'assistant', stopReason: 'stop', content: [] };
      const runAuto = vi.fn().mockResolvedValue(undefined);
      (session as any)._runAutoCompaction = runAuto;
      (session as any).settingsManager.getCompactionSettings = () => ({ enabled: false, reserveTokens: 10, keepRecentTokens: 10 });
      await (session as any)._processAgentEvent({ type: 'agent:end', result: { success: true } });
      expect((session as any)._lastAssistantMessage).toBeUndefined();
      expect((session.agent as any).resume).not.toHaveBeenCalled();
      expect(runAuto).not.toHaveBeenCalled();
    });

    it('agent:end with an exhausted retryable error continues to compaction checks', async () => {
      const session = buildSession();
      (session as any)._agentState = { history: [] };
      (session as any)._lastAssistantMessage = { role: 'assistant', errorMessage: 'Rate limit exceeded' };
      (session as any)._retryAttempt = 9;
      (session as any)._retryMaxAttempts = 3;
      const runAuto = vi.fn().mockResolvedValue(undefined);
      (session as any)._runAutoCompaction = runAuto;
      (session as any).settingsManager.getCompactionSettings = () => ({ enabled: true, reserveTokens: 10, keepRecentTokens: 10 });
      await (session as any)._processAgentEvent({ type: 'agent:end', result: { success: false } });
      expect((session as any)._lastAssistantMessage).toBeUndefined();
      // retry budget exhausted -> no resume, flow continues into compaction check
      expect((session.agent as any).resume).not.toHaveBeenCalled();
    });

    it('message:end for an unknown role is ignored without throwing', async () => {
      const sm = makeSessionManager();
      const session = buildSession({ sessionManager: sm });
      (session as any)._agentState = { history: [{ role: 'user', content: 'u' }] };
      await (session as any)._processAgentEvent({ type: 'message:end', message: { role: 'system', content: 'x' } });
      expect(sm.appendMessage).not.toHaveBeenCalled();
    });
  });

  // =========================================================================
  // 12. Retry promise creation and handling
  // =========================================================================

  describe('retry creation on agent end', () => {
    it('creates a pending retry promise for a retryable assistant error', () => {
      const session = buildSession();
      (session as any)._agentState = { history: [{ role: 'assistant', errorMessage: '429 Too Many Requests' }] };
      (session as any)._handleAgentEvent({ type: 'agent:end', timestamp: 1 });
      expect((session as any)._retryPromise).toBeInstanceOf(Promise);
    });

    it('does not create a retry promise for a non-retryable error', () => {
      const session = buildSession();
      (session as any)._agentState = { history: [{ role: 'assistant', errorMessage: 'Invalid API key' }] };
      (session as any)._handleAgentEvent({ type: 'agent:end', timestamp: 1 });
      expect((session as any)._retryPromise).toBeUndefined();
    });

    it('does not create a retry promise when retry is disabled', () => {
      const settings = makeSettings();
      (settings as any).getRetrySettings = () => ({ enabled: false, maxRetries: 2, baseDelayMs: 1, maxDelayMs: 5 });
      const session = buildSession({ settingsManager: settings });
      (session as any)._agentState = { history: [{ role: 'assistant', errorMessage: '429 Too Many Requests' }] };
      (session as any)._handleAgentEvent({ type: 'agent:end', timestamp: 1 });
      expect((session as any)._retryPromise).toBeUndefined();
    });

    it('does not create a retry promise when a retry is already pending', () => {
      const session = buildSession();
      (session as any)._retryPromise = Promise.resolve();
      (session as any)._agentState = { history: [{ role: 'assistant', errorMessage: '429 Too Many Requests' }] };
      (session as any)._handleAgentEvent({ type: 'agent:end', timestamp: 1 });
      expect((session as any)._retryPromise).toBeInstanceOf(Promise);
    });

    it('_findLastAssistantInMessages finds and misses assistant messages', () => {
      const session = buildSession();
      expect((session as any)._findLastAssistantInMessages([{ role: 'user' }, { role: 'assistant', content: 'A' }]))
        .toEqual({ role: 'assistant', content: 'A' });
      expect((session as any)._findLastAssistantInMessages([{ role: 'user' }])).toBeUndefined();
    });
  });

  describe('_handleRetryableError', () => {
    const openModel = (session: any, provider = 'openai', id = 'gpt-4') => {
      (session as any)._model = MODEL;
      (session.agent as any).getModel = vi.fn().mockReturnValue({ provider, id });
    };

    it('returns false when retry is disabled in settings', async () => {
      const settings = makeSettings();
      (settings as any).getRetrySettings = () => ({ enabled: false, maxRetries: 2, baseDelayMs: 1, maxDelayMs: 5 });
      const session = buildSession({ settingsManager: settings });
      openModel(session);
      expect(await (session as any)._handleRetryableError({ errorMessage: 'Rate limit exceeded' })).toBe(false);
    });

    it('returns false once the attempt budget is exhausted', async () => {
      const session = buildSession();
      openModel(session);
      (session as any)._retryAttempt = 5;
      (session as any)._retryMaxAttempts = 3;
      expect(await (session as any)._handleRetryableError({ errorMessage: 'Rate limit exceeded' })).toBe(false);
    });

    it('retries successfully: emits auto_retry_start, resumes and resolves the retry', async () => {
      const session = buildSession();
      openModel(session, 'openai-retry-ok');
      (session as any)._retryMaxAttempts = 3;
      const events: any[] = [];
      session.subscribe((e: any) => events.push(e));
      const result = await (session as any)._handleRetryableError({ errorMessage: 'Rate limit exceeded' });
      expect(result).toBe(true);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        type: 'auto_retry_start',
        attempt: 1,
        maxAttempts: 3,
        errorMessage: 'Rate limit exceeded',
        requestId: expect.any(String),
        circuitBreakerKey: 'openai-retry-ok:gpt-4',
      });
      expect(typeof events[0].delayMs).toBe('number');
      expect((session.agent as any).resume).toHaveBeenCalledTimes(1);
      expect((session as any)._retryPromise).toBeUndefined();
    });

    it('waits out an open circuit breaker before retrying', async () => {
      const session = buildSession();
      openModel(session, 'openai-cb');
      const events: any[] = [];
      session.subscribe((e: any) => events.push(e));
      const realCheck = retryPolicy.checkCircuitBreaker;
      let calls = 0;
      const checkSpy = vi.spyOn(retryPolicy, 'checkCircuitBreaker').mockImplementation(((...args: any[]) => {
        calls += 1;
        if (calls === 1) return { allowed: false, reason: 'circuit_breaker_open', retryAfterMs: 60000 };
        return (realCheck as any)(...args);
      }) as any);
      const sleepSpy = vi.spyOn(retryPolicy, 'abortableSleep').mockResolvedValue(undefined);
      const result = await (session as any)._handleRetryableError({ errorMessage: 'Rate limit exceeded' });
      expect(result).toBe(true);
      expect(sleepSpy).toHaveBeenCalledWith(60000);
      expect(events[0]).toMatchObject({
        type: 'auto_retry_start',
        errorMessage: 'Circuit breaker open: circuit_breaker_open',
        delayMs: 60000,
      });
      expect(events[1]).toMatchObject({ type: 'auto_retry_start', errorMessage: 'Rate limit exceeded' });
      checkSpy.mockRestore();
      sleepSpy.mockRestore();
      resetCircuitBreaker('openai-cb:gpt-4');
    });

    it('falls back to maxDelayMs when the breaker reports no retry-after', async () => {
      const session = buildSession();
      openModel(session, 'openai-cb2');
      const events: any[] = [];
      session.subscribe((e: any) => events.push(e));
      const realCheck = retryPolicy.checkCircuitBreaker;
      let calls = 0;
      const checkSpy = vi.spyOn(retryPolicy, 'checkCircuitBreaker').mockImplementation(((...args: any[]) => {
        calls += 1;
        if (calls === 1) return { allowed: false, reason: 'circuit_breaker_open' };
        return (realCheck as any)(...args);
      }) as any);
      const sleepSpy = vi.spyOn(retryPolicy, 'abortableSleep').mockResolvedValue(undefined);
      const result = await (session as any)._handleRetryableError({ errorMessage: 'Rate limit exceeded' });
      expect(result).toBe(true);
      expect(events[0]).toMatchObject({ delayMs: 5, errorMessage: 'Circuit breaker open: circuit_breaker_open' });
      checkSpy.mockRestore();
      sleepSpy.mockRestore();
      resetCircuitBreaker('openai-cb2:gpt-4');
    });

    it('returns false when the retry sleep is aborted', async () => {
      const session = buildSession();
      openModel(session, 'openai-abort-sleep');
      const sleepSpy = vi.spyOn(retryPolicy, 'abortableSleep').mockImplementation(async () => {
        const err = new Error('Aborted');
        err.name = 'AbortError';
        throw err;
      });
      expect(await (session as any)._handleRetryableError({ errorMessage: 'Rate limit exceeded' })).toBe(false);
      sleepSpy.mockRestore();
    });

    it('rethrows non-abort errors raised while sleeping', async () => {
      const session = buildSession();
      openModel(session, 'openai-sleep-throw');
      const sleepSpy = vi.spyOn(retryPolicy, 'abortableSleep').mockImplementation(async () => {
        throw new Error('kaboom');
      });
      await expect((session as any)._handleRetryableError({ errorMessage: 'Rate limit exceeded' })).rejects.toThrow('kaboom');
      sleepSpy.mockRestore();
    });

    it('returns false when the retry was aborted while waiting', async () => {
      const session = buildSession();
      openModel(session, 'openai-aborted-wait');
      const sleepSpy = vi.spyOn(retryPolicy, 'abortableSleep').mockImplementation(async () => {
        // Abort the controller the session created for this retry window while
        // keeping the reference (abortRetry() would clear it, which the source
        // reads back via `?.signal.aborted`).
        (session as any)._retryAbortController.abort();
      });
      expect(await (session as any)._handleRetryableError({ errorMessage: 'Rate limit exceeded' })).toBe(false);
      sleepSpy.mockRestore();
    });

    it('records a failed resume and resolves the retry when the last attempt fails', async () => {
      const session = buildSession();
      openModel(session, 'openai-resume-fail');
      (session as any)._retryMaxAttempts = 1;
      (session.agent as any).resume = vi.fn().mockRejectedValue(new Error('resume failed'));
      const events: any[] = [];
      session.subscribe((e: any) => events.push(e));
      expect(await (session as any)._handleRetryableError({ errorMessage: 'Rate limit exceeded' })).toBe(false);
      expect((session as any)._retryAttempt).toBe(1);
      expect(events.map((e) => e.type)).toEqual(['auto_retry_start']);
      expect((session as any)._retryPromise).toBeUndefined();
      resetCircuitBreaker('openai-resume-fail:gpt-4');
    });

    it('uses settings.maxRetries when _retryMaxAttempts is unset', async () => {
      const session = buildSession();
      openModel(session, 'openai-default-max');
      (session as any)._retryMaxAttempts = undefined;
      const events: any[] = [];
      session.subscribe((e: any) => events.push(e));
      const result = await (session as any)._handleRetryableError({ errorMessage: 'Rate limit exceeded' });
      expect(result).toBe(true);
      expect(events[0]).toMatchObject({ maxAttempts: 2, attempt: 1 });
    });
  });

  describe('_isRetryableError', () => {
    it('rejects errors already marked as stream-retry exhausted', () => {
      const session = buildSession();
      expect((session as any)._isRetryableError({ errorMessage: '[STREAM_RETRY_EXHAUSTED] Rate limit exceeded' })).toBe(false);
      expect((session as any)._isStreamRetryExhausted('[STREAM_RETRY_EXHAUSTED] x')).toBe(true);
      expect((session as any)._isStreamRetryExhausted('x')).toBe(false);
      expect((session as any)._stripStreamRetryMarker('[STREAM_RETRY_EXHAUSTED] boom')).toBe('boom');
    });

    it('honours explicit status and code hints', () => {
      const session = buildSession();
      expect((session as any)._isRetryableError({ errorMessage: 'boom', status: 429 })).toBe(true);
      expect((session as any)._isRetryableError({ errorMessage: 'boom', status: 400 })).toBe(false);
      expect((session as any)._isRetryableError({ errorMessage: 'boom', code: 'ECONNRESET' })).toBe(true);
      expect((session as any)._isRetryableError({})).toBe(false);
    });
  });

  // =========================================================================
  // 13. navigateTree
  // =========================================================================

  describe('navigateTree', () => {
    function seedSession(entries: Array<{ role: string; content: any }>) {
      const sm = SessionManager.create('/test', makeTmpDir('deepcov-nav-'));
      const ids = entries.map((e) => sm.appendMessage({ role: e.role, content: e.content }));
      return { sm, ids };
    }

    it('returns not cancelled when the target is already the leaf', async () => {
      const { sm, ids } = seedSession([{ role: 'user', content: 'u1' }]);
      const session = buildSession({ sessionManager: sm });
      expect(await session.navigateTree(ids[0])).toEqual({ cancelled: false });
    });

    it('throws when the target entry does not exist', async () => {
      const { sm } = seedSession([{ role: 'user', content: 'u1' }]);
      const session = buildSession({ sessionManager: sm });
      await expect(session.navigateTree('missing')).rejects.toThrow('Entry missing not found');
    });

    it('throws when summarization is requested without a model', async () => {
      const { sm, ids } = seedSession([
        { role: 'user', content: 'u1' },
        { role: 'assistant', content: [{ type: 'text', text: 'a' }] },
        { role: 'user', content: 'u2' },
      ]);
      const session = buildSession({ sessionManager: sm });
      await expect(session.navigateTree(ids[0], { summarize: true })).rejects.toThrow(
        'No model available for summarization',
      );
    });

    it('navigates to a user message and exposes its text for the editor', async () => {
      const { sm, ids } = seedSession([
        { role: 'user', content: 'first' },
        { role: 'assistant', content: [{ type: 'text', text: 'a' }] },
        { role: 'user', content: 'second' },
      ]);
      const session = buildSession({ sessionManager: sm });
      expect(await session.navigateTree(ids[0])).toEqual({ cancelled: false, editorText: 'first' });
      expect(sm.getLeafId()).toBeNull(); // parent of the first entry is the root
    });

    it('joins text blocks of an array user message for the editor', async () => {
      const sm = SessionManager.create('/test', makeTmpDir('deepcov-nav-arr-'));
      const id = sm.appendMessage({ role: 'user', content: [{ type: 'text', text: 'arr' }, { type: 'image', data: 'x' }] });
      sm.appendMessage({ role: 'assistant', content: [{ type: 'text', text: 'a' }] });
      const session = buildSession({ sessionManager: sm });
      const result = await session.navigateTree(id);
      expect(result).toMatchObject({ cancelled: false, editorText: 'arr' });
    });

    it('navigates to a custom_message entry and extracts its text', async () => {
      const sm = SessionManager.create('/test', makeTmpDir('deepcov-nav-cm-'));
      sm.appendMessage({ role: 'user', content: 'u' });
      sm.appendEntry({
        type: 'custom_message',
        id: 'CM-STRING',
        parentId: sm.getLeafId(),
        timestamp: new Date().toISOString(),
        content: 'plain text',
        customType: 'note',
      } as any);
      sm.appendEntry({
        type: 'custom_message',
        id: 'CM-ARRAY',
        parentId: sm.getLeafId(),
        timestamp: new Date().toISOString(),
        content: [{ type: 'text', text: 'X' }, { type: 'text', text: 'Y' }],
        customType: 'note',
      } as any);
      const session = buildSession({ sessionManager: sm });
      expect(await session.navigateTree('CM-STRING')).toMatchObject({ cancelled: false, editorText: 'plain text' });
      expect(await session.navigateTree('CM-ARRAY')).toMatchObject({ cancelled: false, editorText: 'XY' });
    });

    it('navigates to a non-user entry by branching onto it', async () => {
      const sm = SessionManager.create('/test', makeTmpDir('deepcov-nav-as-'));
      const u = sm.appendMessage({ role: 'user', content: 'u' });
      const a = sm.appendMessage({ role: 'assistant', content: [{ type: 'text', text: 'a' }] });
      const session = buildSession({ sessionManager: sm });
      expect(await session.navigateTree(u)).toMatchObject({ cancelled: false, editorText: 'u' });
      const result = await session.navigateTree(a);
      expect(result).toEqual({ cancelled: false, editorText: undefined, summaryEntry: undefined });
      expect(sm.getLeafId()).toBe(a);
    });

    it('emits a session_tree event with the new leaf', async () => {
      const { sm, ids } = seedSession([
        { role: 'user', content: 'first' },
        { role: 'assistant', content: [{ type: 'text', text: 'a' }] },
        { role: 'user', content: 'second' },
      ]);
      const session = buildSession({ sessionManager: sm });
      const events: any[] = [];
      session.subscribe((e: any) => events.push(e));
      await session.navigateTree(ids[0]);
      const treeEvent = events.find((e) => e.type === 'session_tree');
      expect(treeEvent).toMatchObject({ oldLeafId: ids[2], newLeafId: null, fromExtension: false });
      expect(treeEvent.summaryEntry).toBeUndefined();
    });

    it('summarizes the abandoned branch and records a label', async () => {
      const { sm, ids } = seedSession([
        { role: 'user', content: 'first' },
        { role: 'assistant', content: [{ type: 'text', text: 'a' }] },
        { role: 'user', content: 'second' },
      ]);
      const session = buildSession({ sessionManager: sm });
      (session as any)._model = MODEL;
      const gen = vi.spyOn(branchSummarization, 'generateBranchSummary').mockResolvedValue({
        summary: 'BRANCH-SUM',
        details: { z: 9 },
      } as any);
      const result = await session.navigateTree(ids[0], { summarize: true, label: 'LB' });
      expect(gen).toHaveBeenCalledTimes(1);
      expect(gen.mock.calls[0][1]).toMatchObject({
        customInstructions: undefined,
        replaceInstructions: undefined,
        reserveTokens: 16384,
      });
      expect(result.summaryEntry).toMatchObject({ type: 'branch_summary', summary: 'BRANCH-SUM', fromHook: false });
      expect(sm.findByLabel('LB').map((e) => e.id)).toContain(result.summaryEntry!.id);
    });

    it('passes custom summarization instructions through', async () => {
      const { sm, ids } = seedSession([
        { role: 'user', content: 'first' },
        { role: 'assistant', content: [{ type: 'text', text: 'a' }] },
        { role: 'user', content: 'second' },
      ]);
      const session = buildSession({ sessionManager: sm });
      (session as any)._model = MODEL;
      const gen = vi.spyOn(branchSummarization, 'generateBranchSummary').mockResolvedValue({ summary: 'S' } as any);
      await session.navigateTree(ids[0], { summarize: true, customInstructions: 'CI', replaceInstructions: true });
      expect(gen.mock.calls[0][1]).toMatchObject({ customInstructions: 'CI', replaceInstructions: true });
    });

    it('returns cancelled+aborted when the summarizer aborts', async () => {
      const { sm, ids } = seedSession([
        { role: 'user', content: 'first' },
        { role: 'assistant', content: [{ type: 'text', text: 'a' }] },
        { role: 'user', content: 'second' },
      ]);
      const session = buildSession({ sessionManager: sm });
      (session as any)._model = MODEL;
      vi.spyOn(branchSummarization, 'generateBranchSummary').mockResolvedValue({ aborted: true } as any);
      expect(await session.navigateTree(ids[0], { summarize: true })).toEqual({ cancelled: true, aborted: true });
    });

    it('throws when the summarizer reports an error', async () => {
      const { sm, ids } = seedSession([
        { role: 'user', content: 'first' },
        { role: 'assistant', content: [{ type: 'text', text: 'a' }] },
        { role: 'user', content: 'second' },
      ]);
      const session = buildSession({ sessionManager: sm });
      (session as any)._model = MODEL;
      vi.spyOn(branchSummarization, 'generateBranchSummary').mockResolvedValue({ error: 'SUMM-FAIL' } as any);
      await expect(session.navigateTree(ids[0], { summarize: true })).rejects.toThrow('SUMM-FAIL');
    });

    it('throws when the model has no API key for summarization', async () => {
      const { sm, ids } = seedSession([
        { role: 'user', content: 'first' },
        { role: 'assistant', content: [{ type: 'text', text: 'a' }] },
        { role: 'user', content: 'second' },
      ]);
      const registry = new DefaultModelRegistry();
      const session = buildSession({ sessionManager: sm, modelRegistry: registry });
      (session as any)._model = MODEL;
      vi.spyOn(registry, 'getApiKeyAndHeaders').mockResolvedValue({ ok: false });
      await expect(session.navigateTree(ids[0], { summarize: true })).rejects.toThrow('No API key for openai/gpt-4');
    });

    it('navigates plainly when there is nothing to summarize', async () => {
      const { sm, ids } = seedSession([
        { role: 'user', content: 'first' },
        { role: 'assistant', content: [{ type: 'text', text: 'a' }] },
        { role: 'user', content: 'second' },
      ]);
      const session = buildSession({ sessionManager: sm });
      (session as any)._model = MODEL;
      vi.spyOn(branchSummarization, 'collectEntriesForBranchSummary').mockReturnValue({
        entries: [],
        commonAncestorId: null,
      });
      const result = await session.navigateTree(ids[0], { summarize: true });
      expect(result).toMatchObject({ cancelled: false, editorText: 'first' });
      expect(result.summaryEntry).toBeUndefined();
    });

    it('honours an extension hook that cancels the navigation', async () => {
      const { sm, ids } = seedSession([
        { role: 'user', content: 'first' },
        { role: 'assistant', content: [{ type: 'text', text: 'a' }] },
        { role: 'user', content: 'second' },
      ]);
      const emit = vi.fn().mockResolvedValue({ cancel: true });
      const session = buildSession({ sessionManager: sm, config: { extensionRunner: { emit, hasHandlers: () => true } } });
      expect(await session.navigateTree(ids[0])).toEqual({ cancelled: true });
      expect(emit).toHaveBeenCalledTimes(1);
      expect(emit.mock.calls[0][0]).toMatchObject({ type: 'session_before_tree' });
    });

    it('uses an extension-provided summary and label', async () => {
      const { sm, ids } = seedSession([
        { role: 'user', content: 'first' },
        { role: 'assistant', content: [{ type: 'text', text: 'a' }] },
        { role: 'user', content: 'second' },
      ]);
      const emit = vi.fn().mockResolvedValue({ summary: 'EXTS', details: { e: 1 } });
      const session = buildSession({ sessionManager: sm, config: { extensionRunner: { emit, hasHandlers: () => true } } });
      (session as any)._model = MODEL;
      const events: any[] = [];
      session.subscribe((e: any) => events.push(e));
      const result = await session.navigateTree(ids[0], { summarize: true, label: 'LBL' });
      expect(result.summaryEntry).toMatchObject({ type: 'branch_summary', summary: 'EXTS', fromHook: true });
      expect(events).toEqual([]); // extension summary path returns before emitting session_tree
      expect(sm.findByLabel('LBL').map((e) => e.id)).toContain(result.summaryEntry!.id);
    });

    it('applies extension-provided instructions when no summary is supplied', async () => {
      const { sm, ids } = seedSession([
        { role: 'user', content: 'first' },
        { role: 'assistant', content: [{ type: 'text', text: 'a' }] },
        { role: 'user', content: 'second' },
      ]);
      const emit = vi.fn().mockResolvedValue({ customInstructions: 'CI', replaceInstructions: true, label: 'LBL' });
      const session = buildSession({ sessionManager: sm, config: { extensionRunner: { emit, hasHandlers: () => true } } });
      (session as any)._model = MODEL;
      const gen = vi.spyOn(branchSummarization, 'generateBranchSummary').mockResolvedValue({ summary: 'S' } as any);
      const result = await session.navigateTree(ids[0], { summarize: true });
      expect(gen.mock.calls[0][1]).toMatchObject({ customInstructions: 'CI', replaceInstructions: true });
      expect(result.summaryEntry).toMatchObject({ summary: 'S' });
      expect(sm.findByLabel('LBL').map((e) => e.id)).toContain(result.summaryEntry!.id);
    });

    it('continues with default behaviour when the extension hook throws', async () => {
      const sm = SessionManager.create('/test', makeTmpDir('deepcov-nav-ext-err-'));
      const a = sm.appendMessage({ role: 'user', content: 'a' });
      sm.appendMessage({ role: 'assistant', content: [{ type: 'text', text: 'b' }] });
      const emit = vi.fn().mockRejectedValue(new Error('ext boom'));
      const session = buildSession({ sessionManager: sm, config: { extensionRunner: { emit, hasHandlers: () => true } } });
      expect(await session.navigateTree(a)).toMatchObject({ cancelled: false, editorText: 'a' });
    });
  });

  // =========================================================================
  // 14. dispose / extension bindings
  // =========================================================================

  describe('dispose and extension bindings', () => {
    it('dispose aborts every abort controller and detaches listeners', () => {
      const session = buildSession();
      const unsubscribe = vi.fn();
      (session as any)._unsubscribeAgent = unsubscribe;
      (session as any)._compactionAbortController = { abort: vi.fn() };
      (session as any)._autoCompactionAbortController = { abort: vi.fn() };
      (session as any)._branchSummaryAbortController = { abort: vi.fn() };
      (session as any)._retryPromise = Promise.resolve();
      (session as any)._retryResolve = vi.fn();
      expect(() => session.dispose()).not.toThrow();
      expect(unsubscribe).toHaveBeenCalledTimes(1);
      expect((session as any)._compactionAbortController.abort).toHaveBeenCalled();
      expect((session as any)._autoCompactionAbortController.abort).toHaveBeenCalled();
      expect((session as any)._branchSummaryAbortController.abort).toHaveBeenCalled();
      expect(() => session.dispose()).not.toThrow();
    });

    it('bindExtensions applies every binding and emits session_start', async () => {
      const runner = {
        emit: vi.fn().mockResolvedValue({}),
        setUIContext: vi.fn(),
        bindCommandContext: vi.fn(),
        onError: vi.fn(),
        hasHandlers: () => false,
      };
      const onError = vi.fn();
      const session = buildSession({ config: { extensionRunner: runner } });
      await session.bindExtensions({
        uiContext: { name: 'ui' },
        commandContextActions: { a: 1 },
        shutdownHandler: () => {},
        onError,
      });
      expect(runner.setUIContext).toHaveBeenCalledWith({ name: 'ui' });
      expect(runner.bindCommandContext).toHaveBeenCalledWith({ a: 1 });
      expect(runner.onError).toHaveBeenCalledWith(onError);
      expect(runner.emit).toHaveBeenCalledWith({ type: 'session_start', reason: 'startup' });
    });

    it('bindExtensions tolerates partial bindings', async () => {
      const runner = { emit: vi.fn().mockResolvedValue({}) };
      const session = buildSession({ config: { extensionRunner: runner } });
      await expect(session.bindExtensions({})).resolves.toBeUndefined();
      expect(runner.emit).toHaveBeenCalledTimes(1);
    });

    it('bindExtensions without a runner throws (BUG-1 evidence)', async () => {
      // Documented defect: bindExtensions() calls _applyExtensionBindings(this._extensionRunner!)
      // unconditionally, so calling it on a session created without an extension
      // runner raises "Cannot read properties of undefined (reading 'setUIContext')"
      // (agent-session.ts:1389 -> :1394). Asserted here to pin current behaviour.
      const session = buildSession();
      await expect(session.bindExtensions({})).rejects.toThrow(/Cannot read properties of undefined/);
    });

    it('_disconnectFromAgent / _reconnectToAgent manage the subscription once', () => {
      const agent = makeAgent();
      const session = buildSession({ agent });
      (session as any)._unsubscribeAgent = undefined;
      (session as any)._reconnectToAgent();
      expect(agent.subscribe).toHaveBeenCalledTimes(2);
      (session as any)._reconnectToAgent(); // already connected: no-op
      expect(agent.subscribe).toHaveBeenCalledTimes(2);
      (session as any)._disconnectFromAgent();
      expect((session as any)._unsubscribeAgent).toBeUndefined();
    });
  });

  // =========================================================================
  // 15. Agent state accessors
  // =========================================================================

  describe('agent state accessors', () => {
    it('prefers agent.runner.state and aliases history onto messages', () => {
      const agent = makeAgent({ runner: { state: { history: [{ role: 'user', content: 'x' }] } } });
      const session = buildSession({ agent });
      const state = (session as any)._agentState;
      expect(state.history).toHaveLength(1);
      expect(state.messages).toBe(state.history);
      expect(session.messages).toHaveLength(1);
    });

    it('falls back to agent.state when there is no runner', () => {
      const agent = makeAgent({ state: { history: [{ role: 'user', content: 'x' }] } });
      const session = buildSession({ agent });
      expect((session as any)._agentState.history).toHaveLength(1);
    });

    it('falls back to the cached state when the agent exposes neither', () => {
      const agent: any = makeAgent();
      delete agent.state;
      const session = buildSession({ agent });
      expect((session as any)._agentState).toEqual({ history: [] });
    });

    it('the setter updates the cached state and the agent state', () => {
      const agent = makeAgent();
      const session = buildSession({ agent });
      const next = { history: [{ role: 'user', content: 'new' }] };
      (session as any)._agentState = next;
      expect((agent as any).state).toBe(next);
      expect(session.messages).toHaveLength(1);
    });
  });

  // =========================================================================
  // 16. Auto-compaction checks
  // =========================================================================

  describe('_checkCompaction', () => {
    function buildCompactionSession(history: any[], overrides: any = {}) {
      const session = buildSession({
        settingsManager: (() => {
          const s = makeSettings();
          (s as any).getCompactionSettings = () => ({ enabled: true, reserveTokens: 10, keepRecentTokens: 10 });
          return s;
        })(),
      });
      (session as any)._model = { id: 'gpt-4', provider: 'openai', contextWindow: 100 };
      (session as any)._agentState = { history };
      (session as any)._runAutoCompaction = vi.fn().mockResolvedValue(undefined);
      (session as any)._emit = vi.fn();
      (session.sessionManager as any).getLatestCompactionEntry = vi.fn().mockReturnValue(null);
      Object.assign(session as any, overrides);
      return session as any;
    }

    it('returns early when compaction is disabled', async () => {
      const session = buildSession();
      (session as any)._model = { id: 'gpt-4', provider: 'openai', contextWindow: 100 };
      (session as any)._agentState = { history: [] };
      (session as any)._runAutoCompaction = vi.fn().mockResolvedValue(undefined);
      (session as any).settingsManager.getCompactionSettings = () => ({ enabled: false, reserveTokens: 10, keepRecentTokens: 10 });
      await (session as any)._checkCompaction({ role: 'assistant', stopReason: 'stop', timestamp: Date.now() });
      expect((session as any)._runAutoCompaction).not.toHaveBeenCalled();
    });

    it('returns early for aborted messages', async () => {
      const session = buildCompactionSession([]);
      await session._checkCompaction({ role: 'assistant', stopReason: 'aborted', timestamp: Date.now() });
      expect(session._runAutoCompaction).not.toHaveBeenCalled();
    });

    it('returns early for messages older than the latest compaction entry', async () => {
      const session = buildCompactionSession([]);
      (session.sessionManager as any).getLatestCompactionEntry = vi.fn().mockReturnValue({ timestamp: 10_000 });
      await session._checkCompaction({ role: 'assistant', stopReason: 'stop', timestamp: 5_000 });
      expect(session._runAutoCompaction).not.toHaveBeenCalled();
    });

    it('triggers overflow compaction and marks the recovery attempt', async () => {
      const session = buildCompactionSession([{ role: 'user', content: 'u' }, { role: 'assistant', content: [], stopReason: 'context_overflow' }]);
      await session._checkCompaction({
        role: 'assistant',
        stopReason: 'context_overflow',
        provider: 'openai',
        model: 'gpt-4',
        timestamp: Date.now(),
      });
      expect(session._runAutoCompaction).toHaveBeenCalledWith('overflow', true);
      expect(session._overflowRecoveryAttempted).toBe(true);
      expect(session._agentState.history).toHaveLength(1); // trailing error message dropped
    });

    it('keeps history intact when the last message is not the failing assistant turn', async () => {
      const session = buildCompactionSession([{ role: 'user', content: 'u' }]);
      await session._checkCompaction({
        role: 'assistant',
        stopReason: 'context_overflow',
        provider: 'openai',
        model: 'gpt-4',
        timestamp: Date.now(),
      });
      expect(session._runAutoCompaction).toHaveBeenCalledWith('overflow', true);
      expect(session._agentState.history).toHaveLength(1);
    });

    it('emits a terminal compaction_end when overflow recovery already ran', async () => {
      const session = buildCompactionSession([]);
      session._overflowRecoveryAttempted = true;
      await session._checkCompaction({
        role: 'assistant',
        stopReason: 'context_overflow',
        provider: 'openai',
        model: 'gpt-4',
        timestamp: Date.now(),
      });
      expect(session._emit).toHaveBeenCalledWith({
        type: 'compaction_end',
        reason: 'overflow',
        result: undefined,
        aborted: false,
        willRetry: false,
        errorMessage: expect.stringContaining('Context overflow recovery failed after one compact-and-retry attempt'),
      });
      expect(session._runAutoCompaction).not.toHaveBeenCalled();
    });

    it('triggers threshold compaction from usage data', async () => {
      const session = buildCompactionSession([]);
      await session._checkCompaction({
        role: 'assistant',
        stopReason: 'stop',
        usage: { total: 95 },
        provider: 'openai',
        model: 'gpt-4',
        timestamp: Date.now(),
      });
      expect(session._runAutoCompaction).toHaveBeenCalledWith('threshold', false);
    });

    it('skips threshold compaction when usage is comfortably below the limit', async () => {
      const session = buildCompactionSession([]);
      await session._checkCompaction({
        role: 'assistant',
        stopReason: 'stop',
        usage: { total: 5 },
        provider: 'openai',
        model: 'gpt-4',
        timestamp: Date.now(),
      });
      expect(session._runAutoCompaction).not.toHaveBeenCalled();
    });

    it('treats a missing context window as 0 when evaluating usage', async () => {
      const session = buildCompactionSession([]);
      session._model = { id: 'gpt-4', provider: 'openai' }; // no contextWindow
      await session._checkCompaction({ role: 'assistant', stopReason: 'stop', usage: { total: 5 }, timestamp: Date.now() });
      expect(session._runAutoCompaction).toHaveBeenCalledWith('threshold', false);
    });

    it('ignores errored messages without any usage data', async () => {
      const session = buildCompactionSession([{ role: 'user', content: 'u' }]);
      await session._checkCompaction({ role: 'assistant', stopReason: 'error', timestamp: Date.now() });
      expect(session._runAutoCompaction).not.toHaveBeenCalled();
    });

    it('ignores errored messages whose usage predates the last compaction', async () => {
      const session = buildCompactionSession([
        { role: 'assistant', content: [], stopReason: 'stop', usage: { total: 95 }, timestamp: 1_000 },
      ]);
      (session.sessionManager as any).getLatestCompactionEntry = vi.fn().mockReturnValue({ timestamp: 2_000 });
      await session._checkCompaction({ role: 'assistant', stopReason: 'error', timestamp: 1_500 });
      expect(session._runAutoCompaction).not.toHaveBeenCalled();
    });

    it('estimates from usage recorded after the last compaction', async () => {
      const session = buildCompactionSession([
        { role: 'assistant', content: [], stopReason: 'stop', usage: { total: 95 }, timestamp: 5_000 },
      ]);
      (session.sessionManager as any).getLatestCompactionEntry = vi.fn().mockReturnValue({ timestamp: 2_000 });
      await session._checkCompaction({ role: 'assistant', stopReason: 'error', timestamp: 6_000 });
      expect(session._runAutoCompaction).toHaveBeenCalledWith('threshold', false);
    });
  });

  describe('_runAutoCompaction', () => {
    function buildAutoSession() {
      const session = buildSession();
      (session as any)._model = MODEL;
      (session as any)._emit = vi.fn();
      (session as any)._autoCompactionAbortController = undefined;
      (session.sessionManager as any).getBranch = vi.fn().mockReturnValue([]);
      (session as any).settingsManager.getCompactionSettings = () => ({ enabled: true, reserveTokens: 10, keepRecentTokens: 10 });
      (session.modelRegistry as any).getApiKeyAndHeaders = vi.fn().mockResolvedValue({ ok: true, apiKey: 'k', headers: {} });
      (session.sessionManager as any).buildSessionContext = vi.fn().mockReturnValue({ messages: [] });
      (session.agent as any).getRunner = () => ({ recordCompaction: vi.fn() });
      return session as any;
    }

    it('returns early when a compaction is already running', async () => {
      const session = buildAutoSession();
      session._autoCompactionAbortController = { abort: vi.fn() };
      await session._runAutoCompaction('overflow', false);
      expect(session._emit).not.toHaveBeenCalled();
    });

    it('emits compaction_end when no model is selected', async () => {
      const session = buildAutoSession();
      session._model = undefined;
      await session._runAutoCompaction('overflow', false);
      expect(session._emit).toHaveBeenCalledWith({
        type: 'compaction_end',
        reason: 'overflow',
        result: undefined,
        aborted: false,
        willRetry: false,
      });
    });

    it('emits compaction_end when auth is missing', async () => {
      const session = buildAutoSession();
      (session.modelRegistry as any).getApiKeyAndHeaders = vi.fn().mockResolvedValue({ ok: false });
      await session._runAutoCompaction('threshold', true);
      expect(session._emit).toHaveBeenCalledWith({
        type: 'compaction_end',
        reason: 'threshold',
        result: undefined,
        aborted: false,
        willRetry: true,
      });
    });

    it('emits compaction_end when prepareCompaction returns null', async () => {
      const session = buildAutoSession();
      vi.spyOn(compaction, 'prepareCompaction').mockReturnValue(null);
      await session._runAutoCompaction('overflow', false);
      expect(session._emit).toHaveBeenCalledWith({
        type: 'compaction_end',
        reason: 'overflow',
        result: undefined,
        aborted: false,
        willRetry: false,
      });
    });

    it('runs the full successful auto-compaction flow', async () => {
      const session = buildAutoSession();
      vi.spyOn(compaction, 'prepareCompaction').mockReturnValue({
        firstKeptEntryId: 'e1',
        messagesToSummarize: [],
        tokensBefore: 3,
      } as any);
      vi.spyOn(compaction, 'compact').mockResolvedValue({
        summary: 'S',
        details: {},
        firstKeptEntryId: 'e1',
        tokensBefore: 3,
        tokensAfter: 1,
      } as any);
      await session._runAutoCompaction('threshold', false);
      expect(session.sessionManager.appendCompaction).toHaveBeenCalledWith('S', 'e1', 3, {}, false);
      expect(session._emit).toHaveBeenCalledWith({
        type: 'compaction_end',
        reason: 'threshold',
        result: { summary: 'S', tokensBefore: 3, entriesAdded: 1 },
        aborted: false,
        willRetry: false,
      });
      expect(session._autoCompactionAbortController).toBeUndefined();
    });

    it('resumes the agent after an overflow compaction (willRetry)', async () => {
      const session = buildAutoSession();
      vi.spyOn(compaction, 'prepareCompaction').mockReturnValue({
        firstKeptEntryId: 'e1',
        messagesToSummarize: [],
        tokensBefore: 3,
      } as any);
      vi.spyOn(compaction, 'compact').mockResolvedValue({
        summary: 'S',
        details: {},
        firstKeptEntryId: 'e1',
        tokensBefore: 3,
        tokensAfter: 1,
      } as any);
      await session._runAutoCompaction('overflow', true);
      await new Promise((r) => setTimeout(r, 5));
      expect((session.agent as any).resume).toHaveBeenCalledTimes(1);
    });

    it('resumes the agent after a threshold compaction while streaming', async () => {
      const session = buildAutoSession();
      (session.agent as any).state = { history: [], isRunning: true };
      vi.spyOn(compaction, 'prepareCompaction').mockReturnValue({
        firstKeptEntryId: 'e1',
        messagesToSummarize: [],
        tokensBefore: 3,
      } as any);
      vi.spyOn(compaction, 'compact').mockResolvedValue({
        summary: 'S',
        details: {},
        firstKeptEntryId: 'e1',
        tokensBefore: 3,
        tokensAfter: 1,
      } as any);
      await session._runAutoCompaction('threshold', false);
      await new Promise((r) => setTimeout(r, 5));
      expect((session.agent as any).resume).toHaveBeenCalledTimes(1);
    });

    it('wraps Error failures per reason and does not rethrow', async () => {
      const session = buildAutoSession();
      vi.spyOn(compaction, 'prepareCompaction').mockReturnValue({
        firstKeptEntryId: 'e1',
        messagesToSummarize: [],
        tokensBefore: 3,
      } as any);
      vi.spyOn(compaction, 'compact').mockRejectedValue(new Error('fail'));
      await session._runAutoCompaction('overflow', false);
      expect(session._emit).toHaveBeenCalledWith(
        expect.objectContaining({ errorMessage: 'Context overflow recovery failed: fail' }),
      );
      const other = buildAutoSession();
      vi.spyOn(compaction, 'prepareCompaction').mockReturnValue({
        firstKeptEntryId: 'e1',
        messagesToSummarize: [],
        tokensBefore: 3,
      } as any);
      vi.spyOn(compaction, 'compact').mockRejectedValue(new Error('fail2'));
      await other._runAutoCompaction('threshold', false);
      expect(other._emit).toHaveBeenCalledWith(
        expect.objectContaining({ errorMessage: 'Auto-compaction failed: fail2' }),
      );
    });

    it('classifies non-Error failures as "compaction failed"', async () => {
      const session = buildAutoSession();
      vi.spyOn(compaction, 'prepareCompaction').mockReturnValue({
        firstKeptEntryId: 'e1',
        messagesToSummarize: [],
        tokensBefore: 3,
      } as any);
      vi.spyOn(compaction, 'compact').mockRejectedValue('stringfail');
      await session._runAutoCompaction('threshold', false);
      expect(session._emit).toHaveBeenCalledWith(
        expect.objectContaining({ errorMessage: 'Auto-compaction failed: compaction failed' }),
      );
    });
  });

  // =========================================================================
  // 17. Tree / entries / stats helpers
  // =========================================================================

  describe('tree, entries and stats helpers', () => {
    it('getTree / getLeafId delegate to the session manager', () => {
      const tree = [{ id: 'root', children: [] }];
      const session = buildSession({ sessionManager: makeSessionManager({ getTree: vi.fn().mockReturnValue(tree) }) });
      expect(session.getTree()).toBe(tree);
      expect(session.getLeafId()).toBe('leaf-123');
    });

    it('getUserMessagesForForking skips non-message and non-user entries', () => {
      const entries = [
        { id: 'x', type: 'thinking_level_change' },
        { id: 'y', type: 'message', message: { role: 'assistant', content: 'a' } },
        { id: 'z', type: 'message', message: { role: 'user', content: 'str' } },
        { id: 'w', type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'arr' }] } },
      ];
      const session = buildSession({ sessionManager: makeSessionManager({ getEntries: vi.fn().mockReturnValue(entries) }) });
      expect(session.getUserMessagesForForking()).toEqual([
        { entryId: 'z', text: 'str' },
        { entryId: 'w', text: 'arr' },
      ]);
    });

    it('_extractUserMessageText handles string, array and other shapes', () => {
      const session = buildSession();
      const extract = (session as any)._extractUserMessageText.bind(session);
      expect(extract('str')).toBe('str');
      expect(extract([{ type: 'text', text: 'a' }, { type: 'image' }, { type: 'text', text: 'b' }])).toBe('ab');
      expect(extract(42 as any)).toBe('');
    });

    it('getLastAssistantText skips aborted/empty messages and joins text blocks', () => {
      const session = buildSession();
      (session as any)._agentState = {
        history: [
          { role: 'assistant', stopReason: 'aborted' },
          { role: 'assistant', content: [{ type: 'text', text: 'Hello' }, { type: 'thinking' }, { type: 'text', text: 'World' }] },
        ],
      };
      expect(session.getLastAssistantText()).toBe('HelloWorld');
      (session as any)._agentState = { history: [{ role: 'user', content: 'u' }] };
      expect(session.getLastAssistantText()).toBeUndefined();
      (session as any)._agentState = { history: [{ role: 'assistant', content: [{ type: 'image' }] }] };
      expect(session.getLastAssistantText()).toBeUndefined();
    });

    it('_findLastAssistantMessage scans backwards', () => {
      const session = buildSession();
      (session as any)._agentState = { history: [{ role: 'user' }, { role: 'assistant', content: 'A' }] };
      expect((session as any)._findLastAssistantMessage()).toEqual({ role: 'assistant', content: 'A' });
      (session as any)._agentState = { history: [{ role: 'user' }] };
      expect((session as any)._findLastAssistantMessage()).toBeUndefined();
    });

    it('_extractTextFromTurn joins only text blocks', () => {
      const session = buildSession();
      expect((session as any)._extractTextFromTurn([{ type: 'text', text: 'a' }, { type: 'image' }, { type: 'text', text: 'b' }]))
        .toBe('a b');
    });

    it('_getUserMessageText reads strings, arrays and rejects non-user messages', () => {
      const session = buildSession();
      const read = (session as any)._getUserMessageText.bind(session);
      expect(read({ role: 'user', content: 'str' })).toBe('str');
      expect(read({ role: 'user', content: [{ type: 'text', text: 'x' }] })).toBe('x');
      expect(read({ role: 'assistant', content: 'x' })).toBe('');
    });

    it('getSessionStats aggregates messages, tool calls and usage', () => {
      const messages = [
        { role: 'user', content: [{ type: 'text', text: 'h' }] },
        {
          role: 'assistant',
          content: [{ type: 'toolCall' }],
          usage: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4, cost: { total: 0.5 } },
        },
        { role: 'toolResult', content: 'x' },
      ];
      const session = buildSession();
      (session as any)._agentState = { history: messages };
      const stats = session.getSessionStats();
      expect(stats).toMatchObject({
        sessionId: 'sid',
        userMessages: 1,
        assistantMessages: 1,
        toolCalls: 1,
        toolResults: 1,
        totalMessages: 3,
        cost: 0.5,
      });
      expect(stats.tokens).toEqual({ input: 1, output: 2, cacheRead: 3, cacheWrite: 4, total: 10 });
    });

    it('getSessionStats tolerates assistant messages without content or usage', () => {
      const session = buildSession();
      (session as any)._agentState = { history: [{ role: 'assistant' }] };
      expect(session.getSessionStats()).toMatchObject({ toolCalls: 0, totalMessages: 1, cost: 0 });
    });

    it('getContextUsage reports undefined without a usable context window', () => {
      const session = buildSession();
      (session as any)._model = undefined;
      expect(session.getContextUsage()).toBeUndefined();
      (session as any)._model = { id: 'x', provider: 'openai', contextWindow: 0 };
      expect(session.getContextUsage()).toBeUndefined();
      (session as any)._model = MODEL;
      (session as any)._agentState = { history: [{ role: 'user', content: 'hello world' }] };
      expect(session.getContextUsage()).toMatchObject({ contextWindow: 128000, tokens: expect.any(Number) });
    });

    it('abortBranchSummary aborts a pending branch summary controller', () => {
      const session = buildSession();
      const abort = vi.fn();
      (session as any)._branchSummaryAbortController = { abort };
      session.abortBranchSummary();
      expect(abort).toHaveBeenCalledTimes(1);
    });
  });

  // =========================================================================
  // 17b. Residual guard branches
  // =========================================================================

  describe('residual guard branches', () => {
    it('setActiveToolsByName skips unregistering when the agent has no unregisterTool', () => {
      const agent: any = makeAgent();
      delete agent.unregisterTool;
      agent.getToolNames = () => ['ct'];
      const session = buildSession({
        agent,
        config: { customTools: [{ name: 'ct', description: 'd', parameters: {}, handler: async () => ({}) }] },
      });
      expect(() => session.setActiveToolsByName([])).not.toThrow();
    });

    it('navigates when the extension hook returns no directives', async () => {
      const sm = SessionManager.create('/test', makeTmpDir('deepcov-nav-empty-ext-'));
      const a = sm.appendMessage({ role: 'user', content: 'a' });
      sm.appendMessage({ role: 'assistant', content: [{ type: 'text', text: 'b' }] });
      const emit = vi.fn().mockResolvedValue({});
      const session = buildSession({ sessionManager: sm, config: { extensionRunner: { emit, hasHandlers: () => true } } });
      expect(await session.navigateTree(a)).toMatchObject({ cancelled: false, editorText: 'a' });
    });

    it('navigates to a user message with non-text content without editor text', async () => {
      const sm = SessionManager.create('/test', makeTmpDir('deepcov-nav-objcontent-'));
      sm.appendMessage({ role: 'user', content: [{ type: 'text', text: 'first' }] });
      const target = sm.appendMessage({ role: 'user', content: { weird: true } });
      sm.appendMessage({ role: 'assistant', content: [{ type: 'text', text: 'b' }] });
      const session = buildSession({ sessionManager: sm });
      const result = await session.navigateTree(target);
      expect(result).toMatchObject({ cancelled: false, editorText: undefined });
    });

    it('creates an extension summary without a label', async () => {
      const sm = SessionManager.create('/test', makeTmpDir('deepcov-nav-ext-nolabel-'));
      const first = sm.appendMessage({ role: 'user', content: 'first' });
      sm.appendMessage({ role: 'assistant', content: [{ type: 'text', text: 'b' }] });
      const emit = vi.fn().mockResolvedValue({ summary: 'EXTS-2', details: {} });
      const session = buildSession({ sessionManager: sm, config: { extensionRunner: { emit, hasHandlers: () => true } } });
      (session as any)._model = MODEL;
      const result = await session.navigateTree(first, { summarize: true });
      expect(result.summaryEntry).toMatchObject({ summary: 'EXTS-2', fromHook: true });
    });

    it('_clampThinkingLevel returns the level when it is available', () => {
      const session = buildSession();
      expect((session as any)._clampThinkingLevel('high', ['off', 'high'])).toBe('high');
    });

    it('_disconnectFromAgent tolerates a missing subscription', () => {
      const session = buildSession();
      (session as any)._unsubscribeAgent = undefined;
      expect(() => (session as any)._disconnectFromAgent()).not.toThrow();
    });

    it('_handleRetryableError forwards status and code hints', async () => {
      const session = buildSession();
      (session as any)._model = MODEL;
      (session.agent as any).getModel = vi.fn().mockReturnValue({ provider: 'openai-hint', id: 'gpt-4' });
      const events: any[] = [];
      session.subscribe((e: any) => events.push(e));
      const result = await (session as any)._handleRetryableError({
        errorMessage: 'boom',
        status: 429,
        code: 'ECONNRESET',
      });
      expect(result).toBe(true);
      expect(events[0]).toMatchObject({ errorMessage: 'boom', attempt: 1 });
      resetCircuitBreaker('openai-hint:gpt-4');
    });

    it('_handleRetryableError reports exhausted retries for a failed resume', async () => {
      const session = buildSession();
      (session as any)._model = MODEL;
      (session.agent as any).getModel = vi.fn().mockReturnValue({ provider: 'openai-exhausted', id: 'gpt-4' });
      (session as any)._retryMaxAttempts = 1; // this failure is the last attempt
      (session.agent as any).resume = vi.fn().mockRejectedValue('stringfail'); // rejection without .message
      const result = await (session as any)._handleRetryableError({ errorMessage: 'Rate limit exceeded' });
      expect(result).toBe(false);
      expect((session as any)._retryAttempt).toBe(1);
      expect((session as any)._retryPromise).toBeUndefined();
      resetCircuitBreaker('openai-exhausted:gpt-4');
    });

    it('_handleRetryableError keeps a failed resume recoverable within the attempt budget', async () => {
      const session = buildSession();
      (session as any)._model = MODEL;
      (session.agent as any).getModel = vi.fn().mockReturnValue({ provider: 'openai-partial', id: 'gpt-4' });
      (session as any)._retryMaxAttempts = undefined; // falls back to settings.maxRetries (2)
      (session.agent as any).resume = vi.fn().mockRejectedValue(new Error('resume failed'));
      const result = await (session as any)._handleRetryableError({ errorMessage: 'Rate limit exceeded' });
      expect(result).toBe(false);
      expect((session as any)._retryAttempt).toBe(1);
      expect((session as any)._retryPromise).toBeUndefined();
      resetCircuitBreaker('openai-partial:gpt-4');
    });

    it('estimates usage without any compaction entry', async () => {
      const session = buildSession({
        settingsManager: (() => {
          const s = makeSettings();
          (s as any).getCompactionSettings = () => ({ enabled: true, reserveTokens: 10, keepRecentTokens: 10 });
          return s;
        })(),
      });
      (session as any)._model = { id: 'gpt-4', provider: 'openai', contextWindow: 100 };
      (session as any)._agentState = {
        history: [{ role: 'assistant', content: [], stopReason: 'stop', usage: { total: 95 }, timestamp: 1_000 }],
      };
      (session as any)._runAutoCompaction = vi.fn().mockResolvedValue(undefined);
      (session.sessionManager as any).getLatestCompactionEntry = vi.fn().mockReturnValue(null);
      await (session as any)._checkCompaction({ role: 'assistant', stopReason: 'error', timestamp: 5_000 });
      expect((session as any)._runAutoCompaction).toHaveBeenCalledWith('threshold', false);
    });

    it('ignores usage that predates the last compaction even for a newer message', async () => {
      const session = buildSession({
        settingsManager: (() => {
          const s = makeSettings();
          (s as any).getCompactionSettings = () => ({ enabled: true, reserveTokens: 10, keepRecentTokens: 10 });
          return s;
        })(),
      });
      (session as any)._model = { id: 'gpt-4', provider: 'openai', contextWindow: 100 };
      (session as any)._agentState = {
        history: [{ role: 'assistant', content: [], stopReason: 'stop', usage: { total: 95 }, timestamp: 1_000 }],
      };
      (session as any)._runAutoCompaction = vi.fn().mockResolvedValue(undefined);
      (session.sessionManager as any).getLatestCompactionEntry = vi.fn().mockReturnValue({ timestamp: 2_000 });
      await (session as any)._checkCompaction({ role: 'assistant', stopReason: 'error', timestamp: 6_000 });
      expect((session as any)._runAutoCompaction).not.toHaveBeenCalled();
    });

    it('getLastAssistantText tolerates assistant messages without content', () => {
      const session = buildSession();
      // reverse iteration visits the no-content assistant first: `content || []`
      (session as any)._agentState = {
        history: [
          { role: 'assistant', content: [{ type: 'text', text: 'ok' }] },
          { role: 'assistant', stopReason: 'stop' },
        ],
      };
      expect(session.getLastAssistantText()).toBe('ok');
    });

    it('getContextUsage treats a missing contextWindow as zero', () => {
      const session = buildSession();
      (session as any)._model = { id: 'x', provider: 'openai' };
      expect(session.getContextUsage()).toBeUndefined();
    });
  });

  // =========================================================================
  // 18. Performance tracking + parseSkillBlock
  // =========================================================================

  describe('performance tracking and skill parsing', () => {
    it('getPerformanceStats returns null without a tracker', () => {
      const session = buildSession();
      expect(session.getPerformanceStats()).toBeNull();
      expect(() => session.stopPerformanceTracking()).not.toThrow();
    });

    it('getPerformanceStats returns stats when tracking is enabled', () => {
      const session = buildSession({ config: { enablePerformanceTracking: true } });
      (session as any)._performanceTracker.record();
      const stats = session.getPerformanceStats();
      expect(stats).not.toBeNull();
      expect(Object.keys(stats!)).toEqual([
        'sampleCount',
        'timeSpanMS',
        'avgCpuUserMS',
        'avgCpuSystemMS',
        'avgRSSMB',
        'avgHeapUsedMB',
        'peakRSSMB',
        'peakHeapUsedMB',
      ]);
      const stop = vi.spyOn((session as any)._performanceTracker, 'stop');
      session.stopPerformanceTracking();
      expect(stop).toHaveBeenCalledTimes(1);
    });

    it('parseSkillBlock returns null for non-skill text', () => {
      expect(parseSkillBlock('just text')).toBeNull();
    });

    it('parseSkillBlock parses a skill block without a trailing user message', () => {
      expect(parseSkillBlock('<skill name="n" location="loc">\nbody\n</skill>')).toEqual({
        name: 'n',
        location: 'loc',
        content: 'body',
        userMessage: undefined,
      });
    });

    it('parseSkillBlock captures the trailing user message', () => {
      expect(parseSkillBlock('<skill name="n" location="loc">\nbody\n</skill>\n\nuser msg')).toEqual({
        name: 'n',
        location: 'loc',
        content: 'body',
        userMessage: 'user msg',
      });
    });
  });
});
