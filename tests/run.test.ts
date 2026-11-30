import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, test } from "vite-plus/test";
import {
  ApiError,
  createXaiClient,
  requireApiKey,
  TimeoutError,
  type Adapter,
  type ChatClient,
  type Completion,
} from "../src/client.ts";
import { loadSkill, loadTasks, type Dataset } from "../src/load.ts";
import { renderReport, summarize } from "../src/report.ts";
import { runEval, type Arm, type Condition, type TrialRecord } from "../src/run.ts";

const root = resolve(import.meta.dirname, "..");

function completion(content: string): Completion {
  return {
    content,
    finishReason: "stop",
    usage: { promptTokens: 10, completionTokens: 20, totalTokens: 30, reasoningTokens: null },
    ttftMs: 15,
  };
}

// 125ms stays inside the shortest task cap (button press, 160ms).
const good = `
.panel {
  transition: transform 125ms cubic-bezier(0.23, 1, 0.32, 1), opacity 125ms cubic-bezier(0.23, 1, 0.32, 1);
  transform: translateY(8px) scale(0.96);
  opacity: 0;
}
.panel[data-open] { transform: none; opacity: 1; }
@media (prefers-reduced-motion: reduce) {
  .panel { transform: none; transition: opacity 125ms cubic-bezier(0.23, 1, 0.32, 1); }
}
`;

const bad = `
.panel { transition: all 800ms ease-in; transform: scale(0); }
@keyframes pop { from { height: 0; } to { height: 40px; } }
`;

test("eval harness aliases keep Adapter, Arm, and Dataset aligned", () => {
  const adapter: Adapter = {
    async complete() {
      return completion("ok");
    },
  };
  const client: ChatClient = adapter;
  const arm: Arm = "baseline";
  const condition: Condition = arm;
  const dataset: Dataset = loadTasks(root, "animate");
  expect(client).toBe(adapter);
  expect(condition).toBe("baseline");
  expect(dataset.length).toBeGreaterThan(0);
  expect(dataset.every((task) => task.skill === "animate")).toBe(true);
});

test("requireApiKey fails when the key is missing", () => {
  expect(() => requireApiKey({})).toThrow(/Missing XAI_API_KEY/);
});

test("eval exits when XAI_API_KEY is missing", () => {
  const result = spawnSync(
    process.execPath,
    ["--disable-warning=ExperimentalWarning", "--experimental-strip-types", "src/eval.ts"],
    {
      cwd: root,
      env: { ...process.env, XAI_API_KEY: "", EVAL_CONCURRENCY: "6" },
      encoding: "utf8",
    },
  );
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Missing XAI_API_KEY");
});

test("stubbed client produces a report", async () => {
  const tasks = loadTasks(root);
  expect(tasks.map((task) => task.task)).toEqual([
    "accordion",
    "button-press",
    "cli",
    "drag-sheet",
    "dropdown",
    "form-validation",
    "grid-layout",
    "hold-to-confirm",
    "hover-card",
    "icon-button",
    "modal",
    "sortable-table",
    "stagger",
    "tabs",
    "toast",
  ]);
  const skills = new Map(tasks.map((task) => [task.skill, loadSkill(root, task.skill)]));
  const skillText = skills.get("animate") ?? "";
  expect(skillText).toContain("Building Animations");

  const seen: string[] = [];
  const client: ChatClient = {
    async complete({ messages }) {
      const system = messages.find((message) => message.role === "system");
      const user = messages.find((message) => message.role === "user");
      if (system) {
        expect(system.content).toBe(skillText);
        seen.push(`with-skill:${user?.content}`);
        return completion(`Implementation:\n\n\`\`\`css\n${good}\n\`\`\``);
      }
      expect(messages).toHaveLength(1);
      seen.push(`baseline:${user?.content}`);
      return completion(`Implementation:\n\n\`\`\`css\n${bad}\n\`\`\``);
    },
  };

  const trials = 2;
  const records = await runEval({ tasks, skills, client, model: "stub", trials });
  for (const task of tasks) {
    const prompt = `baseline:${task.prompt}`;
    expect(seen.filter((entry) => entry === prompt)).toHaveLength(trials);
    expect(seen.filter((entry) => entry === `with-skill:${task.prompt}`)).toHaveLength(trials);
  }

  const report = renderReport(summarize(records), { model: "stub", trials, concurrency: 6 });
  console.log(`\nSTUB REPORT\n${report}`);
  expect(report).toContain(
    `Model: \`stub\` · Trials per condition: 2 · Concurrency: 6 · Attempts: ${tasks.length * trials * 2} · Retries: 0`,
  );
  expect(report).toContain("## Positive");
  expect(report).toContain("## Negative");
  expect(report).toContain("| animate | cli | 0/2 (0%) | 2/2 (100%) | no regression |");
  expect(report).toContain("## Graders");
  expect(report).toContain("| animate | dropdown | no-layout-animation | 0/2 | 2/2 |");
  expect(report).toContain("| animate | modal | max-duration | 0/2 | 2/2 |");
  expect(report).toContain("| animate | toast | no-keyframes | 0/2 | 2/2 |");
  expect(report).toContain("## No code or errors");
  expect(report).toContain("None.");
  for (const task of ["dropdown", "modal", "toast"]) {
    expect(report).toContain(`| animate | ${task} | 0/2 (0%) | 2/2 (100%) | +100% |`);
  }
  expect(records[0]?.finishReason).toBe("stop");
  expect(records[0]?.usage).toEqual({
    promptTokens: 10,
    completionTokens: 20,
    totalTokens: 30,
    reasoningTokens: null,
  });
  expect(records[0]?.ttftMs).toBe(15);
  expect(records[0]?.latencyMs).toBeGreaterThanOrEqual(0);
  expect(records[0]?.attempts).toBe(1);
  expect(records[0]?.error).toBeNull();
  expect(
    records.filter((record) => record.condition === "baseline").every((record) => !record.passed),
  ).toBe(true);
  expect(
    records.filter((record) => record.condition === "with-skill").every((record) => record.passed),
  ).toBe(true);
});

