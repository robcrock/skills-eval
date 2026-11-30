import { createXai } from "@ai-sdk/xai";
import {
  APICallError,
  NoOutputGeneratedError,
  streamText,
  type LanguageModel,
  type LanguageModelUsage,
} from "ai";

export type Message = { role: "system" | "user"; content: string };

export type TokenUsage = {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  reasoningTokens: number | null;
};

export type Completion = {
  content: string;
  finishReason: string | null;
  usage: TokenUsage | null;
  ttftMs: number | null;
};

/** LLM adapter: one model call in, one completion out. */
export type ChatClient = {
  complete(input: { model: string; messages: Message[] }): Promise<Completion>;
};

/** Preferred name for ChatClient in eval-harness vocabulary. */
export type Adapter = ChatClient;

export class ApiError extends Error {
  readonly status: number;
  readonly retryAfterMs: number | null;

  constructor(status: number, detail: string, retryAfterMs: number | null) {
    super(`API request failed (${status}): ${detail}`);
    this.name = "ApiError";
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

export class TimeoutError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "TimeoutError";
  }
}

export class StreamError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "StreamError";
  }
}

export const DEFAULT_TIMEOUT_MS = 1_800_000;

const DEFAULT_PROVIDER = "xai";

// One entry per provider. Each entry reads its own API key. Adding anthropic
// or openai is a new function here; nothing else in the client changes.
const providers: Record<string, (modelId: string, env: NodeJS.ProcessEnv) => LanguageModel> = {
  xai: (modelId, env) => createXai({ apiKey: requireApiKey(env) })(modelId),
};

export function requireApiKey(env: NodeJS.ProcessEnv = process.env): string {
  const key = env.XAI_API_KEY;
  if (!key) {
    throw new Error(
      "Missing XAI_API_KEY. Copy .env.example to .env and set it, or export it in the environment.",
    );
  }
  return key;
}

export function canonicalModel(spec: string): string {
  const { provider, id } = parseModel(spec);
  assertKnownProvider(provider);
  return `${provider}:${id}`;
}

export function resolveModel(spec: string, env: NodeJS.ProcessEnv = process.env): LanguageModel {
  const { provider, id } = parseModel(spec);
  const create = providers[provider];
  if (!create) throw unknownProvider(provider);
  return create(id, env);
}

export function createClient(options?: {
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  /** Tests inject a mock language model. The default resolves --model. */
  resolveModel?: (spec: string) => LanguageModel;
}): Adapter {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const env = options?.env ?? process.env;
  const resolve = options?.resolveModel ?? ((spec: string) => resolveModel(spec, env));
  return {
    async complete({ model, messages }) {
      return complete(resolve(model), messages, {
        timeoutMs,
        apiKey: env.XAI_API_KEY ?? "",
      });
    },
  };
}

function parseModel(spec: string): { provider: string; id: string } {
  const separator = spec.indexOf(":");
  if (separator === -1) {
    if (spec.length === 0) throw invalidModel(spec);
    return { provider: DEFAULT_PROVIDER, id: spec };
  }
  const provider = spec.slice(0, separator);
  const id = spec.slice(separator + 1);
  if (provider.length === 0 || id.length === 0) throw invalidModel(spec);
  return { provider, id };
}

function assertKnownProvider(provider: string): void {
  if (Object.hasOwn(providers, provider)) return;
  throw unknownProvider(provider);
}

function unknownProvider(provider: string): Error {
  const known = Object.keys(providers).join(", ");
  return new Error(`Unknown model provider "${provider}". Known providers: ${known}.`);
}

function invalidModel(spec: string): Error {
  const shown = spec.length === 0 ? "(empty)" : spec;
  return new Error(`Invalid model "${shown}". Expected provider:id, for example xai:grok-4.7.`);
}

function isFetchFailure(error: unknown): error is TypeError {
  return (
    error instanceof TypeError &&
    (error.message === "fetch failed" || error.message.toLowerCase() === "failed to fetch")
  );
}

// True when this error, or one of its causes, is the client aborting at the
// request budget. AbortSignal.timeout() rejects with a TimeoutError.
export function isRequestTimeout(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (typeof current === "object" && current !== null && !seen.has(current)) {
    seen.add(current);
    if ("name" in current && current.name === "TimeoutError") return true;
    current = "cause" in current ? current.cause : undefined;
  }
  return false;
}

