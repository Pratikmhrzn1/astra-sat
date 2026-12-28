import OpenAI from 'openai';
import { settings } from '../../core/config/env';
import { recordAiUsage } from '../billing';
import type { ModelResult, ModelRole } from './ai.types';

/**
 * The only module that talks to OpenRouter.
 *
 * Routing every model call through here is what makes cost tracking, retries
 * and the "is this feature even configured?" question answerable in one place.
 * Feature code asks for a *purpose* ('feedback', 'narrative', 'chat') and
 * this module resolves it to whatever model that deployment configured.
 */

/** Raised when a model answers with something that is not JSON, twice. */
export class ModelParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ModelParseError';
  }
}

/** Raised when the key or the model for a purpose is not configured. */
export class ModelNotConfiguredError extends Error {
  constructor(purpose: ModelRole) {
    super(`AI purpose "${purpose}" is not configured (needs OPENROUTER_API_KEY and AI_MODEL_${purpose.toUpperCase()})`);
    this.name = 'ModelNotConfiguredError';
  }
}

// Constructed on first use, not at import: a deployment with AI switched off
// should never need the key to exist.
let client: OpenAI | null = null;
function getClient(): OpenAI {
  if (!client) {
    if (!settings.ai.apiKey) throw new Error('OPENROUTER_API_KEY is not set');
    client = new OpenAI({ baseURL: settings.ai.baseUrl, apiKey: settings.ai.apiKey });
  }
  return client;
}

/** Whether a purpose can run: check before offering the feature to a client. */
export function isModelReady(purpose: ModelRole): boolean {
  return settings.ai.enabled && Boolean(settings.ai.models[purpose]);
}

function resolveModel(purpose: ModelRole): string {
  const model = settings.ai.models[purpose];
  if (!settings.ai.enabled || !model) throw new ModelNotConfiguredError(purpose);
  return model;
}

function stripFences(text: string): string {
  return text
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```\s*$/, '')
    .trim();
}

function tryParseJSON(text: string): unknown | null {
  try {
    return JSON.parse(stripFences(text));
  } catch {
    return null;
  }
}

/** Who a call is for and what for. Every call is written down against the student (see modules/billing). */
export interface CallContext {
  userId: string;
  feature: 'feedback' | 'narrative' | 'chat';
}

// `usage: { include: true }` is an OpenRouter extension the SDK's types do not
// model; it is what makes the per-request cost available on the response.
type CompletionBody = OpenAI.ChatCompletionCreateParamsNonStreaming & {
  usage?: { include: boolean };
};

type Usage = (OpenAI.CompletionUsage & { cost?: number | null }) | undefined;

/**
 * One call to the model, written down whether it works or not. A call that fails is kept (so cost problems can be
 * seen) but never charged. `readable` lets the caller say the answer was useless, which is not charged either.
 */
async function tracked(
  ctx: CallContext,
  model: string,
  messages: OpenAI.ChatCompletionMessageParam[],
  readable: (text: string) => boolean = () => true,
  maxTokens?: number,
) {
  const base = { userId: ctx.userId, feature: ctx.feature, provider: 'openrouter', model };
  let response: OpenAI.ChatCompletion;
  try {
    response = await getClient().chat.completions.create({
      model,
      messages,
      usage: { include: true },
      max_tokens: maxTokens,
    } as CompletionBody);
  } catch (err) {
    await recordAiUsage({ ...base, status: 'failed', error: (err instanceof Error ? err.message : String(err)).slice(0, 300) });
    throw err;
  }
  const usage = response.usage as Usage;
  const text = response.choices[0]?.message?.content ?? '';
  const useful = readable(text);
  await recordAiUsage({
    ...base,
    model: response.model ?? model,
    status: useful ? 'ok' : 'failed',
    error: useful ? null : 'The answer could not be read',
    inputTokens: usage?.prompt_tokens ?? 0,
    outputTokens: usage?.completion_tokens ?? 0,
    providerCostUsd: usage?.cost == null ? null : String(usage.cost),
  });
  return {
    text,
    modelUsed: response.model ?? model,
    promptTokens: usage?.prompt_tokens ?? 0,
    completionTokens: usage?.completion_tokens ?? 0,
    costUsd: usage?.cost ?? 0,
  };
}

/**
 * Asks for a JSON object and returns it parsed, with cost and latency attached.
 *
 * Models occasionally wrap JSON in prose or fences. One retry that shows the
 * model its own bad output recovers nearly all of those; a second failure
 * throws rather than persisting something the caller cannot read. The
 * `parseFailed` flag records that the retry was needed, which is how prompt
 * quality gets measured after the fact.
 */
export async function requestStructuredOutput(
  systemPrompt: string,
  userPrompt: string,
  purpose: ModelRole,
  ctx: CallContext,
): Promise<ModelResult> {
  const model = resolveModel(purpose);
  const messages: OpenAI.ChatCompletionMessageParam[] = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userPrompt },
  ];
  const parses = (text: string) => tryParseJSON(text) !== null;

  const startedAt = Date.now();
  const first = await tracked(ctx, model, messages, parses);
  const latencyMs = Date.now() - startedAt;

  const parsed = tryParseJSON(first.text);
  if (parsed !== null) return { parsed, parseFailed: false, latencyMs, ...pick(first) };

  const second = await tracked(
    ctx,
    model,
    [
      ...messages,
      { role: 'assistant', content: first.text },
      { role: 'user', content: 'Your last response was not valid JSON. Return ONLY the JSON object, nothing else.' },
    ],
    parses,
  );
  const retryParsed = tryParseJSON(second.text);
  if (retryParsed === null) throw new ModelParseError('AI response could not be parsed as JSON after retry');
  return {
    parsed: retryParsed,
    parseFailed: true,
    latencyMs: Date.now() - startedAt,
    modelUsed: second.modelUsed,
    promptTokens: first.promptTokens + second.promptTokens,
    completionTokens: first.completionTokens + second.completionTokens,
    costUsd: first.costUsd + second.costUsd,
  };
}

const pick = (r: { modelUsed: string; promptTokens: number; completionTokens: number; costUsd: number }) => ({
  modelUsed: r.modelUsed,
  promptTokens: r.promptTokens,
  completionTokens: r.completionTokens,
  costUsd: r.costUsd,
});

/**
 * Free-text completion for the tutoring chatbot. The system prompt is supplied
 * fresh on every call so a stored history can never redefine the assistant's
 * instructions.
 */
export async function requestChatReply(
  systemPrompt: string,
  history: { role: 'user' | 'assistant'; content: string }[],
  ctx: CallContext,
): Promise<{ content: string; modelUsed: string }> {
  const model = resolveModel('chat');
  const messages: OpenAI.ChatCompletionMessageParam[] = [{ role: 'system', content: systemPrompt }, ...history];
  const result = await tracked(ctx, model, messages, undefined, settings.ai.chat.maxReplyTokens);
  return { content: result.text.trim(), modelUsed: result.modelUsed };
}
