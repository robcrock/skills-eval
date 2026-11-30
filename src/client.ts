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
    super(`xAI API request failed (${status}): ${detail}`);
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

const XAI_URL = "https://api.x.ai/v1/chat/completions";

export function requireApiKey(env: NodeJS.ProcessEnv = process.env): string {
  const key = env.XAI_API_KEY;
  if (!key) {
    throw new Error(
      "Missing XAI_API_KEY. Copy .env.example to .env and set it, or export it in the environment.",
    );
  }
  return key;
}

function redact(text: string, secret: string): string {
  return secret ? text.split(secret).join("[redacted]") : text;
}

function parseRetryAfter(headers: Headers): number | null {
  const raw = headers.get("retry-after")?.trim();
  if (!raw) return null;
  if (/^\d+(\.\d+)?$/.test(raw)) return Math.round(Number(raw) * 1000);
  const when = Date.parse(raw);
  if (Number.isNaN(when)) return null;
  return Math.max(0, when - Date.now());
}

// True when this error, or one of its causes, is the client aborting at the
// request budget. Node fetch reports that as TypeError("fetch failed") with
// a TimeoutError cause, or as the TimeoutError itself.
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

export function createXaiClient(apiKey: string, options?: { timeoutMs?: number }): Adapter {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return {
    async complete({ model, messages }) {
      const started = performance.now();
      try {
        const response = await fetch(XAI_URL, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model,
            messages,
            stream: true,
            stream_options: { include_usage: true },
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!response.ok) {
          const retryAfterMs = parseRetryAfter(response.headers);
          const detail = redact((await response.text()).slice(0, 300), apiKey);
          throw new ApiError(response.status, detail, retryAfterMs);
        }
        return await readStream(response, started);
      } catch (error) {
        if (error instanceof ApiError) throw error;
        if (error instanceof StreamError) {
          const message = redact(error.message, apiKey);
          throw message === error.message ? error : new StreamError(message, { cause: error });
        }
        if (isRequestTimeout(error)) {
          throw new TimeoutError(redact(`xAI request timed out after ${timeoutMs}ms`, apiKey), {
            cause: error,
          });
        }
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(redact(message, apiKey), { cause: error });
      }
    },
  };
}

type StreamState = {
  content: string;
  finishReason: string | null;
  usage: TokenUsage | null;
  ttftMs: number | null;
  sawChoice: boolean;
};

async function readStream(response: Response, started: number): Promise<Completion> {
  const body = response.body;
  if (!body) throw new Error("xAI API returned an empty stream");
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const state: StreamState = {
    content: "",
    finishReason: null,
    usage: null,
    ttftMs: null,
    sawChoice: false,
  };
  let buffer = "";

  const consume = (event: string): void => {
    const fields = readEvent(event);
    if (fields.name === "error") throw new StreamError(streamErrorMessage(fields.data));
    if (fields.data === null) return;
    const trimmed = fields.data.trim();
    if (!trimmed || trimmed === "[DONE]") return;
    let chunk: unknown;
    try {
      chunk = JSON.parse(trimmed);
    } catch {
      throw new Error("xAI API returned malformed stream data");
    }
    applyChunk(chunk, state, started);
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer = takeEvents(buffer + decoder.decode(value, { stream: true }), consume);
    }
    buffer += decoder.decode();
    if (buffer.trim()) consume(buffer.replaceAll("\r\n", "\n"));
  } finally {
    await reader.cancel().catch(() => undefined);
  }

  if (!state.sawChoice) throw new Error("xAI API returned no completion");
  return {
    content: state.content,
    finishReason: state.finishReason,
    usage: state.usage,
    ttftMs: state.ttftMs,
  };
}

function takeEvents(buffer: string, consume: (event: string) => void): string {
  let rest = buffer.replaceAll("\r\n", "\n");
  for (;;) {
    const split = rest.indexOf("\n\n");
    if (split === -1) return rest;
    consume(rest.slice(0, split));
    rest = rest.slice(split + 2);
  }
}

function readEvent(event: string): { name: string | null; data: string | null } {
  let name: string | null = null;
  const data: string[] = [];
  let sawData = false;
  for (const line of event.split("\n")) {
    if (line.startsWith(":")) continue;
    if (line.startsWith("event:")) {
      const value = line.slice("event:".length);
      name = (value.startsWith(" ") ? value.slice(1) : value).trim();
      continue;
    }
    if (!line.startsWith("data:")) continue;
    sawData = true;
    const value = line.slice("data:".length);
    data.push(value.startsWith(" ") ? value.slice(1) : value);
  }
  return { name, data: sawData ? data.join("\n") : null };
}

function streamErrorMessage(data: string | null): string {
  if (data === null || data.trim() === "") return "xAI API stream error";
  let detail: string;
  try {
    detail = errorText(JSON.parse(data));
  } catch {
    detail = data;
  }
  return formatStreamError(detail);
}

function formatStreamError(detail: string): string {
  const trimmed = detail.trim().slice(0, 300);
  return trimmed ? `xAI API stream error: ${trimmed}` : "xAI API stream error";
}

function errorText(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value !== "object" || value === null) return "";
  if ("error" in value && value.error != null) return errorText(value.error);
  if ("message" in value && typeof value.message === "string") return value.message;
  return JSON.stringify(value);
}

function applyChunk(chunk: unknown, state: StreamState, started: number): void {
  if (typeof chunk !== "object" || chunk === null) return;
  if ("error" in chunk && chunk.error != null) {
    throw new StreamError(formatStreamError(errorText(chunk.error)));
  }
  const usage = readUsage(chunk);
  if (usage) state.usage = usage;
  if (!("choices" in chunk) || !Array.isArray(chunk.choices)) return;
  for (const choice of chunk.choices) {
    if (typeof choice !== "object" || choice === null) continue;
    state.sawChoice = true;
    if ("finish_reason" in choice && typeof choice.finish_reason === "string") {
      state.finishReason = choice.finish_reason;
    }
    if (!("delta" in choice)) continue;
    const delta = choice.delta;
    if (typeof delta !== "object" || delta === null || !("content" in delta)) continue;
    if (typeof delta.content !== "string" || delta.content.length === 0) continue;
    if (state.ttftMs === null) state.ttftMs = Math.round(performance.now() - started);
    state.content += delta.content;
  }
}

function readUsage(body: object): TokenUsage | null {
  if (!("usage" in body)) return null;
  const usage = body.usage;
  if (typeof usage !== "object" || usage === null) return null;
  if (
    !("prompt_tokens" in usage) ||
    !("completion_tokens" in usage) ||
    !("total_tokens" in usage)
  ) {
    return null;
  }
  const {
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: totalTokens,
  } = usage;
  if (
    typeof promptTokens !== "number" ||
    typeof completionTokens !== "number" ||
    typeof totalTokens !== "number"
  ) {
    return null;
  }
  return {
    promptTokens,
    completionTokens,
    totalTokens,
    reasoningTokens: readReasoningTokens(usage),
  };
}

function readReasoningTokens(usage: object): number | null {
  if (!("completion_tokens_details" in usage)) return null;
  const details = usage.completion_tokens_details;
  if (typeof details !== "object" || details === null || !("reasoning_tokens" in details)) {
    return null;
  }
  return typeof details.reasoning_tokens === "number" ? details.reasoning_tokens : null;
}
