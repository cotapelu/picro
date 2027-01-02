// InteractiveController.test.ts - Simple test for InteractiveController
// Hỗ trợ tiếng Việt có dấu (UTF-8)
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { InteractiveController } from './interactive-controller.js';
import type { AgentSessionRuntimeInterface } from '../../runtime/index.js';

// Simple mock - spread object so tests can override methods
const createMockRuntime = (): AgentSessionRuntimeInterface => {
  const listeners: Array<(event: unknown) => void> = [];
  return {
    session: {
      subscribe(listener: (event: unknown) => void) {
        listeners.push(listener);
        return () => listeners.splice(listeners.indexOf(listener), 1);
      },
      messages: [],
      isStreaming: false,
      thinkingLevel: 'off',
      setThinkingLevel: async () => {},
      prompt: async (text: string) => {
        // Emit message_start for user message (like real agent does)
        listeners.forEach(l => l({
          type: 'message_start',
          message: { role: 'user', content: text, timestamp: Date.now() },
          timestamp: Date.now(),
          round: 1,
        }));
      },
      compact: async () => {},
      newSession: async () => ({ cancelled: false }),
      switchSession: async () => ({ cancelled: false }),
      cycleModel: async () => ({ model: undefined }),
      setModel: async () => {},
      setAutoCompactionEnabled: async () => {},
      getContextUsage: () => ({ tokens: 0, contextWindow: 100000, percent: 0 }),
      getTools: () => [],
      getActiveTools: () => [],
      setActiveTools: () => {},
      getToolDefinition: () => undefined,
      getSteeringMessages: () => [],
      getFollowUpMessages: () => [],
      clearQueue: () => ({ steering: [], followUp: [] }),
      abort: () => {},
      model: { id: 'gemini-pro', provider: 'google' },
    },
    authStorage: {
      getProviders: () => ['google'],
      setApiKey: async () => {},
      removeApiKey: async () => {},
    },
    settings: {
      getDefaultProvider: () => 'google',
      getDefaultModel: () => 'gemini-pro',
      getDefaultThinkingLevel: () => 'off',
      getTheme: () => 'dark',
      getDisabledTools: () => [],
      setTheme: async () => {},
      setToolDisabled: async () => {},
    },
    cwd: '/test/cwd',
    sessionManager: {
      getEntries: () => [],
      getSessionId: () => 'test-session-123',
      getSessionFile: () => '/test/cwd/sessions/test-session-123.jsonl',
      getCwd: () => '/test/cwd',
      setSessionName: async () => {},
      deleteSession: () => true,
    },
    setThinkingLevel: async () => {},
    newSession: async () => ({ cancelled: false }),
  } as unknown as AgentSessionRuntimeInterface;
};

