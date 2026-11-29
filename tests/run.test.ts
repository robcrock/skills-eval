import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { expect, test } from "vite-plus/test";
import { requireApiKey, type ChatClient } from "../src/client.ts";
import { loadSkill, loadTasks } from "../src/load.ts";
import { renderReport, summarize } from "../src/report.ts";
import { runEval } from "../src/run.ts";

const root = resolve(import.meta.dirname, "..");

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
        return `Implementation:\n\n\`\`\`css\n${good}\n\`\`\``;
      }
      expect(messages).toHaveLength(1);
      seen.push(`baseline:${user?.content}`);
      return `Implementation:\n\n\`\`\`css\n${bad}\n\`\`\``;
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
  for (const task of ["dropdown", "modal", "toast"]) {
    expect(report).toContain(`| animate | ${task} | 0/2 (0%) | 2/2 (100%) | +100% |`);
  }
  expect(
    records.filter((record) => record.condition === "baseline").every((record) => !record.passed),
  ).toBe(true);
  expect(
    records.filter((record) => record.condition === "with-skill").every((record) => record.passed),
  ).toBe(true);
});