test("with-skill prompt appends RECIPES.md and leaves SKILL.md intact", () => {
  const skillText = readFileSync(join(root, "skills/animate/SKILL.md"), "utf8");
  const recipes = readFileSync(join(root, "skills/animate/RECIPES.md"), "utf8");
  const prompt = loadSkill(root, "animate");
  expect(prompt.startsWith(skillText)).toBe(true);
  expect(prompt).toContain(`\n# File: RECIPES.md\n\n${recipes}`);
  expect(prompt).not.toContain("Permission is hereby granted");
});

test("a thrown trial is recorded and the run continues", async () => {
  const task = firstTask();
  let calls = 0;
  const client: ChatClient = {
    async complete() {
      calls += 1;
      if (calls === 1) throw new Error("connection reset");
      return completion(`\`\`\`css\n${good}\n\`\`\``);
    },
  };
  const records = await runEval({
    tasks: [task],
    skills: new Map([[task.skill, loadSkill(root, task.skill)]]),
    client,
    model: "stub",
    trials: 2,
    concurrency: 1,
  });
  expect(records).toHaveLength(4);
  expect(calls).toBe(4);
  expect(records[0]?.error).toBe("connection reset");
  expect(records[0]?.attempts).toBe(1);
  expect(records[0]?.passed).toBe(false);
  expect(records[0]?.graders).toEqual(
    task.graders.map((name) => ({ name, pass: false, reason: "request failed" })),
  );
  expect(records[0]?.output).toBe("");
  expect(records[0]?.latencyMs).toBeGreaterThanOrEqual(0);
  expect(records[1]?.error).toBeNull();
  expect(records[1]?.passed).toBe(true);
  const report = renderReport(summarize(records), { model: "stub", trials: 2 });
  expect(report).toContain("| animate | dropdown | 1/2 (50%) | 2/2 (100%) | +50% |");
  expect(report).toContain("| animate | dropdown | baseline | 0 | 1 |");
  expect(report).toContain("| animate | dropdown | enter-ease-out | 1/2 | 2/2 |");
  expect(report).toContain("| animate | dropdown | max-duration | 1/2 | 2/2 |");
});

test("report averages reasoning tokens and shows the timeout", async () => {
  const task = firstTask();
  const reasoning: Array<number | null> = [10, 15, null, 40];
  let call = 0;
  const records = await runEval({
    tasks: [task],
    skills: skillMap([task]),
    client: {
      async complete({ messages }) {
        const tokens = reasoning[call];
        if (tokens === undefined) throw new Error(`unexpected call ${call}`);
        call += 1;
        const withSkill = messages.some((message) => message.role === "system");
        return {
          content: fenced(withSkill ? good : bad),
          finishReason: "stop",
          usage: { promptTokens: 1, completionTokens: 2, totalTokens: 3, reasoningTokens: tokens },
          ttftMs: 8,
        };
      },
    },
    model: "stub",
    trials: 2,
    concurrency: 1,
  });
  expect(records.map((record) => record.usage?.reasoningTokens)).toEqual([10, null, 15, 40]);
  expect(records.every((record) => record.ttftMs === 8)).toBe(true);
  const report = renderReport(summarize(records), {
    model: "stub",
    trials: 2,
    concurrency: 1,
    timeoutMs: 1_800_000,
  });
  expect(report).toContain(
    "Model: `stub` · Trials per condition: 2 · Concurrency: 1 · Timeout: 1800000ms · Attempts: 4 · Retries: 0",
  );
  expect(report).toContain("| animate | dropdown | 0/2 (0%) | 2/2 (100%) | +100% | 10 / 28 |");
});

test("report counts trials that return no code", async () => {
  const task = firstTask();
  const client: ChatClient = {
    async complete({ messages }) {
      if (messages.some((message) => message.role === "system")) {
        return completion("Let me load the recipe first.");
      }
      return completion(`\`\`\`css\n${good}\n\`\`\``);
    },
  };
  const records = await runEval({
    tasks: [task],
    skills: new Map([[task.skill, loadSkill(root, task.skill)]]),
    client,
    model: "stub",
    trials: 1,
  });
  const report = renderReport(summarize(records), { model: "stub", trials: 1 });
  expect(report).toContain("| animate | dropdown | 1/1 (100%) | 0/1 (0%) | -100% |");
  expect(report).toContain("| animate | dropdown | with-skill | 1 | 0 |");
  expect(report).toContain("| animate | dropdown | enter-ease-out | 1/1 | 0/1 |");
});