async function complete(
  model: LanguageModel,
  messages: readonly Message[],
  options: { timeoutMs: number; apiKey: string },
): Promise<Completion> {
  const started = performance.now();
  // The runner owns retries. streamText retries twice unless this is 0.
  const abortSignal = AbortSignal.timeout(options.timeoutMs);
  const system = messages
    .filter((message) => message.role === "system")
    .map((message) => message.content)
    .join("\n\n");
  const prompt = messages
    .filter((message) => message.role === "user")
    .map((message) => message.content)
    .join("\n\n");

  let result: ReturnType<typeof streamText>;
  try {
    result = streamText({
      model,
      ...(system.length > 0 ? { system } : {}),
      prompt,
      maxRetries: 0,
      abortSignal,
      // The default prints the raw provider error, which can include the API key.
      onError: () => undefined,
    });
  } catch (error) {
    throw mapError(error, abortSignal, options, "throw");
  }

  let content = "";
  let ttftMs: number | null = null;
  let finishReason: string | null = null;
  let usage: TokenUsage | null = null;
  let failure: Error | undefined;

  try {
    for await (const part of result.fullStream) {
      if (part.type === "text-delta") {
        if (part.text.length === 0) continue;
        if (ttftMs === null) ttftMs = Math.round(performance.now() - started);
        content += part.text;
        continue;
      }
      if (part.type === "error") {
        failure = mapError(part.error, abortSignal, options, "stream");
        break;
      }
      if (part.type === "abort") {
        failure = timeoutFailure(abortSignal, options, part.reason);
        break;
      }
      if (part.type === "finish") {
        finishReason = part.finishReason;
        usage = readUsage(part.totalUsage);
      }
    }
  } catch (error) {
    // Cancelling the stream after an error part can itself throw. Keep the
    // provider failure; that is what the runner should classify.
    failure ??= mapError(error, abortSignal, options, "throw");
  }

  if (failure) throw failure;
  if (content.length === 0) throw new Error(redact("model returned no text", options.apiKey));
  return { content, finishReason, usage, ttftMs };
}

function mapError(
  error: unknown,
  abortSignal: AbortSignal,
  options: { timeoutMs: number; apiKey: string },
  source: "stream" | "throw",
): Error {
  if (abortSignal.aborted || isRequestTimeout(error)) {
    return timeoutFailure(abortSignal, options, error);
  }
  if (APICallError.isInstance(error)) {
    if (error.statusCode != null) {
      const detail = error.responseBody?.trim() || error.message;
      return new ApiError(
        error.statusCode,
        clip(detail, options.apiKey),
        retryAfterMs(error.responseHeaders),
      );
    }
    // A dropped connection has no status. provider-utils still marks it retryable.
    // The runner treats TypeError("fetch failed") in the cause chain as transport.
    if (error.isRetryable) {
      return new Error(clip(error.message, options.apiKey), {
        cause: new TypeError("fetch failed", { cause: error }),
      });
    }
  }
  if (NoOutputGeneratedError.isInstance(error)) {
    return new Error(clip(error.message, options.apiKey), { cause: error });
  }
  // Node fetch rejects a dropped connection as TypeError("fetch failed").
  // The runner retries that shape, including when the SDK surfaces it as an error part.
  if (isFetchFailure(error)) {
    return new Error(clip(error.message, options.apiKey), { cause: error });
  }
  if (source === "stream") {
    return new StreamError(streamErrorMessage(error, options.apiKey), { cause: error });
  }
  const message = error instanceof Error ? error.message : String(error);
  return new Error(clip(message, options.apiKey), { cause: error });
}

function timeoutFailure(
  abortSignal: AbortSignal,
  options: { timeoutMs: number; apiKey: string },
  cause: unknown,
): TimeoutError {
  return new TimeoutError(
    redact(`request timed out after ${options.timeoutMs}ms`, options.apiKey),
    {
      cause: abortSignal.reason ?? cause,
    },
  );
}

function streamErrorMessage(error: unknown, apiKey: string): string {
  const detail = clip(error instanceof Error ? error.message : errorText(error), apiKey);
  return detail.length > 0 ? `stream error: ${detail}` : "stream error";
}

function errorText(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value !== "object" || value === null) return "";
  if ("message" in value && typeof value.message === "string") return value.message;
  return "";
}

export function readUsage(
  usage: Pick<LanguageModelUsage, "inputTokens" | "outputTokens" | "totalTokens"> & {
    outputTokenDetails?: Pick<LanguageModelUsage["outputTokenDetails"], "reasoningTokens"> | null;
  },
): TokenUsage | null {
  const { inputTokens, outputTokens, totalTokens } = usage;
  if (inputTokens == null || outputTokens == null || totalTokens == null) return null;
  return {
    promptTokens: inputTokens,
    completionTokens: outputTokens,
    totalTokens,
    reasoningTokens: usage.outputTokenDetails?.reasoningTokens ?? null,
  };
}

function retryAfterMs(headers: Record<string, string> | undefined): number | null {
  if (!headers) return null;
  const found = Object.entries(headers).find(([name]) => name.toLowerCase() === "retry-after");
  return parseRetryAfter(found?.[1]);
}

function parseRetryAfter(raw: string | undefined): number | null {
  const value = raw?.trim();
  if (!value) return null;
  if (/^\d+(\.\d+)?$/.test(value)) return Math.round(Number(value) * 1000);
  const when = Date.parse(value);
  if (Number.isNaN(when)) return null;
  return Math.max(0, when - Date.now());
}

function redact(text: string, secret: string): string {
  return secret.length > 0 ? text.split(secret).join("[redacted]") : text;
}

function clip(text: string, secret: string): string {
  const redacted = redact(text, secret).trim();
  return redacted.length > 300 ? redacted.slice(0, 300) : redacted;
}
