export type Message = { role: "system" | "user"; content: string };

export type TokenUsage = {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
};

export type Completion = {
  content: string;
  finishReason: string | null;
  usage: TokenUsage | null;
};

export type ChatClient = {
  complete(input: { model: string; messages: Message[] }): Promise<Completion>;
};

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

export function createXaiClient(apiKey: string): ChatClient {
  return {
    async complete({ model, messages }) {
      try {
        const response = await fetch(XAI_URL, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ model, messages, stream: false }),
          signal: AbortSignal.timeout(360_000),
        });
        if (!response.ok) {
          const retryAfterMs = parseRetryAfter(response.headers);
          const detail = redact((await response.text()).slice(0, 300), apiKey);
          throw new ApiError(response.status, detail, retryAfterMs);
        }
        const body: unknown = await response.json();
        const completion = readCompletion(body);
        if (!completion) throw new Error("xAI API returned no message content");
        return completion;
      } catch (error) {
        if (error instanceof ApiError) throw error;
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(redact(message, apiKey), { cause: error });
      }
    },
  };
}

function readCompletion(body: unknown): Completion | undefined {
  if (typeof body !== "object" || body === null || !("choices" in body)) return undefined;
  const choices = body.choices;
  if (!Array.isArray(choices)) return undefined;
  const first: unknown = choices[0];
  if (typeof first !== "object" || first === null || !("message" in first)) return undefined;
  const message = first.message;
  if (typeof message !== "object" || message === null || !("content" in message)) return undefined;
  if (typeof message.content !== "string") return undefined;
  const finishReason =
    "finish_reason" in first && typeof first.finish_reason === "string"
      ? first.finish_reason
      : null;
  return { content: message.content, finishReason, usage: readUsage(body) };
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
  return { promptTokens, completionTokens, totalTokens };
}