function sse(events: readonly unknown[]): Response {
  const body = events
    .map((event) => `data: ${event === "[DONE]" ? "[DONE]" : JSON.stringify(event)}\n\n`)
    .join("");
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

test("client concatenates content deltas and records usage, reasoning tokens, and ttft", async () => {
  const original = globalThis.fetch;
  let request: unknown;
  const reasoning = `data: ${JSON.stringify({
    choices: [{ delta: { reasoning_content: "hidden chain" }, finish_reason: null }],
  })}\n\n`;
  const first = `data: ${JSON.stringify({
    choices: [{ delta: { content: "hel" }, finish_reason: null }],
  })}\n\n`;
  const rest = [
    `data: ${JSON.stringify({
      choices: [{ delta: { content: "lo" }, finish_reason: "stop" }],
    })}\n\n`,
    `data: ${JSON.stringify({
      choices: [],
      usage: {
        prompt_tokens: 11,
        completion_tokens: 7,
        total_tokens: 18,
        extra: true,
        completion_tokens_details: { reasoning_tokens: 42 },
      },
    })}\n\n`,
    "data: [DONE]\n\n",
  ].join("");
  const encoder = new TextEncoder();
  globalThis.fetch = async (_input, init) => {
    if (typeof init?.body !== "string") throw new Error("expected a JSON request body");
    request = JSON.parse(init.body);
    expect(init.signal).toBeInstanceOf(AbortSignal);
    return new Response(
      new ReadableStream({
        async start(controller) {
          controller.enqueue(encoder.encode(reasoning.slice(0, 12)));
          controller.enqueue(encoder.encode(reasoning.slice(12)));
          await new Promise((resolve) => setTimeout(resolve, 60));
          controller.enqueue(encoder.encode(first));
          await new Promise((resolve) => setTimeout(resolve, 60));
          const mid = Math.floor(rest.length / 2);
          controller.enqueue(encoder.encode(rest.slice(0, mid)));
          controller.enqueue(encoder.encode(rest.slice(mid)));
          controller.close();
        },
      }),
      { status: 200, headers: { "content-type": "text/event-stream" } },
    );
  };
  try {
    const started = performance.now();
    const result = await createXaiClient("secret-key").complete({
      model: "grok-4.7",
      messages: [{ role: "user", content: "hi" }],
    });
    const elapsed = performance.now() - started;
    expect(request).toEqual({
      model: "grok-4.7",
      messages: [{ role: "user", content: "hi" }],
      stream: true,
      stream_options: { include_usage: true },
    });
    expect(result.content).toBe("hello");
    expect(result.content).not.toContain("hidden chain");
    expect(result.finishReason).toBe("stop");
    expect(result.usage).toEqual({
      promptTokens: 11,
      completionTokens: 7,
      totalTokens: 18,
      reasoningTokens: 42,
    });
    expect(result.ttftMs).toBeGreaterThanOrEqual(40);
    expect(result.ttftMs).toBeLessThan(elapsed - 30);
  } finally {
    globalThis.fetch = original;
  }
});

test("client leaves usage empty when the stream omits it", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => sse([{ choices: [{ delta: { content: "hello" } }] }, "[DONE]"]);
  try {
    const result = await createXaiClient("secret-key").complete({
      model: "grok-4.7",
      messages: [{ role: "user", content: "hi" }],
    });
    expect(result.content).toBe("hello");
    expect(result.finishReason).toBeNull();
    expect(result.usage).toBeNull();
    expect(result.ttftMs).toBeGreaterThanOrEqual(0);
  } finally {
    globalThis.fetch = original;
  }

  globalThis.fetch = async () =>
    sse([
      {
        choices: [{ delta: { content: "hello" }, finish_reason: "length" }],
        usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 },
      },
      "[DONE]",
    ]);
  try {
    const result = await createXaiClient("secret-key").complete({
      model: "grok-4.7",
      messages: [{ role: "user", content: "hi" }],
    });
    expect(result.finishReason).toBe("length");
    expect(result.usage).toEqual({
      promptTokens: 3,
      completionTokens: 4,
      totalTokens: 7,
      reasoningTokens: null,
    });
  } finally {
    globalThis.fetch = original;
  }
});

function fenced(css: string): string {
  return `\`\`\`css\n${css}\n\`\`\``;
}

function firstTask() {
  const task = loadTasks(root).find((item) => item.task === "dropdown");
  if (!task) throw new Error("missing dropdown task");
  return task;
}

function skillMap(tasks: readonly { skill: string }[]): Map<string, string> {
  return new Map(tasks.map((task) => [task.skill, loadSkill(root, task.skill)]));
}

function comparable(records: TrialRecord[]): unknown[] {
  return records.map((record) => ({ ...record, latencyMs: 0 }));
}

function recordKeys(records: TrialRecord[]): string[] {
  return records.map(
    (record) => `${record.skill}:${record.task}:${record.condition}:${record.trial}`,
  );
}

function expectedKeys(tasks: readonly { skill: string; task: string }[], trials: number): string[] {
  const keys: string[] = [];
  for (const task of tasks) {
    for (const condition of ["baseline", "with-skill"] as const) {
      for (let trial = 1; trial <= trials; trial += 1) {
        keys.push(`${task.skill}:${task.task}:${condition}:${trial}`);
      }
    }
  }
  return keys;
}

