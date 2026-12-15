// InteractiveController auth (login thật) — provider list, setApiKey, removeApiKey.
// Trước đây /login mở overlay rỗng ("chưa khả dụng") ở CẢ HAI UI.
import { describe, it, expect, beforeEach } from 'vitest';
import { InteractiveController } from './interactive-controller.js';
import type { AgentSessionRuntimeInterface } from '../../runtime/index.js';

function createMockRuntime(): AgentSessionRuntimeInterface {
  const listeners: Array<(event: unknown) => void> = [];
  const apiKeys = new Map<string, string>();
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
      prompt: async () => {},
      compact: async () => {},
      newSession: async () => ({ cancelled: false }),
      switchSession: async () => ({ cancelled: false }),
      cycleModel: async () => ({ model: undefined }),
      setModel: async () => {},
      setAutoCompactionEnabled: async () => {},
      getContextUsage: () => ({ tokens: 0, contextWindow: 100000, percent: 0 }),
      getTools: () => [],
      getActiveTools: () => [],
      setActiveTools: async () => {},
      getToolDefinition: () => undefined,
      getSteeringMessages: () => [],
      getFollowUpMessages: () => [],
      clearQueue: () => ({ steering: [], followUp: [] }),
      abort: () => {},
      model: { id: 'test-model', provider: 'google' },
    } as any,
    authStorage: {
      getProviders: () => [...apiKeys.keys()],
      getApiKey: (provider: string) => apiKeys.get(provider),
      setApiKey: async (provider: string, key: string) => {
        apiKeys.set(provider, key);
      },
      removeApiKey: async (provider: string) => {
        apiKeys.delete(provider);
      },
    } as any,
    settings: {
      getDefaultProvider: () => 'google',
      getDefaultModel: () => 'test-model',
      getDefaultThinkingLevel: () => 'off',
      getTheme: () => 'dark',
      getDisabledTools: () => [],
      setTheme: async () => {},
      setToolDisabled: async () => {},
      getMermaidRenderingMode: () => 'off',
    } as any,
    cwd: '/test/cwd',
    listSessions: async () => [],
    services: {
      modelRegistry: {
        getProviders: () => ['google', 'openai'],
        getProviderDisplayName: (p: string) => (p === 'google' ? 'Google' : 'OpenAI'),
        setApiKey: () => {},
        hasConfiguredAuth: () => true,
      },
    },
  } as any;
}

describe('InteractiveController — auth (login)', () => {
  let controller: InteractiveController;
  let overlayRequests: any[];

  beforeEach(() => {
    const runtime = createMockRuntime();
    controller = new InteractiveController({ runtime });
    overlayRequests = [];
    controller.onOverlayRequest((req) => overlayRequests.push(req));
  });

  it('getAuthProviders trả provider thật + hasKey', () => {
    const providers = controller.getAuthProviders();
    expect(providers.map((p) => p.id)).toEqual(['google', 'openai']);
    expect(providers[0]).toMatchObject({ id: 'google', name: 'Google', hasKey: false });
  });

  it('setApiKey lưu key → hasKey true', async () => {
    await controller.setApiKey('openai', 'sk-test-123');
    expect(controller.getAuthProviders().find((p) => p.id === 'openai')?.hasKey).toBe(true);
  });

  it('setApiKey rỗng → toast lỗi, không lưu', async () => {
    await controller.setApiKey('openai', '   ');
    expect(controller.getAuthProviders().find((p) => p.id === 'openai')?.hasKey).toBe(false);
  });

  it('removeApiKey xoá key → hasKey false', async () => {
    await controller.setApiKey('google', 'k');
    await controller.removeApiKey('google');
    expect(controller.getAuthProviders().find((p) => p.id === 'google')?.hasKey).toBe(false);
  });

  it('runCommand login → overlay props mang providers thật', async () => {
    await controller.runCommand('login');
    const last = overlayRequests[overlayRequests.length - 1];
    expect(last.kind).toBe('login');
    expect(last.props.providers).toHaveLength(2);
    expect(last.props.mode).toBe('login');
  });
});