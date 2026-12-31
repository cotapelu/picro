// SPDX-License-Identifier: Apache-2.0
/**
 * Unit tests for extensions/runner.ts
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createExtensionRuntime, ExtensionRunner, emitSessionShutdownEvent } from './runner.js';

describe('createExtensionRuntime', () => {
  it('should create runtime with empty flagValues and pendingProviderRegistrations', () => {
    const runtime = createExtensionRuntime();
    
    expect(runtime.flagValues).toBeInstanceOf(Map);
    expect(runtime.flagValues.size).toBe(0);
    expect(runtime.pendingProviderRegistrations).toEqual([]);
  });
});

describe('ExtensionRunner', () => {
  let runner: ExtensionRunner;

  beforeEach(() => {
    runner = new ExtensionRunner();
  });

  describe('constructor', () => {
    it('should create runner with default runtime', () => {
      const runner = new ExtensionRunner();
      expect(runner).toBeInstanceOf(ExtensionRunner);
    });

    it('should create runner with custom runtime', () => {
      const runtime = { flagValues: new Map(), pendingProviderRegistrations: [] };
      const runner = new ExtensionRunner(runtime as any);
      expect(runner).toBeInstanceOf(ExtensionRunner);
    });
  });

  describe('loadExtensions', () => {
    it('should load extensions and runtime from result', () => {
      const mockExtensions = [{ name: 'ext1', commands: new Map(), tools: new Map(), flags: new Map() }];
      const mockRuntime = { flagValues: new Map(), pendingProviderRegistrations: [] };
      
      runner.loadExtensions({ extensions: mockExtensions as any, runtime: mockRuntime as any });
      
      expect(runner.getCommands()).toEqual([]);
      expect(runner.getTools()).toEqual([]);
    });
  });

  describe('hasHandlers', () => {
    it('should return false for unknown event type', () => {
      expect(runner.hasHandlers('unknown_event')).toBe(false);
    });

    it('should return true when handlers exist', () => {
      runner.on('test_event', vi.fn());
      expect(runner.hasHandlers('test_event')).toBe(true);
    });
  });

  describe('on', () => {
    it('should register handler and return unsubscribe function', () => {
      const handler = vi.fn() as any;
      const unsubscribe = runner.on('test_event', handler);
      
      expect(typeof unsubscribe).toBe('function');
      expect(runner.hasHandlers('test_event')).toBe(true);
    });

    it('should unsubscribe when function called', () => {
      const handler = vi.fn() as any;
      const unsubscribe = runner.on('test_event', handler);
      
      unsubscribe();
      expect(runner.hasHandlers('test_event')).toBe(false);
    });

    it('should support multiple handlers for same event', () => {
      const handler1 = vi.fn() as any;
      const handler2 = vi.fn() as any;
      
      runner.on('test_event', handler1);
      runner.on('test_event', handler2);
      
      // Both should be registered
      // Just verify no errors
    });
  });

  describe('emit', () => {
    it('should return undefined when no handlers', async () => {
      const result = await runner.emit({ type: 'unknown_event' });
      expect(result).toBeUndefined();
    });

    it('should call handlers and return last result', async () => {
      const handler1 = vi.fn().mockResolvedValue('result1');
      const handler2 = vi.fn().mockResolvedValue('result2');
      
      runner.on('test_event', handler1);
      runner.on('test_event', handler2);
      
      const result = await runner.emit({ type: 'test_event' });
      
      expect(handler1).toHaveBeenCalled();
      expect(handler2).toHaveBeenCalled();
      // Last handler's result is returned
      expect(result).toBe('result2');
    });

    it('should handle handler errors gracefully', async () => {
      const errorHandler = vi.fn().mockRejectedValue(new Error('Handler error'));
      const goodHandler = vi.fn().mockResolvedValue('ok');
      
      runner.on('test_event', errorHandler);
      runner.on('test_event', goodHandler);
      
      const result = await runner.emit({ type: 'test_event' });
      
      // Should not throw, continue with other handlers
      expect(goodHandler).toHaveBeenCalled();
      expect(result).toBe('ok');
    });

    it('should pass event to handlers', async () => {
      const handler = vi.fn().mockResolvedValue(undefined);
      runner.on('test_event', handler);
      
      await runner.emit({ type: 'test_event', data: 'test_data' });
      
      expect(handler).toHaveBeenCalledWith(expect.objectContaining({ type: 'test_event', data: 'test_data' }));
    });
  });

  describe('emitBeforeAgentStart', () => {
    it('should emit before_agent_start event', async () => {
      const handler = vi.fn().mockResolvedValue({ action: 'continue' });
      runner.on('before_agent_start', handler);
      
      const result = await runner.emitBeforeAgentStart('test prompt', [], 'system prompt', { extra: 'data' });
      
      expect(handler).toHaveBeenCalledWith(expect.objectContaining({
        type: 'before_agent_start',
        prompt: 'test prompt',
        images: [],
        systemPrompt: 'system prompt',
        extra: 'data',
      }));
      expect(result).toEqual({ action: 'continue' });
    });
  });

  describe('emitInput', () => {
    it('should emit input event', async () => {
      const handler = vi.fn().mockResolvedValue({ action: 'pass', text: 'modified' });
      runner.on('input', handler);
      
      const result = await runner.emitInput('test input', [], 'user');
      
      expect(handler).toHaveBeenCalledWith(expect.objectContaining({
        type: 'input',
        text: 'test input',
        images: [],
        source: 'user',
      }));
      expect(result).toEqual({ action: 'pass', text: 'modified' });
    });

    it('should return default when no handlers', async () => {
      const result = await runner.emitInput('test', [], 'user');
      expect(result).toEqual({ action: 'pass' });
    });
  });

  describe('getCommand', () => {
    it('should return undefined when no extensions', () => {
      expect(runner.getCommand('test')).toBeUndefined();
    });

    it('should find command in extensions', () => {
      const mockCommand = { name: 'test', description: 'Test command' };
      runner.loadExtensions({
        extensions: [{
          commands: new Map([['test', mockCommand]]),
          tools: new Map(),
          flags: new Map(),
        }],
        runtime: { flagValues: new Map(), pendingProviderRegistrations: [] },
      });
      
      const cmd = runner.getCommand('test');
      expect(cmd).toBeDefined();
      expect(cmd?.name).toBe('test');
    });

    it('should return undefined for non-existent command', () => {
      runner.loadExtensions({
        extensions: [{ commands: new Map(), tools: new Map(), flags: new Map() }],
        runtime: { flagValues: new Map(), pendingProviderRegistrations: [] },
      });
      
      expect(runner.getCommand('nonexistent')).toBeUndefined();
    });
  });

  describe('getCommands', () => {
    it('should return empty array when no extensions', () => {
      expect(runner.getCommands()).toEqual([]);
    });

    it('should collect commands from all extensions', () => {
      const cmd1 = { name: 'cmd1', description: 'Command 1' };
      const cmd2 = { name: 'cmd2', description: 'Command 2' };
      
      runner.loadExtensions({
        extensions: [
          { commands: new Map([['cmd1', cmd1]]), tools: new Map(), flags: new Map() },
          { commands: new Map([['cmd2', cmd2]]), tools: new Map(), flags: new Map() },
        ],
        runtime: { flagValues: new Map(), pendingProviderRegistrations: [] },
      });
      
      const commands = runner.getCommands();
      expect(commands).toHaveLength(2);
      expect(commands.map(c => c.name)).toContain('cmd1');
      expect(commands.map(c => c.name)).toContain('cmd2');
    });
  });

  describe('getTools', () => {
    it('should return empty array when no extensions', () => {
      expect(runner.getTools()).toEqual([]);
    });

    it('should collect tools from all extensions', () => {
      const tool1 = { name: 'tool1', description: 'Tool 1' };
      const tool2 = { name: 'tool2', description: 'Tool 2' };
      
      runner.loadExtensions({
        extensions: [
          { commands: new Map(), tools: new Map([['tool1', tool1]]), flags: new Map() },
          { commands: new Map(), tools: new Map([['tool2', tool2]]), flags: new Map() },
        ],
        runtime: { flagValues: new Map(), pendingProviderRegistrations: [] },
      });
      
      const tools = runner.getTools();
      expect(tools).toHaveLength(2);
      expect(tools.map(t => t.name)).toContain('tool1');
      expect(tools.map(t => t.name)).toContain('tool2');
    });
  });

  describe('Flag management', () => {
    it('should get and set flag values', () => {
      expect(runner.getFlag('test')).toBeUndefined();
      
      runner.setFlag('test', 'value');
      expect(runner.getFlag('test')).toBe('value');
      
      runner.setFlag('bool', true);
      expect(runner.getFlag('bool')).toBe(true);
    });
  });

  describe('emitResourcesDiscover', () => {
    it('should return default empty arrays when no handlers', async () => {
      const result = await runner.emitResourcesDiscover('/test/cwd', 'test');
      
      expect(result).toEqual({
        skillPaths: [],
        promptPaths: [],
        themePaths: [],
      });
    });
  });

  describe('invalidate', () => {
    it('should clear handlers and extensions', () => {
      runner.on('test', vi.fn());
      runner.loadExtensions({
        extensions: [{ commands: new Map([['test', {}]]), tools: new Map(), flags: new Map() }],
        runtime: { flagValues: new Map(), pendingProviderRegistrations: [] },
      });
      
      runner.invalidate('test message');
      
      expect(runner.hasHandlers('test')).toBe(false);
      expect(runner.getCommands()).toEqual([]);
    });
  });

  describe('UI Binding Support', () => {
    it('should set UI context', () => {
      const context = { test: 'context' };
      runner.setUIContext(context);
      expect(runner.getUIContext()).toBe(context);
    });

    it('should bind command context', () => {
      const actions = { test: 'action' };
      runner.bindCommandContext(actions);
      // No getter, but shouldn't throw
    });

    it('should bind core', () => {
      const actions = { test: 'action' };
      runner.bindCore(actions);
      // Should not throw
    });

    it('should register error listener', () => {
      const handler = vi.fn() as any;
      const unsubscribe = runner.onError(handler);
      expect(typeof unsubscribe).toBe('function');
      unsubscribe();
    });
  });

  describe('getRegisteredCommands', () => {
    it('should return formatted commands', () => {
      const cmd = { name: 'test', description: 'Test command', getArgumentCompletions: vi.fn().mockReturnValue([]) };
      runner.loadExtensions({
        extensions: [{ commands: new Map([['test', cmd]]), tools: new Map(), flags: new Map() }],
        runtime: { flagValues: new Map(), pendingProviderRegistrations: [] },
      });
      
      const commands = runner.getRegisteredCommands();
      expect(commands).toHaveLength(1);
      expect(commands[0].invocationName).toBe('test');
    });
  });

  describe('Flag methods', () => {
    it('should get flag value', () => {
      runner.setFlag('test', 'value');
      expect(runner.getFlag('test')).toBe('value');
    });

    it('should set flag value', () => {
      runner.setFlagValue('test', 'new value');
      expect(runner.getFlag('test')).toBe('new value');
    });

    it('should get flag values map', () => {
      runner.setFlag('test', 'value');
      const flags = runner.getFlagValues();
      expect(flags.get('test')).toBe('value');
    });
  });
});

describe('emitSessionShutdownEvent', () => {
  it('should emit session shutdown event', async () => {
    const runner = new ExtensionRunner();
    const handler = vi.fn().mockResolvedValue(undefined);
    runner.on('session_shutdown', handler);
    
    await emitSessionShutdownEvent(runner, { type: 'session_shutdown', reason: 'test' });
    
    expect(handler).toHaveBeenCalledWith(expect.objectContaining({ type: 'session_shutdown', reason: 'test' }));
  });
});