async function waitFor(ready: () => boolean): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (!ready()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

function runCli(args: string[], env: Record<string, string>): ReturnType<typeof spawnSync> {
  return spawnSync(
    process.execPath,
    ["--disable-warning=ExperimentalWarning", "--experimental-strip-types", "src/eval.ts", ...args],
    { cwd: root, env: { ...process.env, ...env }, encoding: "utf8" },
  );
}

async function peakInFlight(
  concurrency: number | undefined,
  trials: number,
  failFirst: number,
): Promise<number> {
  const task = firstTask();
  let inFlight = 0;
  let maxInFlight = 0;
  let calls = 0;
  const pending: Array<() => void> = [];
  const client: ChatClient = {
    async complete() {
      calls += 1;
      const fail = calls <= failFirst;
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        await new Promise<void>((resolve) => pending.push(resolve));
      } finally {
        inFlight -= 1;
      }
      if (fail) throw new ApiError(429, "rate", null);
      return completion(fenced(good));
    },
  };

  let settled = false;
  const run = runEval({
    tasks: [task],
    skills: skillMap([task]),
    client,
    model: "stub",
    trials,
    ...(concurrency === undefined ? {} : { concurrency }),
    sleep: async () => {},
    random: () => 0,
  }).finally(() => {
    settled = true;
  });

  const cap = concurrency ?? 6;
  await waitFor(() => inFlight === cap);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(inFlight).toBe(cap);

  while (!settled) {
    expect(inFlight).toBeLessThanOrEqual(cap);
    if (pending.length === 0) {
      await waitFor(() => pending.length > 0 || settled);
      continue;
    }
    pending.shift()?.();
  }

  const records = await run;
  expect(records).toHaveLength(trials * 2);
  expect(records.every((record) => record.error === null)).toBe(true);
  expect(maxInFlight).toBeLessThanOrEqual(cap);
  return maxInFlight;
}

test("in-flight calls stay within the concurrency cap, including retries", async () => {
  expect(await peakInFlight(2, 4, 2)).toBe(2);
});

test("the default concurrency cap is 6", async () => {
  expect(await peakInFlight(undefined, 5, 0)).toBe(6);
});

test("concurrency 1 does not overlap and matches a shuffled parallel run", async () => {
  const tasks = loadTasks(root);
  const skills = skillMap(tasks);
  const trials = 2;
  let active = 0;
  let maxActive = 0;
  const respond = (pause: boolean): ChatClient => ({
    async complete({ messages }) {
      active += 1;
      maxActive = Math.max(maxActive, active);
      if (pause) await Promise.resolve();
      else await new Promise((resolve) => setTimeout(resolve, Math.floor(Math.random() * 30)));
      maxActive = Math.max(maxActive, active);
      active -= 1;
      const withSkill = messages.some((message) => message.role === "system");
      return completion(fenced(withSkill ? good : bad));
    },
  });

  const serial = await runEval({
    tasks,
    skills,
    client: respond(true),
    model: "stub",
    trials,
    concurrency: 1,
  });
  expect(maxActive).toBe(1);

  active = 0;
  const parallel = await runEval({
    tasks,
    skills,
    client: respond(false),
    model: "stub",
    trials,
    concurrency: 5,
  });
  const again = await runEval({
    tasks,
    skills,
    client: respond(false),
    model: "stub",
    trials,
    concurrency: 5,
  });

  expect(recordKeys(serial)).toEqual(expectedKeys(tasks, trials));
  expect(comparable(serial)).toEqual(comparable(parallel));
  expect(comparable(parallel)).toEqual(comparable(again));
  const report = renderReport(summarize(parallel), { model: "stub", trials });
  const dropdown = report.indexOf("| animate | dropdown |");
  const modal = report.indexOf("| animate | modal |");
  const toast = report.indexOf("| animate | toast |");
  expect(dropdown).toBeGreaterThan(-1);
  expect(dropdown).toBeLessThan(modal);
  expect(modal).toBeLessThan(toast);
});

test("reversed completions still write task, condition, trial order", async () => {
  const task = firstTask();
  const resolvers: Array<(finish: number) => void> = [];
  let started = 0;
  const client: ChatClient = {
    complete() {
      started += 1;
      const start = started;
      return new Promise((resolve) => {
        resolvers.push((finish) => {
          resolve(completion(`finish=${finish} start=${start}`));
        });
      });
    },
  };
  const progress: string[] = [];
  const run = runEval({
    tasks: [task],
    skills: skillMap([task]),
    client,
    model: "stub",
    trials: 2,
    concurrency: 4,
    onProgress: (done, total) => {
      progress.push(`${done}/${total} done`);
    },
  });
  await waitFor(() => resolvers.length === 4);
  expect(started).toBe(4);
  let finish = 0;
  for (const resolve of [...resolvers].reverse()) {
    finish += 1;
    resolve(finish);
  }
  const records = await run;
  expect(records.map((record) => `${record.condition}:${record.trial}`)).toEqual([
    "baseline:1",
    "baseline:2",
    "with-skill:1",
    "with-skill:2",
  ]);
  expect(records.map((record) => record.output)).toEqual([
    "finish=4 start=1",
    "finish=2 start=3",
    "finish=3 start=2",
    "finish=1 start=4",
  ]);
  expect(progress).toEqual(["1/4 done", "2/4 done", "3/4 done", "4/4 done"]);
});

