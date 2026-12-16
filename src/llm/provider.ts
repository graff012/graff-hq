import OpenAI from 'openai';
import type { Settings } from '../config/config.js';
import { TOOL_DEFINITIONS, type ToolName } from '../tools/catalog.js';
import { z } from 'zod';
import { workSummarySchema, type WorkSummaryResult } from '../work/types.js';

export interface ConversationMessage {
  role: 'user' | 'assistant';
  content: string;
}

export type ModelProposal =
  | { kind: 'task'; args: unknown }
  | { kind: 'tool'; name: ToolName; args: unknown }
  | { kind: 'clarify'; text?: string };
export interface ModelResult {
  proposal: ModelProposal;
  inputTokens?: number;
  outputTokens?: number;
}
export const jobExtractionItemSchema = z.strictObject({
  id: z.string().min(1).max(64),
  isHiringSwe: z.boolean(),
  role: z.string().trim().max(90),
  company: z.string().trim().max(60).nullable(),
  experience: z.string().trim().max(35).nullable(),
  salary: z.string().trim().max(40).nullable(),
  location: z.string().trim().max(45).nullable(),
});
export type JobExtractionItem = z.infer<typeof jobExtractionItemSchema>;

export const jobExtractionBatchSchema = z.strictObject({
  items: z.array(jobExtractionItemSchema).max(30),
});
export type JobExtractionBatch = z.infer<typeof jobExtractionBatchSchema>;

export interface JobExtractionBatchResult {
  items: JobExtractionItem[];
  inputTokens?: number;
  outputTokens?: number;
}

export interface LlmProvider {
  interpret(
    text: string,
    system: string,
    history?: ConversationMessage[],
  ): Promise<ModelResult>;
  summarizeWork?(
    data: string,
    system: string,
    maxTokens: number,
    timeoutMs?: number,
  ): Promise<WorkSummaryResult>;
  extractJobs?(
    data: string,
    system: string,
    maxTokens: number,
    timeoutMs?: number,
  ): Promise<JobExtractionBatchResult>;
}
export const LLM_PROVIDER = Symbol('LlmProvider');

export function extractCalls(
  calls: { name: string; arguments: string }[],
  replyText?: string,
): ModelProposal {
  if (!calls.length) {
    const trimmed = replyText?.trim();
    return trimmed ? { kind: 'clarify', text: trimmed } : { kind: 'clarify' };
  }
  const call = calls[0];
  if (
    calls.length !== 1 ||
    !call ||
    !TOOL_DEFINITIONS.some((tool) => tool.name === call.name)
  )
    throw new Error('INVALID_TOOL_CALL');
  const args: unknown = JSON.parse(call.arguments);
  return call.name === 'createTask'
    ? { kind: 'task', args }
    : { kind: 'tool', name: call.name as ToolName, args };
}

export class OpenAiProvider implements LlmProvider {
  private readonly client: OpenAI;
  constructor(private readonly settings: Settings) {
    this.client = new OpenAI({
      apiKey: settings.OPENAI_API_KEY,
      timeout: settings.LLM_TIMEOUT_MS,
      maxRetries: 0,
    });
  }
  async interpret(
    text: string,
    system: string,
    history: ConversationMessage[] = [],
  ): Promise<ModelResult> {
    const result = await this.client.responses.create({
      model: this.settings.OPENAI_MODEL,
      instructions: system,
      input: [
        ...history.map((m) => ({ role: m.role, content: m.content })),
        { role: 'user', content: text },
      ],
      store: false,
      max_output_tokens: this.settings.LLM_MAX_OUTPUT_TOKENS,
      parallel_tool_calls: false,
      tools: TOOL_DEFINITIONS.map((tool) => ({
        type: 'function',
        ...tool,
        strict: true,
      })),
    });
    if (result.status !== 'completed')
      throw new Error('INCOMPLETE_MODEL_RESULT');
    return {
      proposal: extractCalls(
        result.output
          .filter((item) => item.type === 'function_call')
          .map((item) => ({ name: item.name, arguments: item.arguments })),
        result.output_text || '',
      ),
      inputTokens: result.usage?.input_tokens,
      outputTokens: result.usage?.output_tokens,
    };
  }

  async summarizeWork(
    data: string,
    system: string,
    maxTokens: number,
    timeoutMs?: number,
  ): Promise<WorkSummaryResult> {
    const result = await this.client.responses.create(
      {
        model: this.settings.OPENAI_MODEL,
        instructions: system,
        input: [{ role: 'user', content: data }],
        store: false,
        max_output_tokens: maxTokens,
        text: {
          format: {
            type: 'json_schema',
            name: 'work_briefing',
            strict: true,
            schema: z.toJSONSchema(workSummarySchema),
          },
        },
      },
      { timeout: timeoutMs ?? this.settings.LLM_TIMEOUT_MS },
    );
    if (result.status !== 'completed')
      throw new Error('INCOMPLETE_WORK_SUMMARY');
    return {
      summary: JSON.parse(result.output_text) as unknown,
      inputTokens: result.usage?.input_tokens,
      outputTokens: result.usage?.output_tokens,
    };
  }

