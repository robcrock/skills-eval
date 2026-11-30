import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "vite-plus/test";
import type { ChatClient, Completion } from "../src/client.ts";
import { applicableGraders, loadTasks, type LoadedTask } from "../src/load.ts";
import { renderReport, summarize } from "../src/report.ts";
import { runEval } from "../src/run.ts";
import { taskSchema } from "../src/schema.ts";

const root = resolve(import.meta.dirname, "..");

function completion(content: string): Completion {
  return {
    content,
    finishReason: "stop",
    usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2, reasoningTokens: null },
    ttftMs: null,
  };
}

test("task schema defaults should_trigger and rejects unknown graders", () => {
  const parsed = taskSchema.parse({ prompt: "Open the menu.", graders: ["no-ease-in"] });
  expect(parsed.should_trigger).toBe(true);
  expect(parsed.expected_checks).toBeUndefined();

  const explicit = taskSchema.parse({
    prompt: "Open the menu.",
    graders: ["no-ease-in"],
    should_trigger: false,
    expected_checks: ["no-ease-in"],
  });
  expect(explicit.should_trigger).toBe(false);
  expect(explicit.expected_checks).toEqual(["no-ease-in"]);

  const unknownCheck = taskSchema.safeParse({
    prompt: "Open the menu.",
    graders: ["no-ease-in"],
    expected_checks: ["not-a-grader"],
  });
  expect(unknownCheck.success).toBe(false);
  if (!unknownCheck.success) {
    expect(unknownCheck.error.issues.map((issue) => issue.message).join("; ")).toContain(
      "unknown grader not-a-grader",
    );
  }

  const unknownGrader = taskSchema.safeParse({
    prompt: "Open the menu.",
    graders: ["no-such"],
  });
  expect(unknownGrader.success).toBe(false);
  if (!unknownGrader.success) {
    expect(unknownGrader.error.issues.map((issue) => issue.message).join("; ")).toContain(
      "unknown grader no-such",
    );
  }

  const notListed = taskSchema.safeParse({
    prompt: "Open the menu.",
    graders: ["no-ease-in"],
    expected_checks: ["no-transition-all"],
  });
  expect(notListed.success).toBe(false);
  if (!notListed.success) {
    expect(notListed.error.issues.some((issue) => issue.message.includes("not in graders"))).toBe(
      true,
    );
  }
});

test("loadTasks rejects an unknown expected check", () => {
  const dir = mkdtempSync(join(tmpdir(), "skills-eval-"));
  try {
    const skillDir = join(dir, "tasks", "animate");
    mkdirSync(skillDir, { recursive: true });
    const file = join(skillDir, "bad.yaml");
    writeFileSync(
      file,
      [
        "prompt: Build a widget.",
        "graders:",
        "  - no-ease-in",
        "expected_checks:",
        "  - not-a-grader",
        "",
      ].join("\n"),
    );
    expect(() => loadTasks(dir)).toThrow(/bad\.yaml is invalid: unknown grader not-a-grader/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("bundled animate tasks default the trigger and mark negatives", () => {
  const tasks = loadTasks(root);
  const dropdown = tasks.find((task) => task.task === "dropdown");
  if (!dropdown) throw new Error("missing dropdown");
  expect(dropdown.shouldTrigger).toBe(true);
  expect(dropdown.expectedChecks).toBeUndefined();
  expect(applicableGraders(dropdown)).toEqual(dropdown.graders);

  const negatives = tasks.filter((task) => !task.shouldTrigger);
  expect(negatives.map((task) => task.task)).toEqual([
    "cli",
    "form-validation",
    "grid-layout",
    "icon-button",
    "sortable-table",
  ]);
  for (const task of negatives) {
    expect(task.expectedChecks).toEqual(["no-transition-all"]);
    expect(task.graders).toEqual(["no-transition-all"]);
  }
  for (const task of tasks) {
    expect(task.prompt).not.toMatch(/ease-in|ease-out|cubic-bezier|\bskill\b/i);
  }
});

test("expected_checks exclude graders that do not apply", async () => {
  const task: LoadedTask = {
    skill: "animate",
    task: "partial",
    prompt: "Animate the panel.",
    graders: ["no-ease-in", "enter-ease-out", "no-transition-all"],
    shouldTrigger: true,
    expectedChecks: ["no-transition-all"],
  };
  let calls = 0;
  const client: ChatClient = {
    async complete() {
      calls += 1;
      const css =
        calls <= 2
          ? ".a { transition: opacity 200ms ease-in; }"
          : ".a { transition: all 200ms ease-in; }";
      return completion(`\`\`\`css\n${css}\n\`\`\``);
    },
  };
  const records = await runEval({
    tasks: [task],
    skills: new Map([[task.skill, "skill"]]),
    client,
    model: "stub",
    trials: 2,
    concurrency: 1,
  });
  expect(records.filter((record) => record.passed)).toHaveLength(2);
  expect(records.filter((record) => !record.passed)).toHaveLength(2);
  expect(records.map((record) => record.graders.map((grader) => grader.name))).toEqual([
    ["no-transition-all"],
    ["no-transition-all"],
    ["no-transition-all"],
    ["no-transition-all"],
  ]);

  const report = renderReport(summarize(records), { model: "stub", trials: 2 });
  expect(report).toContain("| animate | partial | 1/2 (50%) | 1/2 (50%) | 0% |");
  expect(report).toContain("| animate | partial | no-transition-all | 1/2 | 1/2 |");
  expect(report).not.toContain("no-ease-in");
  expect(report).not.toContain("enter-ease-out");
});

test("negative tasks report a no-regression verdict", async () => {
  const tasks: LoadedTask[] = [
    {
      skill: "animate",
      task: "cli",
      prompt: "Count the files.",
      graders: ["no-ease-in", "no-transition-all"],
      shouldTrigger: false,
      expectedChecks: ["no-transition-all"],
    },
    {
      skill: "animate",
      task: "grid",
      prompt: "Lay out a grid.",
      graders: ["no-transition-all"],
      shouldTrigger: false,
      expectedChecks: ["no-transition-all"],
    },
  ];
  const client: ChatClient = {
    async complete({ messages }) {
      const user = messages.find((message) => message.role === "user")?.content ?? "";
      const withSkill = messages.some((message) => message.role === "system");
      if (user.startsWith("Count") && withSkill) {
        return completion("```css\n.a { transition: all 200ms ease-in; }\n```");
      }
      return completion("```js\nconsole.log('ok')\n```");
    },
  };
  const records = await runEval({
    tasks,
    skills: new Map([["animate", "skill"]]),
    client,
    model: "stub",
    trials: 1,
    concurrency: 1,
  });
  const report = renderReport(summarize(records), { model: "stub", trials: 1 });
  expect(report).toContain("## Positive\n\nNone.\n\n## Negative");
  expect(report).toContain("| animate | cli | 1/1 (100%) | 0/1 (0%) | regression |");
  expect(report).toContain("| animate | grid | 1/1 (100%) | 1/1 (100%) | no regression |");
  expect(report).toContain("| animate | cli | no-transition-all | 1/1 | 0/1 |");
  expect(report).toContain("| animate | grid | no-transition-all | 1/1 | 1/1 |");
  expect(report).not.toContain("no-ease-in");
});