test("the queue alternates baseline and with-skill", async () => {
  const tasks = loadTasks(root);
  const started: string[] = [];
  const pending: Array<() => void> = [];
  const client: ChatClient = {
    async complete({ messages }) {
      const user = messages.find((message) => message.role === "user")?.content ?? "";
      const name = tasks.find((task) => task.prompt === user)?.task ?? "unknown";
      const condition = messages.some((message) => message.role === "system")
        ? "with-skill"
        : "baseline";
      started.push(`${name}:${condition}`);
      await new Promise<void>((resolve) => pending.push(resolve));
      return completion(fenced(good));
    },
  };
  const trials = 2;
  const total = tasks.length * 2 * trials;
  let settled = false;
  const run = runEval({
    tasks,
    skills: skillMap(tasks),
    client,
    model: "stub",
    trials,
    concurrency: 4,
  }).finally(() => {
    settled = true;
  });

  while (started.length < total || pending.length > 0) {
    if (pending.length === 0) {
      await waitFor(() => pending.length > 0 || settled);
      if (pending.length === 0) break;
    }
    pending.pop()?.();
    await Promise.resolve();
  }
  await run;

  const expected: string[] = [];
  for (let trial = 0; trial < trials; trial += 1) {
    for (const task of tasks) {
      expected.push(`${task.task}:baseline`, `${task.task}:with-skill`);
    }
  }
  expect(started).toEqual(expected);
  let baseline = 0;
  let withSkill = 0;
  for (const start of started) {
    if (start.endsWith("with-skill")) withSkill += 1;
    else baseline += 1;
    expect(Math.abs(baseline - withSkill)).toBeLessThanOrEqual(1);
  }
});

test("retries 429 and 5xx with backoff, and does not retry other 4xx", async () => {
  const task = firstTask();
  for (const status of [400, 404, 422, 429, 500, 503]) {
    let calls = 0;
    const waits: number[] = [];
    const client: ChatClient = {
      async complete() {
        calls += 1;
        throw new ApiError(status, "no", null);
      },
    };
    const records = await runEval({
      tasks: [task],
      skills: skillMap([task]),
      client,
      model: "stub",
      trials: 1,
      concurrency: 1,
      sleep: async (ms) => {
        waits.push(ms);
      },
      random: () => 0,
    });
    const retryable = status === 429 || status >= 500;
    const perJob = retryable ? [500, 1_000, 2_000] : [];
    expect({
      status,
      calls,
      attempts: records.map((record) => record.attempts),
      waits,
      errors: records.map((record) => record.error),
      passed: records.map((record) => record.passed),
    }).toEqual({
      status,
      calls: retryable ? 8 : 2,
      attempts: retryable ? [4, 4] : [1, 1],
      waits: [...perJob, ...perJob],
      errors: [`xAI API request failed (${status}): no`, `xAI API request failed (${status}): no`],
      passed: [false, false],
    });
  }
});

test("Retry-After replaces backoff, and a later 400 stops the retry", async () => {
  const task = firstTask();
  let baselineCalls = 0;
  const waits: number[] = [];
  const client: ChatClient = {
    async complete({ messages }) {
      if (messages.some((message) => message.role === "system")) return completion(fenced(good));
      baselineCalls += 1;
      if (baselineCalls === 1) throw new ApiError(429, "slow", 4_200);
      if (baselineCalls === 2) throw new ApiError(503, "down", null);
      if (baselineCalls === 3) return completion(fenced(bad));
      throw new ApiError(400, "bad request", null);
    },
  };
  const records = await runEval({
    tasks: [task],
    skills: skillMap([task]),
    client,
    model: "stub",
    trials: 1,
    concurrency: 1,
    sleep: async (ms) => {
      waits.push(ms);
    },
    random: () => 0,
  });
  expect(waits).toEqual([4_200, 1_000]);
  expect(records.map((record) => [record.condition, record.attempts, record.error])).toEqual([
    ["baseline", 3, null],
    ["with-skill", 1, null],
  ]);
  expect(records[0]?.passed).toBe(false);
  expect(records[1]?.passed).toBe(true);

  baselineCalls = 0;
  waits.length = 0;
  const stopped = await runEval({
    tasks: [task],
    skills: skillMap([task]),
    client: {
      async complete({ messages }) {
        if (messages.some((message) => message.role === "system")) return completion(fenced(good));
        baselineCalls += 1;
        if (baselineCalls === 1) throw new ApiError(429, "slow", 15);
        throw new ApiError(400, "bad request", null);
      },
    },
    model: "stub",
    trials: 1,
    concurrency: 1,
    sleep: async (ms) => {
      waits.push(ms);
    },
    random: () => 1,
  });
  expect(waits).toEqual([15]);
  expect(stopped[0]?.attempts).toBe(2);
  expect(stopped[0]?.error).toBe("xAI API request failed (400): bad request");
  expect(stopped[1]?.attempts).toBe(1);
  expect(stopped[1]?.error).toBeNull();
  expect(stopped[1]?.passed).toBe(true);
});

test("backoff jitters between half and the full delay, then caps at 30s", async () => {
  const task = firstTask();
  const draws = [0, 1, 0, 1, 0, 1];
  const waits: number[] = [];
  let calls = 0;
  await runEval({
    tasks: [task],
    skills: skillMap([task]),
    client: {
      async complete() {
        calls += 1;
        throw new ApiError(500, "down", null);
      },
    },
    model: "stub",
    trials: 1,
    concurrency: 1,
    sleep: async (ms) => {
      waits.push(ms);
    },
    random: () => draws.shift() ?? 0,
  });
  expect(calls).toBe(8);
  expect(waits).toEqual([500, 2_000, 2_000, 1_000, 1_000, 4_000]);

  const capped: number[] = [];
  await runEval({
    tasks: [task],
    skills: skillMap([task]),
    client: {
      async complete() {
        throw new ApiError(500, "down", null);
      },
    },
    model: "stub",
    trials: 1,
    concurrency: 1,
    maxAttempts: 7,
    sleep: async (ms) => {
      capped.push(ms);
    },
    random: () => 0,
  });
  expect(capped).toEqual([
    500, 1_000, 2_000, 4_000, 8_000, 15_000, 500, 1_000, 2_000, 4_000, 8_000, 15_000,
  ]);
});

