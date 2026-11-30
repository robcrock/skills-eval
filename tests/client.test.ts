import { resolve } from "node:path";
import { APICallError, simulateReadableStream, type LanguageModel } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { expect, test } from "vite-plus/test";
import {
  ApiError,
  TimeoutError,
  canonicalModel,
  createClient,
  readUsage,
  resolveModel,
} from "../src/client.ts";
import { loadSkill, loadTasks } from "../src/load.ts";
import { runEval } from "../src/run.ts";

const root = resolve(import.meta.dirname, "..");

type StreamResult = Awaited<ReturnType<MockLanguageModelV4["doStream"]>>;

function modelStream(chunks: unknown[], chunkDelayInMs?: number): StreamResult {
  return {
    stream: simulateReadableStream({
      chunks,
      initialDelayInMs: null,
      chunkDelayInMs: chunkDelayInMs ?? null,
    }),
  } as StreamResult;
}

function usage(input: number | undefined, output: number | undefined, reasoning?: number) {
  return {
    inputTokens: {
      total: input,
      noCache: input,
      cacheRead: undefined,
      cacheWrite: undefined,
    },
    outputTokens: {
      total: output,
      text: output,
      reasoning,
    },
  };
}

function finish(reason: "stop" | "length", input?: number, output?: number, reasoning?: number) {
  return {
    type: "finish" as const,
    finishReason: { unified: reason, raw: undefined },
    usage: usage(input, output, reasoning),
  };
}

function apiError(
  statusCode: number,
  body: string,
  headers?: Record<string, string>,
  isRetryable?: boolean,
): APICallError {
  return new APICallError({
    message: body,
    url: "https://api.x.ai/v1/responses",
    requestBodyValues: {},
    statusCode,
    responseHeaders: headers,
    responseBody: body,
    isRetryable,
  });
}

function clientFor(model: LanguageModel, options?: { timeoutMs?: number; apiKey?: string }) {
  return createClient({
    timeoutMs: options?.timeoutMs,
    env: { XAI_API_KEY: options?.apiKey ?? "secret-key" },
    resolveModel: () => model,
  });
}

function firstTask() {
  const task = loadTasks(root).find((item) => item.task === "dropdown");
  if (!task) throw new Error("missing dropdown task");
  return task;
}

async function runModel(model: MockLanguageModelV4, timeoutMs?: number) {
  const task = firstTask();
  const waits: number[] = [];
  const records = await runEval({
    tasks: [task],
    skills: new Map([[task.skill, loadSkill(root, task.skill)]]),
    client: clientFor(model, { timeoutMs }),
    model: "xai:grok-4.7",
    trials: 1,
    concurrency: 1,
    sleep: async (ms) => {
      waits.push(ms);
    },
    random: () => 0,
  });
  return { records, waits, calls: model.doStreamCalls.length };
}

test("canonical model ids default a bare id to xai", () => {
  expect(canonicalModel("grok-4.7")).toBe("xai:grok-4.7");
  expect(canonicalModel("xai:grok-4.7")).toBe("xai:grok-4.7");
  expect(() => canonicalModel("xai:")).toThrow(/Invalid model "xai:"/);
  expect(() => canonicalModel(":grok-4.7")).toThrow(/Invalid model ":grok-4.7"/);
  expect(() => canonicalModel("openai:gpt-5")).toThrow(/Unknown model provider "openai"/);

  const model = resolveModel("grok-4.7", { XAI_API_KEY: "test-key" });
  if (typeof model === "string") throw new Error("expected a language model");
  expect(model.modelId).toBe("grok-4.7");
  expect(model.provider).toBe("xai.responses");
});

test("client concatenates text deltas, records reasoning tokens, and measures ttft", async () => {
  const model = new MockLanguageModelV4({
    doStream: async () =>
      modelStream(
        [
          { type: "reasoning-start", id: "r1" },
          { type: "reasoning-delta", id: "r1", delta: "hidden chain" },
          { type: "reasoning-end", id: "r1" },
          { type: "text-start", id: "t1" },
          { type: "text-delta", id: "t1", delta: "hel" },
          { type: "text-delta", id: "t1", delta: "lo" },
          { type: "text-end", id: "t1" },
          finish("stop", 11, 7, 42),
        ],
        30,
      ),
  });
  const started = performance.now();
  const result = await clientFor(model).complete({
    model: "xai:grok-4.7",
    messages: [
      { role: "system", content: "Use the skill." },
      { role: "user", content: "Build a dropdown." },
    ],
  });
  const elapsed = performance.now() - started;
  const prompt = model.doStreamCalls[0]?.prompt;
  expect(prompt?.[0]).toMatchObject({ role: "system", content: "Use the skill." });
  expect(prompt?.[1]).toMatchObject({
    role: "user",
    content: [{ type: "text", text: "Build a dropdown." }],
  });
  expect(model.doStreamCalls).toHaveLength(1);
  expect(result.content).toBe("hello");
  expect(result.content).not.toContain("hidden chain");
  expect(result.finishReason).toBe("stop");
  expect(result.usage).toEqual({
    promptTokens: 11,
    completionTokens: 7,
    totalTokens: 18,
    reasoningTokens: 42,
  });
  expect(result.ttftMs).toBeGreaterThanOrEqual(90);
  expect(result.ttftMs).toBeLessThan(elapsed - 40);
});