describe('InteractiveController', () => {
  let controller: InteractiveController;
  let runtime: AgentSessionRuntimeInterface;

  beforeEach(() => {
    runtime = createMockRuntime();
    controller = new InteractiveController({ runtime });
  });

  afterEach(() => {
    controller.dispose();
  });

  describe('Initialization', () => {
    it('initializes with empty messages', () => {
      expect(controller.getMessages()).toEqual([]);
    });

    // Footer phải hiện model CỦA PHIÊN ngay từ đầu (pi-mono: footer đọc
    // session.model khi render). Bản cũ để "unknown" cho tới hết lượt đầu tiên.
    it('initializes with the session model in the status', () => {
      const state = controller.getStatus();
      expect(state.model).toBe('google/gemini-pro');
      expect(state.tokens).toBe('0/100000');
      expect(state.cwd).toBe('/test/cwd');
      expect(state.isProcessing).toBe(false);
    });

    it('initializes with empty modal', () => {
      expect(controller.getModal().type).toBe('none');
    });

    it('initializes with empty toasts', () => {
      expect(controller.getToasts()).toEqual([]);
    });
  });

  describe('sendMessage', () => {
    it('adds user message to messages', async () => {
      console.log('Before sendMessage, messages:', controller.getMessages());
      await controller.sendMessage('Hello world');
      console.log('After sendMessage, messages:', controller.getMessages());
      
      const messages = controller.getMessages();
      expect(messages.length).toBe(1);
      expect(messages[0].role).toBe('user');
      expect(messages[0].content).toBe('Hello world');
    });

    it('rejects empty message', async () => {
      await controller.sendMessage('');
      await controller.sendMessage('   ');
      
      const messages = controller.getMessages();
      expect(messages.length).toBe(0);
    });

    it('supports Vietnamese diacritics', async () => {
      const vietnameseText = 'Chào bạn, bạn có thể giúp tôi không?';
      
      await controller.sendMessage(vietnameseText);
      
      expect(controller.getMessages()[0].content).toBe(vietnameseText);
    });
  });

  describe('runCommand', () => {
    it('handles /quit command', async () => {
      const controller = new InteractiveController({ runtime });
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {});
      
      await controller.runCommand('quit');
      
      expect(exitSpy).toHaveBeenCalledWith(0);
      exitSpy.mockRestore();
      controller.dispose();
    });

    it('handles /exit command', async () => {
      const controller = new InteractiveController({ runtime });
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {});
      
      await controller.runCommand('exit');
      
      expect(exitSpy).toHaveBeenCalledWith(0);
      exitSpy.mockRestore();
      controller.dispose();
    });

    it('handles /thinking command with valid level', async () => {
      const controller = new InteractiveController({ runtime });
      const spy = vi.spyOn(runtime, 'setThinkingLevel').mockResolvedValue(undefined);
      
      await controller.runCommand('thinking', 'high');
      
      expect(spy).toHaveBeenCalledWith('high');
      spy.mockRestore();
      controller.dispose();
    });

    it('handles /thinking command with invalid level shows modal', async () => {
      const controller = new InteractiveController({ runtime });
      const spy = vi.spyOn(runtime, 'setThinkingLevel').mockResolvedValue(undefined);
      
      await controller.runCommand('thinking', 'invalid');
      
      expect(spy).not.toHaveBeenCalled();
      expect(controller.getModal().type).toBe('thinking');
      spy.mockRestore();
      controller.dispose();
    });

    it('handles /login command', async () => {
      const controller = new InteractiveController({ runtime });
      
      await controller.runCommand('login');
      
      const modal = controller.getModal();
      expect(modal.type).toBe('login');
      
      controller.dispose();
    });

    it('handles /help command', async () => {
      const controller = new InteractiveController({ runtime });
      
      await controller.runCommand('help');
      
      const modal = controller.getModal();
      expect(modal.type).toBe('help');
      
      controller.dispose();
    });

    it('handles /compact command', async () => {
      const controller = new InteractiveController({ runtime });
      vi.spyOn(runtime.session, 'compact').mockResolvedValue(undefined);
      
      await controller.runCommand('compact');
      
      const toasts = controller.getToasts();
      expect(toasts.some(t => t.message.includes('Compaction completed'))).toBe(true);
      
      controller.dispose();
    });

    it('handles /settings command', async () => {
      const controller = new InteractiveController({ runtime });
      
      await controller.runCommand('settings');
      
      const modal = controller.getModal();
      expect(modal.type).toBe('settings');
      
      controller.dispose();
    });

    it('handles /model command', async () => {
      const controller = new InteractiveController({ runtime });
      const session = runtime.session as any;
      session.model = { id: 'gemini-pro' };
      
      await controller.runCommand('model');
      
      const modal = controller.getModal();
      expect(modal.type).toBe('model-selector');
      expect(modal.props.current).toBe('gemini-pro');
      
      controller.dispose();
    });

    it('handles unknown command', async () => {
      const controller = new InteractiveController({ runtime });
      
      await controller.runCommand('unknown_command');
      
      const toasts = controller.getToasts();
      expect(toasts.some(t => t.message.includes('not yet implemented'))).toBe(true);
      
      controller.dispose();
    });
  });

  describe('getStatus', () => {
    it('returns copy of status', () => {
      const controller = new InteractiveController({ runtime });
      const status = controller.getStatus();
      status.isProcessing = true;
      
      expect(controller.getStatus().isProcessing).toBe(false);
      
      controller.dispose();
    });
  });

  describe('addToast', () => {
    it('adds toast message', () => {
      const controller = new InteractiveController({ runtime });
      
      controller.addToast('Test message', 'info');
      
      const toasts = controller.getToasts();
      expect(toasts.length).toBe(1);
      expect(toasts[0].message).toBe('Test message');
      
      controller.dispose();
    });

    it('supports Vietnamese toast message', () => {
      const controller = new InteractiveController({ runtime });
      
      controller.addToast('Thao tác thành công', 'success');
      
      const toasts = controller.getToasts();
      expect(toasts[0].message).toBe('Thao tác thành công');
      
      controller.dispose();
    });
  });

  describe('dispose', () => {
    it('does not throw when disposed', () => {
      const controller = new InteractiveController({ runtime });
      expect(() => controller.dispose()).not.toThrow();
    });
  });

  describe('delete command', () => {
    it('deletes session when user confirms', async () => {
      const controller = new InteractiveController({ runtime });
      const sm = runtime.sessionManager as any;
      let deleted = false;
      sm.deleteSession = () => { deleted = true; return true; };
      (controller as any).platform.confirm = vi.fn().mockResolvedValue(true);

      const toasts: any[] = [];
      (controller as any).onToastCallback = (t: any) => toasts.push(t);

      await controller.runCommand('delete');

      expect(deleted).toBe(true);
      expect(toasts.some((t) => t.message.includes('Đã xóa phiên'))).toBe(true);
      // G-03 (GDPR): cảnh báo các bản export/share trước đó vẫn chứa dữ liệu.
      expect(toasts.some((t) => t.type === 'warning' && t.message.includes('export'))).toBe(true);
      controller.dispose();
    });

    it('cancels delete when user declines', async () => {
      const controller = new InteractiveController({ runtime });
      const sm = runtime.sessionManager as any;
      let deleted = false;
      sm.deleteSession = () => { deleted = true; return true; };
      (controller as any).platform.confirm = vi.fn().mockResolvedValue(false);

      const toasts: any[] = [];
      (controller as any).onToastCallback = (t: any) => toasts.push(t);

      await controller.runCommand('delete');

      expect(deleted).toBe(false);
      expect(toasts.some((t) => t.message.includes('Đã hủy xóa phiên'))).toBe(true);
      // G-03: hủy thì không có cảnh báo erasure-scope.
      expect(toasts.some((t) => t.type === 'warning')).toBe(false);
      controller.dispose();
    });

    it('shows info when session has no file', async () => {
      const controller = new InteractiveController({ runtime });
      const sm = runtime.sessionManager as any;
      sm.getSessionFile = () => undefined;
      (controller as any).platform.confirm = vi.fn().mockResolvedValue(true);

      const toasts: any[] = [];
      (controller as any).onToastCallback = (t: any) => toasts.push(t);

      await controller.runCommand('delete');

      expect(toasts.some((t) => t.message.includes('in-memory'))).toBe(true);
      controller.dispose();
    });

    it('từ chối xóa khi phiên đang stream (G-01)', async () => {
      const controller = new InteractiveController({ runtime });
      const sm = runtime.sessionManager as any;
      let deleted = false;
      sm.deleteSession = () => { deleted = true; return true; };
      (controller as any).platform.confirm = vi.fn().mockResolvedValue(true);
      // G-01: phiên đang stream ⇒ không được xóa, file không bị xóa.
      (runtime.session as any).isStreaming = true;

      const toasts: any[] = [];
      (controller as any).onToastCallback = (t: any) => toasts.push(t);

      await controller.runCommand('delete');

      expect(deleted).toBe(false);
      expect(
        toasts.some((t) => t.message.includes('Không thể xóa phiên')),
      ).toBe(true);
      controller.dispose();
    });
  });
});