  async extractJobs(
    data: string,
    system: string,
    maxTokens: number,
    timeoutMs?: number,
  ): Promise<JobExtractionBatchResult> {
    const result = await this.client.responses.create(
      {
        model: this.settings.OPENAI_MODEL,
        instructions: system,
        input: [{ role: 'user', content: data }],
        store: false,
        max_output_tokens: maxTokens,
        text: {
          format: {
            type: 'json_schema',
            name: 'job_extraction_batch',
            strict: true,
            schema: z.toJSONSchema(jobExtractionBatchSchema),
          },
        },
      },
      { timeout: timeoutMs ?? this.settings.LLM_TIMEOUT_MS },
    );
    if (result.status !== 'completed')
      throw new Error('INCOMPLETE_JOB_EXTRACTION');
    const parsed = jobExtractionBatchSchema.parse(
      JSON.parse(result.output_text) as unknown,
    );
    return {
      items: parsed.items,
      inputTokens: result.usage?.input_tokens,
      outputTokens: result.usage?.output_tokens,
    };
  }
}

export class DeepSeekProvider implements LlmProvider {
  private readonly client: OpenAI;
  constructor(private readonly settings: Settings) {
    // Compatibility is localized here; Responses and Chat Completions are not interchangeable.
    this.client = new OpenAI({
      apiKey: settings.DEEPSEEK_API_KEY,
      baseURL: 'https://api.deepseek.com',
      timeout: settings.LLM_TIMEOUT_MS,
      maxRetries: 0,
    });
  }
  async interpret(
    text: string,
    system: string,
    history: ConversationMessage[] = [],
  ): Promise<ModelResult> {
    const result = await this.client.chat.completions.create({
      model: this.settings.DEEPSEEK_MODEL,
      messages: [
        { role: 'system', content: system },
        ...history.map((m) => ({ role: m.role, content: m.content })),
        { role: 'user', content: text },
      ],
      max_tokens: this.settings.LLM_MAX_OUTPUT_TOKENS,
      tools: TOOL_DEFINITIONS.map((tool) => ({
        type: 'function',
        function: tool,
      })),
      // Non-thinking requests avoid provider-specific reasoning state across turns.
      ...{ thinking: { type: 'disabled' } },
    });
    const choice = result.choices[0];
    if (!choice || !['stop', 'tool_calls'].includes(choice.finish_reason))
      throw new Error('INCOMPLETE_MODEL_RESULT');
    const calls = choice.message.tool_calls ?? [];
    if (calls.some((call) => call.type !== 'function'))
      throw new Error('INVALID_TOOL_CALL');
    return {
      proposal: extractCalls(
        calls.flatMap((call) =>
          call.type === 'function' ? [call.function] : [],
        ),
        choice.message.content ?? undefined,
      ),
      inputTokens: result.usage?.prompt_tokens,
      outputTokens: result.usage?.completion_tokens,
    };
  }

  async summarizeWork(
    data: string,
    system: string,
    maxTokens: number,
    timeoutMs?: number,
  ): Promise<WorkSummaryResult> {
    const result = await this.client.chat.completions.create(
      {
        model: this.settings.DEEPSEEK_MODEL,
        messages: [
          {
            role: 'system',
            content: `${system}\nReturn JSON matching this schema: ${JSON.stringify(z.toJSONSchema(workSummarySchema))}`,
          },
          { role: 'user', content: data },
        ],
        max_tokens: maxTokens,
        response_format: { type: 'json_object' },
        ...{ thinking: { type: 'disabled' } },
      },
      { timeout: timeoutMs ?? this.settings.LLM_TIMEOUT_MS },
    );
    const choice = result.choices[0];
    if (!choice || choice.finish_reason !== 'stop' || !choice.message.content)
      throw new Error('INCOMPLETE_WORK_SUMMARY');
    return {
      summary: JSON.parse(choice.message.content) as unknown,
      inputTokens: result.usage?.prompt_tokens,
      outputTokens: result.usage?.completion_tokens,
    };
  }

  async extractJobs(
    data: string,
    system: string,
    maxTokens: number,
    timeoutMs?: number,
  ): Promise<JobExtractionBatchResult> {
    const result = await this.client.chat.completions.create(
      {
        model: this.settings.DEEPSEEK_MODEL,
        messages: [
          {
            role: 'system',
            content: `${system}\nReturn JSON matching this schema: ${JSON.stringify(z.toJSONSchema(jobExtractionBatchSchema))}`,
          },
          { role: 'user', content: data },
        ],
        max_tokens: maxTokens,
        response_format: { type: 'json_object' },
        ...{ thinking: { type: 'disabled' } },
      },
      { timeout: timeoutMs ?? this.settings.LLM_TIMEOUT_MS },
    );
    const choice = result.choices[0];
    if (!choice || choice.finish_reason !== 'stop' || !choice.message.content)
      throw new Error('INCOMPLETE_JOB_EXTRACTION');
    const parsed = jobExtractionBatchSchema.parse(
      JSON.parse(choice.message.content) as unknown,
    );
    return {
      items: parsed.items,
      inputTokens: result.usage?.prompt_tokens,
      outputTokens: result.usage?.completion_tokens,
    };
  }
}

export class DisabledProvider implements LlmProvider {
  interpret(): Promise<ModelResult> {
    return Promise.resolve({ proposal: { kind: 'clarify' } });
  }
}