test("missing output token details leaves reasoning tokens null", () => {
  expect(
    readUsage({
      inputTokens: 3,
      outputTokens: 4,
      totalTokens: 7,
    }),
  ).toEqual({
    promptTokens: 3,
    completionTokens: 4,
    totalTokens: 7,
    reasoningTokens: null,
  });
});

test("client leaves usage empty when token counts are missing", async () => {
  const model = new MockLanguageModelV4({
    doStream: async () =>
      modelStream([
        { type: "text-start", id: "t1" },
        { type: "text-delta", id: "t1", delta: "hello" },
        { type: "text-end", id: "t1" },
        finish("length"),
      ]),
  });
  const result = await clientFor(model).complete({
    model: "grok-4.7",
    messages: [{ role: "user", content: "hi" }],
  });
  expect(result.content).toBe("hello");
  expect(result.finishReason).toBe("length");
  expect(result.usage).toBeNull();
  expect(result.ttftMs).toBeGreaterThanOrEqual(0);
});

test("a full-budget timeout is not retried and keeps its cause", async () => {
  const model = new MockLanguageModelV4({
    doStream: ({ abortSignal }) =>
      new Promise((_resolve, reject) => {
        if (!abortSignal) {
          reject(new Error("missing abort signal"));
          return;
        }
        const fail = () => reject(abortSignal.reason);
        if (abortSignal.aborted) fail();
        else abortSignal.addEventListener("abort", fail, { once: true });
      }),
  });
  const thrown = await clientFor(model, { timeoutMs: 30 })
    .complete({ model: "xai:grok-4.7", messages: [{ role: "user", content: "hi" }] })
    .then(
      () => {
        throw new Error("expected a timeout");
      },
      (caught: unknown) => caught,
    );
  expect(thrown).toBeInstanceOf(TimeoutError);
  if (!(thrown instanceof TimeoutError)) throw new Error("expected TimeoutError");
  expect(thrown.message).toBe("request timed out after 30ms");
  expect(thrown.cause).toMatchObject({ name: "TimeoutError" });

  const again = new MockLanguageModelV4({
    doStream: ({ abortSignal }) =>
      new Promise((_resolve, reject) => {
        if (!abortSignal) {
          reject(new Error("missing abort signal"));
          return;
        }
        const fail = () => reject(abortSignal.reason);
        if (abortSignal.aborted) fail();
        else abortSignal.addEventListener("abort", fail, { once: true });
      }),
  });
  const { records, waits, calls } = await runModel(again, 30);
  expect(calls).toBe(2);
  expect(waits).toEqual([]);
  expect(records.map((record) => record.attempts)).toEqual([1, 1]);
  expect(records.map((record) => record.error)).toEqual([
    "request timed out after 30ms",
    "request timed out after 30ms",
  ]);
  expect(
    records.every((record) => record.ttftMs === null && record.output === "" && !record.passed),
  ).toBe(true);
  expect(JSON.stringify(records)).not.toContain("secret-key");
});

test("429 and 5xx are retried, 400 is not, and the key stays out of the record", async () => {
  let calls = 0;
  const model = new MockLanguageModelV4({
    doStream: async () => {
      calls += 1;
      if (calls === 1) throw apiError(429, "slow secret-key", { "retry-after": "0" });
      if (calls === 2) throw apiError(503, "down");
      return modelStream([
        { type: "text-start", id: "t1" },
        { type: "text-delta", id: "t1", delta: "hello" },
        { type: "text-end", id: "t1" },
        finish("stop", 1, 1, 9),
      ]);
    },
  });
  const retried = await runModel(model);
  expect(retried.calls).toBe(4);
  expect(retried.waits).toEqual([0, 1_000]);
  expect(retried.records.map((record) => record.attempts)).toEqual([3, 1]);
  expect(retried.records[0]?.error).toBeNull();
  expect(retried.records[0]?.usage?.reasoningTokens).toBe(9);
  expect(retried.records[0]?.ttftMs).toBeGreaterThanOrEqual(0);
  expect(JSON.stringify(retried.records)).not.toContain("secret-key");

  const rejected = new MockLanguageModelV4({
    doStream: async () => {
      throw apiError(400, "bad secret-key");
    },
  });
  const stopped = await runModel(rejected);
  expect(stopped.calls).toBe(2);
  expect(stopped.waits).toEqual([]);
  expect(stopped.records.map((record) => record.attempts)).toEqual([1, 1]);
  expect(stopped.records[0]?.error).toBe("API request failed (400): bad [redacted]");
  expect(JSON.stringify(stopped.records)).not.toContain("secret-key");
});

