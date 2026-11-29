import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, test } from "vite-plus/test";
import { createXaiClient, requireApiKey, type ChatClient, type Completion } from "../src/client.ts";
import { loadSkill, loadTasks } from "../src/load.ts";
import { renderReport, summarize } from "../src/report.ts";
import { runEval } from "../src/run.ts";

const root = resolve(import.meta.dirname, "..");

function completion(content: string): Completion {
  return {
    content,
    finishReason: "stop",
    usage: { promptTokens: 10, completionTokens: 20, totalTokens: 30 },
  };
}

const good = `
.panel {
  transition: transform 200ms cubic-bezier(0.23, 1, 0.32, 1), opacity 200ms cubic-bezier(0.23, 1, 0.32, 1);
  transform: translateY(8px) scale(0.96);
  opacity: 0;
}
.panel[data-open] { transform: none; opacity: 1; }
@media (prefers-reduced-motion: reduce) {
  .panel { transform: none; transition: opacity 200ms cubic-bezier(0.23, 1, 0.32, 1); }
}
`;

const bad = `
.panel { transition: all 800ms ease-in; transform: scale(0); }
@keyframes pop { from { height: 0; } to { height: 40px; } }
`;

test("requireApiKey fails when the key is missing", () => {
  expect(() => requireApiKey({})).toThrow(/Missing XAI_API_KEY/);
});

test("eval exits when XAI_API_KEY is missing", () => {
  const result = spawnSync(
    process.execPath,
    ["--disable-warning=ExperimentalWarning", "--experimental-strip-types", "src/eval.ts"],
    {
      cwd: root,
      env: { ...process.env, XAI_API_KEY: "" },
      encoding: "utf8",
    },
  );
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Missing XAI_API_KEY");
});

test("stubbed client produces a report", async () => {
  const tasks = loadTasks(root);
  expect(tasks.map((task) => task.task)).toEqual(["dropdown", "modal", "toast"]);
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

  const report = renderReport(summarize(records), { model: "stub", trials });
  console.log(`\nSTUB REPORT\n${report}`);
  expect(report).toContain("Model: `stub`");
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
  expect(records[0]?.usage).toEqual({ promptTokens: 10, completionTokens: 20, totalTokens: 30 });
  expect(records[0]?.latencyMs).toBeGreaterThanOrEqual(0);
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
  const task = loadTasks(root)[0];
  if (!task) throw new Error("missing task");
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
  });
  expect(records).toHaveLength(4);
  expect(records[0]?.error).toBe("connection reset");
  expect(records[0]?.passed).toBe(false);
  expect(records[0]?.graders).toEqual([]);
  expect(records[0]?.output).toBe("");
  expect(records[0]?.latencyMs).toBeGreaterThanOrEqual(0);
  expect(records[1]?.error).toBeNull();
  expect(records[1]?.passed).toBe(true);
  const report = renderReport(summarize(records), { model: "stub", trials: 2 });
  expect(report).toContain("| animate | dropdown | 1/2 (50%) | 2/2 (100%) | +50% |");
  expect(report).toContain("| animate | dropdown | baseline | 0 | 1 |");
  expect(report).toContain("| animate | dropdown | enter-ease-out | 1/1 | 2/2 |");
});

test("report counts trials that return no code", async () => {
  const task = loadTasks(root)[0];
  if (!task) throw new Error("missing task");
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

test("client keeps finish reason and token usage", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        choices: [{ finish_reason: "length", message: { content: "hello" } }],
        usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18, extra: true },
      }),
      { status: 200 },
    );
  try {
    const result = await createXaiClient("secret-key").complete({
      model: "grok-4.7",
      messages: [{ role: "user", content: "hi" }],
    });
    expect(result).toEqual({
      content: "hello",
      finishReason: "length",
      usage: { promptTokens: 11, completionTokens: 7, totalTokens: 18 },
    });
  } finally {
    globalThis.fetch = original;
  }
});

test("client leaves usage empty when the response omits it", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ choices: [{ message: { content: "hello" } }] }), { status: 200 });
  try {
    const result = await createXaiClient("secret-key").complete({
      model: "grok-4.7",
      messages: [{ role: "user", content: "hi" }],
    });
    expect(result.finishReason).toBeNull();
    expect(result.usage).toBeNull();
  } finally {
    globalThis.fetch = original;
  }
});

test("client redacts the api key from a failed request", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new Error("network down secret-key");
  };
  try {
    await expect(
      createXaiClient("secret-key").complete({
        model: "grok-4.7",
        messages: [{ role: "user", content: "hi" }],
      }),
    ).rejects.toThrow("network down [redacted]");
  } finally {
    globalThis.fetch = original;
  }
});