test("retries a transport error, and does not retry a timeout or other failures", async () => {
  const task = firstTask();
  const cases: Array<{ error: Error; retryable: boolean }> = [
    { error: new TypeError("fetch failed"), retryable: true },
    { error: new Error("fetch failed", { cause: new TypeError("fetch failed") }), retryable: true },
    {
      error: new DOMException("The operation was aborted due to timeout", "TimeoutError"),
      retryable: false,
    },
    {
      error: new Error("The operation was aborted due to timeout", {
        cause: new DOMException("The operation was aborted due to timeout", "TimeoutError"),
      }),
      retryable: false,
    },
    {
      error: new TypeError("fetch failed", {
        cause: new DOMException("The operation was aborted due to timeout", "TimeoutError"),
      }),
      retryable: false,
    },
    { error: new Error("fetch failed"), retryable: false },
    { error: new ApiError(400, "no", null), retryable: false },
  ];
  for (const { error, retryable } of cases) {
    let calls = 0;
    const waits: number[] = [];
    const records = await runEval({
      tasks: [task],
      skills: skillMap([task]),
      client: {
        async complete() {
          calls += 1;
          throw error;
        },
      },
      model: "stub",
      trials: 1,
      concurrency: 1,
      sleep: async (ms) => {
        waits.push(ms);
      },
      random: () => 0,
    });
    const perJob = retryable ? [500, 1_000, 2_000] : [];
    expect({
      message: error.message,
      calls,
      attempts: records.map((record) => record.attempts),
      waits,
      passed: records.map((record) => record.passed),
    }).toEqual({
      message: error.message,
      calls: retryable ? 8 : 2,
      attempts: retryable ? [4, 4] : [1, 1],
      waits: [...perJob, ...perJob],
      passed: [false, false],
    });
  }
});

test("a plain error is recorded once and the other trials still run", async () => {
  const task = firstTask();
  let calls = 0;
  const records = await runEval({
    tasks: [task],
    skills: skillMap([task]),
    client: {
      async complete() {
        calls += 1;
        throw new Error("status 500");
      },
    },
    model: "stub",
    trials: 1,
    concurrency: 2,
  });
  expect(calls).toBe(2);
  expect(records.map((record) => record.attempts)).toEqual([1, 1]);
  expect(records.every((record) => record.error === "status 500" && !record.passed)).toBe(true);
});

test("the xAI client keeps status and Retry-After and redacts the key", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response("denied secret-key", { status: 429, headers: { "retry-after": "2" } });
  try {
    await expect(
      createXaiClient("secret-key").complete({
        model: "grok-4.7",
        messages: [{ role: "user", content: "hi" }],
      }),
    ).rejects.toMatchObject({
      name: "ApiError",
      status: 429,
      retryAfterMs: 2_000,
      message: "xAI API request failed (429): denied [redacted]",
    });
  } finally {
    globalThis.fetch = original;
  }
});

test("the xAI client reads an HTTP-date Retry-After and ignores a bad one", async () => {
  const original = globalThis.fetch;
  const when = Date.now() + 5_000;
  globalThis.fetch = async () =>
    new Response("later", {
      status: 503,
      headers: { "retry-after": new Date(when).toUTCString() },
    });
  try {
    const error = await createXaiClient("k")
      .complete({
        model: "grok-4.7",
        messages: [{ role: "user", content: "hi" }],
      })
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
  } finally {
    globalThis.fetch = original;
  }

  globalThis.fetch = async () =>
    new Response("nope", { status: 500, headers: { "retry-after": "soon" } });
  try {
    const error = await createXaiClient("k")
      .complete({
        model: "grok-4.7",
        messages: [{ role: "user", content: "hi" }],
      })
      .then(
        () => {
          throw new Error("expected a failure");
        },
        (caught: unknown) => caught,
      );
    expect(error).toBeInstanceOf(ApiError);
    if (!(error instanceof ApiError)) throw new Error("expected ApiError");
    expect(error.retryAfterMs).toBeNull();
  } finally {
    globalThis.fetch = original;
  }
});

test("runner retries 429 and 503 from the xAI client and skips 400", async () => {
  const original = globalThis.fetch;
  const task = firstTask();
  const waits: number[] = [];
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    if (calls === 1)
      return new Response("slow secret-key", { status: 429, headers: { "retry-after": "0" } });
    if (calls === 2) return new Response("down", { status: 503 });
    return sse([
      {
        choices: [{ finish_reason: "stop", delta: { content: fenced(good) } }],
        usage: {
          prompt_tokens: 1,
          completion_tokens: 1,
          total_tokens: 2,
          completion_tokens_details: { reasoning_tokens: 9 },
        },
      },
      "[DONE]",
    ]);
  };
  try {
    const records = await runEval({
      tasks: [task],
      skills: skillMap([task]),
      client: createXaiClient("secret-key"),
      model: "grok-4.7",
      trials: 1,
      concurrency: 1,
      sleep: async (ms) => {
        waits.push(ms);
      },
      random: () => 0,
    });
    expect(calls).toBe(4);
    expect(waits).toEqual([0, 1_000]);
    expect(records.map((record) => record.attempts)).toEqual([3, 1]);
    expect(records[0]?.error).toBeNull();
    expect(records[0]?.passed).toBe(true);
    expect(records[0]?.usage?.reasoningTokens).toBe(9);
    expect(records[0]?.ttftMs).toBeGreaterThanOrEqual(0);
    expect(JSON.stringify(records)).not.toContain("secret-key");
  } finally {
    globalThis.fetch = original;
  }

  calls = 0;
  waits.length = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return new Response("bad secret-key", { status: 400 });
  };
  try {
    const records = await runEval({
      tasks: [task],
      skills: skillMap([task]),
      client: createXaiClient("secret-key"),
      model: "grok-4.7",
      trials: 1,
      concurrency: 1,
      sleep: async (ms) => {
        waits.push(ms);
      },
    });
    expect(calls).toBe(2);
    expect(waits).toEqual([]);
    expect(records.map((record) => record.attempts)).toEqual([1, 1]);
    expect(records[0]?.error).toBe("xAI API request failed (400): bad [redacted]");
    expect(records[1]?.passed).toBe(false);
    expect(JSON.stringify(records)).not.toContain("secret-key");
  } finally {
    globalThis.fetch = original;
  }
});