test("Retry-After is read from an APICallError and a bad value is ignored", async () => {
  const when = Date.now() + 5_000;
  const dated = new MockLanguageModelV4({
    doStream: async () => {
      throw apiError(503, "later", { "retry-after": new Date(when).toUTCString() });
    },
  });
  const error = await clientFor(dated, { apiKey: "k" })
    .complete({ model: "xai:grok-4.7", messages: [{ role: "user", content: "hi" }] })
    .then(
      () => {
        throw new Error("expected a failure");
      },
      (caught: unknown) => caught,
    );
  expect(error).toBeInstanceOf(ApiError);
  if (!(error instanceof ApiError)) throw new Error("expected ApiError");
  expect(error.status).toBe(503);
  expect(error.retryAfterMs).toBeGreaterThan(3_000);
  expect(error.retryAfterMs).toBeLessThan(6_000);

  const bad = new MockLanguageModelV4({
    doStream: async () => {
      throw apiError(500, "nope secret-key", { "retry-after": "soon" });
    },
  });
  const ignored = await clientFor(bad)
    .complete({ model: "xai:grok-4.7", messages: [{ role: "user", content: "hi" }] })
    .then(
      () => {
        throw new Error("expected a failure");
      },
      (caught: unknown) => caught,
    );
  expect(ignored).toBeInstanceOf(ApiError);
  if (!(ignored instanceof ApiError)) throw new Error("expected ApiError");
  expect(ignored.retryAfterMs).toBeNull();
  expect(ignored.message).toBe("API request failed (500): nope [redacted]");
});

test("a stream error part is retried and partial text is not graded", async () => {
  const model = new MockLanguageModelV4({
    doStream: async () =>
      modelStream([
        { type: "text-start", id: "t1" },
        { type: "text-delta", id: "t1", delta: "partial" },
        { type: "error", error: { message: "overloaded secret-key" } },
      ]),
  });
  const { records, waits, calls } = await runModel(model);
  expect(calls).toBe(8);
  expect(waits).toEqual([500, 1_000, 2_000, 500, 1_000, 2_000]);
  expect(records.map((record) => record.attempts)).toEqual([4, 4]);
  expect(records.map((record) => record.error)).toEqual([
    "stream error: overloaded [redacted]",
    "stream error: overloaded [redacted]",
  ]);
  expect(records.every((record) => record.output === "" && !record.passed)).toBe(true);
  expect(JSON.stringify(records)).not.toContain("secret-key");
  expect(JSON.stringify(records)).not.toContain("partial");
});

test("empty output is not retried", async () => {
  const cases = [
    new MockLanguageModelV4({
      doStream: async () =>
        modelStream([
          { type: "reasoning-start", id: "r1" },
          { type: "reasoning-delta", id: "r1", delta: "hidden only" },
          { type: "reasoning-end", id: "r1" },
          finish("stop", 2, 4, 4),
        ]),
    }),
    new MockLanguageModelV4({
      doStream: async () => modelStream([]),
    }),
  ];
  for (const model of cases) {
    const { records, waits, calls } = await runModel(model);
    expect(calls).toBe(2);
    expect(waits).toEqual([]);
    expect(records.map((record) => record.attempts)).toEqual([1, 1]);
    expect(records.every((record) => record.output === "" && !record.passed)).toBe(true);
    expect(
      records.every((record) => record.error !== null && !record.error?.includes("stream error")),
    ).toBe(true);
  }
});

test("a transport failure from the model is retried and the key is redacted", async () => {
  const dropped = new MockLanguageModelV4({
    doStream: async () => {
      throw new TypeError("fetch failed");
    },
  });
  const fetched = await runModel(dropped);
  expect(fetched.calls).toBe(8);
  expect(fetched.waits).toEqual([500, 1_000, 2_000, 500, 1_000, 2_000]);
  expect(fetched.records.map((record) => record.attempts)).toEqual([4, 4]);
  expect(fetched.records.map((record) => record.error)).toEqual(["fetch failed", "fetch failed"]);

  const disconnected = new MockLanguageModelV4({
    doStream: async () => {
      throw new APICallError({
        message: "Cannot connect to API: secret-key reset",
        url: "https://api.x.ai/v1/responses",
        requestBodyValues: {},
        isRetryable: true,
      });
    },
  });
  const network = await runModel(disconnected);
  expect(network.calls).toBe(8);
  expect(network.records.map((record) => record.attempts)).toEqual([4, 4]);
  expect(network.records[0]?.error).toBe("Cannot connect to API: [redacted] reset");
  expect(JSON.stringify(network.records)).not.toContain("secret-key");
});
