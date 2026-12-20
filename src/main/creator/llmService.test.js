import { expect, test, vi } from 'vitest';
import {
  correctLyrics,
  getLLMSettings,
  getLLMSettingsRaw,
  saveLLMSettings,
  testLLMConnection,
} from './llmService.js';

const { client, model, send } = vi.hoisted(() => ({
  client: vi.fn(),
  model: vi.fn(),
  send: vi.fn(),
}));
vi.mock('openai', () => ({ default: client }));
vi.mock('@anthropic-ai/sdk', () => ({ default: client }));
vi.mock('@google/generative-ai', () => ({ GoogleGenerativeAI: client }));

function store(initial) {
  let value = initial;
  return {
    get: () => value,
    set: (_, next) => {
      value = next;
    },
  };
}

test('existing settings default to five minutes and masked-key saves preserve explicit timeouts', () => {
  const db = store({ apiKey: 'original-key' });
  expect(getLLMSettings(db).timeoutMinutes).toBe(5);
  saveLLMSettings(db, { ...getLLMSettings(db), timeoutMinutes: 10 });
  expect(getLLMSettingsRaw(db)).toMatchObject({ timeoutMinutes: 10, apiKey: 'original-key' });
  saveLLMSettings(db, { provider: 'lmstudio' });
  expect(getLLMSettings(db).timeoutMinutes).toBe(10);
  for (const timeoutMinutes of [0, -1, 1.5, 61, '10', Infinity]) {
    expect(getLLMSettings(store({ timeoutMinutes })).timeoutMinutes).toBe(5);
  }
});

test.each(['lmstudio', 'openai', 'anthropic', 'gemini'])(
  '%s uses the configured timeout for test and correction requests',
  async (provider) => {
    const text = '{"corrections":[]}';
    send.mockResolvedValue({
      choices: [{ message: { content: text } }],
      content: [{ text }],
      response: { text: () => text },
    });
    model.mockReturnValue({ generateContent: send });
    client.mockImplementation(function () {
      return {
        messages: { create: send },
        chat: { completions: { create: send } },
        getGenerativeModel: model,
      };
    });
    const settings = { provider, enabled: true, apiKey: 'test', timeoutMinutes: 10 };
    const checkTimeout = () => {
      const options = provider === 'gemini' ? model.mock.calls[0][1] : client.mock.calls[0][0];
      expect(options.timeout).toBe(600_000);
    };
    vi.clearAllMocks();
    expect((await testLLMConnection(settings)).success).toBe(true);
    checkTimeout();
    vi.clearAllMocks();
    expect((await correctLyrics({ lines: [] }, 'test', settings)).stats.failed).toBe(false);
    checkTimeout();
  }
);