test("runEval rejects a concurrency below 1", async () => {
  const task = firstTask();
  await expect(
    runEval({
      tasks: [task],
      skills: skillMap([task]),
      client: {
        async complete() {
          return completion("x");
        },
      },
      model: "stub",
      trials: 1,
      concurrency: 0,
    }),
  ).rejects.toThrow(/concurrency must be a positive integer/);
});

test("eval rejects a bad --concurrency before it touches the key", () => {
  const missing = runCli(["--concurrency"], { XAI_API_KEY: "secret-key" });
  expect(missing.status).toBe(1);
  expect(missing.stderr).toContain("Missing value for --concurrency");
  expect(missing.stderr).not.toContain("secret-key");

  const zero = runCli(["--concurrency", "0"], { XAI_API_KEY: "secret-key" });
  expect(zero.status).toBe(1);
  expect(zero.stderr).toContain("--concurrency must be a positive integer");
  expect(zero.stderr).not.toContain("secret-key");

  const fromEnv = runCli([], { XAI_API_KEY: "secret-key", EVAL_CONCURRENCY: "-3" });
  expect(fromEnv.status).toBe(1);
  expect(fromEnv.stderr).toContain("--concurrency must be a positive integer");
  expect(fromEnv.stderr).not.toContain("secret-key");

  const flagWins = runCli(["--concurrency", "1"], { XAI_API_KEY: "", EVAL_CONCURRENCY: "nope" });
  expect(flagWins.status).toBe(1);
  expect(flagWins.stderr).toContain("Missing XAI_API_KEY");
  expect(flagWins.stderr).not.toContain("positive integer");
});

test("eval rejects a bad --timeout before it touches the key", () => {
  const missing = runCli(["--timeout"], { XAI_API_KEY: "secret-key" });
  expect(missing.status).toBe(1);
  expect(missing.stderr).toContain("Missing value for --timeout");
  expect(missing.stderr).not.toContain("secret-key");

  const zero = runCli(["--timeout", "0"], { XAI_API_KEY: "secret-key" });
  expect(zero.status).toBe(1);
  expect(zero.stderr).toContain("--timeout must be a positive integer");
  expect(zero.stderr).not.toContain("secret-key");

  const fromEnv = runCli([], { XAI_API_KEY: "secret-key", EVAL_TIMEOUT_MS: "-3" });
  expect(fromEnv.status).toBe(1);
  expect(fromEnv.stderr).toContain("--timeout must be a positive integer");
  expect(fromEnv.stderr).not.toContain("secret-key");

  const flagWins = runCli(["--timeout", "1000"], { XAI_API_KEY: "", EVAL_TIMEOUT_MS: "nope" });
  expect(flagWins.status).toBe(1);
  expect(flagWins.stderr).toContain("Missing XAI_API_KEY");
  expect(flagWins.stderr).not.toContain("positive integer");
});

test("client redacts the api key from a failed request and keeps the cause", async () => {
  const original = globalThis.fetch;
  const cause = new Error("network down secret-key");
  globalThis.fetch = async () => {
    throw cause;
  };
  try {
    const error = await createXaiClient("secret-key")
      .complete({
        model: "grok-4.7",
        messages: [{ role: "user", content: "hi" }],
      })
      .then(
        () => {
          throw new Error("expected a failure");
        },
        (caught: unknown) => caught,
      );
    expect(error).toBeInstanceOf(Error);
    if (!(error instanceof Error)) throw new Error("expected Error");
    expect(error.message).toBe("network down [redacted]");
    expect(error.cause).toBe(cause);
  } finally {
    globalThis.fetch = original;
  }
});

test("runner retries fetch failures from the xAI client", async () => {
  const original = globalThis.fetch;
  const task = firstTask();
  const failure = new TypeError("fetch failed");
  let calls = 0;
  const waits: number[] = [];
  globalThis.fetch = async () => {
    calls += 1;
    throw failure;
  };
  try {
    const records = await runEval({
      tasks: [task],
      skills: skillMap([task]),
      client: createXaiClient("secret-key"),
      model: "grok-4.7",
      trials: 1,
      concurrency: 1,
      sleep: async (ms) => {
        waits.push(ms);
      },
      random: () => 0,
    });
    expect(calls).toBe(8);
    expect(waits).toEqual([500, 1_000, 2_000, 500, 1_000, 2_000]);
    expect(records.map((record) => record.attempts)).toEqual([4, 4]);
    expect(records.map((record) => record.error)).toEqual([failure.message, failure.message]);
    expect(records.every((record) => record.ttftMs === null && !record.passed)).toBe(true);
    expect(JSON.stringify(records)).not.toContain("secret-key");
  } finally {
    globalThis.fetch = original;
  }
});

