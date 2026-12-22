// Audit re-render: stream assistant message TỪNG TỪ (như LLM thật), tool call,
// nhiều lượt. Sau đó phân tích byte output: mớ nội dung nào bị ghi >1 lần.
import React from 'react';

const log = (...a) => process.stderr.write(a.map(String).join(' ') + '\n');

const { render } = await import('ink');
const { App } = await import('../dist/tui/ink/App.js');
const { InteractiveController } = await import('../dist/modes/interactive/interactive-controller.js');

const listeners = [];
const emit = (e) => listeners.forEach((l) => l(e));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Stream một assistant message từng từ — mô phỏng delta thật.
async function streamAssistant(text, { stopReason = 'stop', toolCall } = {}) {
  emit({ type: 'message_start', message: { role: 'assistant', content: [], timestamp: Date.now() }, timestamp: Date.now(), round: 1 });
  const words = text.split(' ');
  let acc = '';
  for (let i = 0; i < words.length; i++) {
    acc += (i > 0 ? ' ' : '') + words[i];
    const content = [{ type: 'text', text: acc }];
    if (toolCall && i === Math.floor(words.length / 2)) {
      content.push({ type: 'toolCall', id: toolCall.id, name: toolCall.name, arguments: toolCall.args });
    }
    emit({ type: 'message_update', message: { role: 'assistant', content, timestamp: Date.now() }, timestamp: Date.now(), round: 1 });
    await sleep(20); // ~50 delta/s như LLM thật
  }
  const finalContent = [{ type: 'text', text }];
  if (toolCall) finalContent.push({ type: 'toolCall', id: toolCall.id, name: toolCall.name, arguments: toolCall.args });
  emit({ type: 'message_end', message: { role: 'assistant', content: finalContent, stopReason, timestamp: Date.now() }, timestamp: Date.now(), round: 1 });
}

const runtime = {
  cwd: process.cwd(),
  session: {
    subscribe: (l) => { listeners.push(l); return () => {}; },
    isStreaming: false,
    messages: [],
    model: { id: 'm', provider: 'p', reasoning: false, contextWindow: 8000 },
    thinkingLevel: 'off',
    setModel: async () => {},
    getSteeringMessages: () => [],
    getFollowUpMessages: () => [],
    clearQueue: () => ({ steering: [], followUp: [] }),
    prompt: async () => {},
  },
  settings: { getTheme: () => 'dark' },
  services: { modelRegistry: { getAll: () => [{ id: 'gpt-4o', provider: 'openai', name: 'GPT-4o' }], hasConfiguredAuth: () => true } },
  sessionManager: { getEntries: () => [], getSessionId: () => 's1', getCwd: () => process.cwd() },
  getTree: () => [],
  getLeafId: () => null,
  getUserMessagesForForking: () => [],
  listSessions: async () => [],
  getPathSuggestions: async () => [],
  getCwd: () => process.cwd(),
  getContextUsage: () => ({ tokens: 10, contextWindow: 100, percent: 10 }),
  getSessionStats: () => ({ tokens: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 }, cost: 0.5 }),
  copyToClipboard: async () => {},
  abort: () => {},
  cycleModel: async () => undefined,
  setThinkingLevel: async () => undefined,
  model: { id: 'm', provider: 'p' },
};

runtime.prompt = async () => {
  emit({ type: 'agent_start', timestamp: Date.now(), round: 1 });
  await streamAssistant('Mao-dau-mot-chuong-trinh-bat-dau-scan', { stopReason: 'toolUse', toolCall: { id: 't1', name: 'read', args: { path: 'a.ts' } } });
  emit({ type: 'tool_execution_start', toolCallId: 't1', toolName: 'read', args: { path: 'a.ts' }, timestamp: Date.now() });
  await sleep(150);
  emit({ type: 'tool_execution_end', toolCallId: 't1', toolName: 'read', result: { content: [{ type: 'text', text: 'noi-dung-A' }] }, isError: false, timestamp: Date.now() });
  await sleep(100);
  await streamAssistant('Mao-dau-hai-tiep-tuc-doc-file');
  await sleep(100);
  await streamAssistant('Ket-qua-cuoi-cung-cua-task');
  emit({ type: 'agent_end', timestamp: Date.now(), round: 1 });
};

const controller = new InteractiveController({ runtime });
const instance = render(
  React.createElement(App, { runtime, controller }),
  { exitOnCtrlC: false, stdout: process.stdout, incrementalRendering: true },
);

setTimeout(async () => {
  await controller.sendMessage('scan-toan-bo-code');
}, 800);

setTimeout(() => {
  log('MARK:exit');
  try { instance.unmount(); } catch { /* ignore */ }
  process.exit(0);
}, 9000);
