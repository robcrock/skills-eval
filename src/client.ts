export type Message = { role: "system" | "user"; content: string };

export type ChatClient = {
  complete(input: { model: string; messages: Message[] }): Promise<string>;
};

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
          const detail = (await response.text()).slice(0, 300);
          throw new Error(`xAI API request failed (${response.status}): ${detail}`);
        }
        const body: unknown = await response.json();
        const content = readContent(body);
        if (content === undefined) throw new Error("xAI API returned no message content");
        return content;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(redact(message, apiKey));
      }
    },
  };
}

function readContent(body: unknown): string | undefined {
  if (typeof body !== "object" || body === null || !("choices" in body)) return undefined;
  const choices = body.choices;
  if (!Array.isArray(choices)) return undefined;
  const first: unknown = choices[0];
  if (typeof first !== "object" || first === null || !("message" in first)) return undefined;
  const message = first.message;
  if (typeof message !== "object" || message === null || !("content" in message)) return undefined;
  return typeof message.content === "string" ? message.content : undefined;
}