test("a full-budget timeout is not retried and keeps its cause", async () => {
  const original = globalThis.fetch;
  const task = firstTask();
  let calls = 0;
  const waits: number[] = [];
  globalThis.fetch = (_input, init) => {
    calls += 1;
    return new Promise((_resolve, reject) => {
      const signal = init?.signal;
      if (!signal) {
        reject(new Error("missing abort signal"));
        return;
      }
      const fail = () => {
        reject(new TypeError("fetch failed", { cause: signal.reason }));
      };
      if (signal.aborted) fail();
      else signal.addEventListener("abort", fail, { once: true });
    });
  };
  try {
    const thrown = await createXaiClient("secret-key", { timeoutMs: 20 })
      .complete({ model: "grok-4.7", messages: [{ role: "user", content: "hi" }] })
      .then(
        () => {
          throw new Error("expected a timeout");
        },
        (caught: unknown) => caught,
      );
    expect(thrown).toBeInstanceOf(TimeoutError);
    if (!(thrown instanceof TimeoutError)) throw new Error("expected TimeoutError");
    expect(thrown.message).toBe("xAI request timed out after 20ms");
    expect(thrown.cause).toBeInstanceOf(TypeError);
    if (!(thrown.cause instanceof TypeError)) throw new Error("expected fetch failure");
    expect(thrown.cause.message).toBe("fetch failed");
    expect(thrown.cause.cause).toMatchObject({ name: "TimeoutError" });

    calls = 0;
    const records = await runEval({
      tasks: [task],
      skills: skillMap([task]),
      client: createXaiClient("secret-key", { timeoutMs: 20 }),
      model: "grok-4.7",
      trials: 1,
      concurrency: 1,
      sleep: async (ms) => {
        waits.push(ms);
      },
      random: () => 0,
    });
    expect(calls).toBe(2);
    expect(waits).toEqual([]);
    expect(records.map((record) => record.attempts)).toEqual([1, 1]);
    expect(records.map((record) => record.error)).toEqual([
      "xAI request timed out after 20ms",
      "xAI request timed out after 20ms",
    ]);
    expect(records.every((record) => record.ttftMs === null && !record.passed)).toBe(true);
    expect(JSON.stringify(records)).not.toContain("secret-key");
  } finally {
    globalThis.fetch = original;
  }
});

test("a mid-stream error is retried like a transport error", async () => {
  const original = globalThis.fetch;
  const task = firstTask();
  const cases: Array<{ body: () => Response; message: string }> = [
    {
      body: () =>
        sse([
          { choices: [{ delta: { content: "partial" } }] },
          { error: { message: "overloaded secret-key" } },
        ]),
      message: "xAI API stream error: overloaded [redacted]",
    },
    {
      body: () =>
        new Response('event: error\ndata: {"message":"unavailable"}\n\n', {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        }),
      message: "xAI API stream error: unavailable",
    },
  ];
  try {
    for (const { body, message } of cases) {
      let calls = 0;
      const waits: number[] = [];
      globalThis.fetch = async () => {
        calls += 1;
        return body();
      };
      const records = await runEval({
        tasks: [task],
        skills: skillMap([task]),
        client: createXaiClient("secret-key"),
        model: "grok-4.7",
        trials: 1,
        concurrency: 1,
        sleep: async (ms) => {
          waits.push(ms);
        },
        random: () => 0,
      });
      expect({
        message,
        calls,
        waits,
        attempts: records.map((record) => record.attempts),
      }).toEqual({
        message,
        calls: 8,
        waits: [500, 1_000, 2_000, 500, 1_000, 2_000],
        attempts: [4, 4],
      });
      expect(records.map((record) => record.error)).toEqual([message, message]);
      expect(records.every((record) => record.output === "" && !record.passed)).toBe(true);
      expect(JSON.stringify(records)).not.toContain("secret-key");
      expect(JSON.stringify(records)).not.toContain("partial");
    }
  } finally {
    globalThis.fetch = original;
  }
});

test("a stream with no choices is an error and is not retried", async () => {
  const original = globalThis.fetch;
  const task = firstTask();
  const bodies = [
    () => sse(["[DONE]"]),
    () =>
      sse([
        {
          choices: [],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        },
        "[DONE]",
      ]),
  ];
  try {
    for (const body of bodies) {
      let calls = 0;
      const waits: number[] = [];
      globalThis.fetch = async () => {
        calls += 1;
        return body();
      };
      const records = await runEval({
        tasks: [task],
        skills: skillMap([task]),
        client: createXaiClient("secret-key"),
        model: "grok-4.7",
        trials: 1,
        concurrency: 1,
        sleep: async (ms) => {
          waits.push(ms);
        },
        random: () => 0,
      });
      expect(calls).toBe(2);
      expect(waits).toEqual([]);
      expect(records.map((record) => record.attempts)).toEqual([1, 1]);
      expect(records.map((record) => record.error)).toEqual([
        "xAI API returned no completion",
        "xAI API returned no completion",
      ]);
      expect(records.every((record) => record.output === "" && !record.passed)).toBe(true);
    }
  } finally {
    globalThis.fetch = original;
  }
});
