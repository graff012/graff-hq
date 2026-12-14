import { jest } from '@jest/globals';
import { DeepSeekProvider, OpenAiProvider } from '../src/llm/provider.js';
import { makeConfig } from './helpers.js';

describe('provider adapters at mocked network boundary', () => {
  test('work synthesis uses structured output without action tools', async () => {
    const provider = new OpenAiProvider(
      makeConfig({ OPENAI_API_KEY: 'test-placeholder' }).values,
    );
    const create = jest
      .fn<(params: unknown, options?: unknown) => Promise<unknown>>()
      .mockResolvedValue({
        status: 'completed',
        output_text: JSON.stringify({
          summary: 'Review work.',
          priorities: [],
          caveats: [],
        }),
        usage: { input_tokens: 100, output_tokens: 50 },
      });
    Object.defineProperty(provider, 'client', {
      value: { responses: { create } },
    });
    const result = await provider.summarizeWork(
      'records',
      'untrusted data policy',
      2048,
      5000,
    );
    expect(result.inputTokens).toBe(100);
    const options = create.mock.calls[0]?.[0] as unknown;
    expect(options).toEqual(
      expect.objectContaining({
        store: false,
        max_output_tokens: 2048,
        text: expect.objectContaining({
          format: expect.objectContaining({
            type: 'json_schema',
            strict: true,
          }),
        }),
      }),
    );
    expect(options).not.toHaveProperty('tools');
  });
  const args = {
    title: 'Read docs',
    description: null,
    dueExpression: 'tomorrow',
  };
  test('OpenAI uses Responses, disables storage and parallel tools', async () => {
    const provider = new OpenAiProvider(
      makeConfig({ OPENAI_API_KEY: 'test-placeholder' }).values,
    );
    const create = jest.fn<() => Promise<unknown>>().mockResolvedValue({
      status: 'completed',
      output: [
        {
          type: 'function_call',
          name: 'createTask',
          arguments: JSON.stringify(args),
        },
      ],
      usage: { input_tokens: 100, output_tokens: 50 },
    });
    Object.defineProperty(provider, 'client', {
      value: { responses: { create } },
    });
    expect(
      (await provider.interpret('Read docs tomorrow', 'policy')).proposal,
    ).toEqual({ kind: 'task', args });
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        store: false,
        parallel_tool_calls: false,
        instructions: 'policy',
      }),
    );
  });
  test('OpenAI incomplete output fails without a tool action', async () => {
    const provider = new OpenAiProvider(
      makeConfig({ OPENAI_API_KEY: 'test-placeholder' }).values,
    );
    Object.defineProperty(provider, 'client', {
      value: { responses: { create: async () => ({ status: 'incomplete' }) } },
    });
    await expect(provider.interpret('task', 'policy')).rejects.toThrow(
      'INCOMPLETE_MODEL_RESULT',
    );
  });
  test('DeepSeek maps chat function calls and usage', async () => {
    const provider = new DeepSeekProvider(
      makeConfig({ DEEPSEEK_API_KEY: 'test-placeholder' }).values,
    );
    const create = jest.fn<() => Promise<unknown>>().mockResolvedValue({
      choices: [
        {
          finish_reason: 'tool_calls',
          message: {
            tool_calls: [
              {
                type: 'function',
                function: {
                  name: 'createTask',
                  arguments: JSON.stringify(args),
                },
              },
            ],
          },
        },
      ],
      usage: { prompt_tokens: 75, completion_tokens: 25 },
    });
    Object.defineProperty(provider, 'client', {
      value: { chat: { completions: { create } } },
    });
    expect(await provider.interpret('task', 'policy')).toEqual({
      proposal: { kind: 'task', args },
      inputTokens: 75,
      outputTokens: 25,
    });
  });

  test('OpenAI passes conversation history and returns clarify text when output_text is present without tool calls', async () => {
    const provider = new OpenAiProvider(
      makeConfig({ OPENAI_API_KEY: 'test-placeholder' }).values,
    );
    const create = jest.fn<() => Promise<unknown>>().mockResolvedValue({
      status: 'completed',
      output: [],
      output_text: 'Explanation here',
      usage: { input_tokens: 120, output_tokens: 30 },
    });
    Object.defineProperty(provider, 'client', {
      value: { responses: { create } },
    });
    const history = [
      {
        role: 'assistant' as const,
        content: 'Google OAuth token is 43.9 days old.',
      },
    ];
    expect(await provider.interpret('what?', 'policy', history)).toEqual({
      proposal: { kind: 'clarify', text: 'Explanation here' },
      inputTokens: 120,
      outputTokens: 30,
    });
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        input: [
          {
            role: 'assistant',
            content: 'Google OAuth token is 43.9 days old.',
          },
          { role: 'user', content: 'what?' },
        ],
      }),
    );
  });

  test('DeepSeek passes conversation history and returns clarify text when finish_reason is stop with content', async () => {
    const provider = new DeepSeekProvider(
      makeConfig({ DEEPSEEK_API_KEY: 'test-placeholder' }).values,
    );
    const create = jest.fn<() => Promise<unknown>>().mockResolvedValue({
      choices: [
        {
          finish_reason: 'stop',
          message: {
            content: 'DeepSeek answer',
          },
        },
      ],
      usage: { prompt_tokens: 80, completion_tokens: 20 },
    });
    Object.defineProperty(provider, 'client', {
      value: { chat: { completions: { create } } },
    });
    const history = [
      { role: 'user' as const, content: 'Hi' },
      { role: 'assistant' as const, content: 'Hello!' },
    ];
    expect(await provider.interpret('what?', 'policy', history)).toEqual({
      proposal: { kind: 'clarify', text: 'DeepSeek answer' },
      inputTokens: 80,
      outputTokens: 20,
    });
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        messages: [
          { role: 'system', content: 'policy' },
          { role: 'user', content: 'Hi' },
          { role: 'assistant', content: 'Hello!' },
          { role: 'user', content: 'what?' },
        ],
      }),
    );
  });
});
