import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { gradeOutput, type Grade } from "./graders.ts";
import { applicableGraders, loadTasks } from "./load.ts";
import { renderReport, summarize } from "./report.ts";
import type { Condition, TrialRecord } from "./run.ts";

const root = resolve(import.meta.dirname, "..");

const file = process.argv[2];
if (!file) {
  console.error("Usage: vp run regrade <results.jsonl>");
  process.exit(1);
}

const tasks = new Map(loadTasks(root).map((task) => [`${task.skill}/${task.task}`, task]));
const records: TrialRecord[] = [];

for (const [index, line] of readFileSync(file, "utf8").split("\n").entries()) {
  if (!line.trim()) continue;
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    throw new Error(`${file}:${index + 1} is not JSON`);
  }
  if (!isRaw(raw)) throw new Error(`${file}:${index + 1} is not a trial record`);
  const task = tasks.get(`${raw.skill}/${raw.task}`);
  if (!task) throw new Error(`${file}:${index + 1} has no task ${raw.skill}/${raw.task}`);

  const error = typeof raw.error === "string" && raw.error ? raw.error : null;
  const attempts =
    typeof raw.attempts === "number" && Number.isInteger(raw.attempts) && raw.attempts >= 1
      ? raw.attempts
      : 1;
  const names = applicableGraders(task);
  let graders: Grade[];
  let passed: boolean;
  if (error) {
    graders = names.map((name) => ({ name, pass: false, reason: "request failed" }));
    passed = false;
  } else {
    graders = gradeOutput(names, raw.output, task.maxDurationMs);
    passed = graders.every((grader) => grader.pass);
    if (Boolean(raw.passed) !== passed) {
      const before = raw.passed ? "pass" : "fail";
      const after = passed ? "pass" : "fail";
      console.error(
        `${raw.skill}/${raw.task} ${raw.condition} trial ${raw.trial}: ${before} -> ${after}`,
      );
    }
  }
  records.push({
    skill: raw.skill,
    task: raw.task,
    condition: raw.condition,
    trial: raw.trial,
    passed,
    graders,
    output: raw.output,
    finishReason: null,
    usage: null,
    latencyMs: null,
    ttftMs: null,
    attempts,
    error,
    shouldTrigger: task.shouldTrigger,
  });
}

const trials = records.reduce((max, record) => Math.max(max, record.trial), 0);
console.log(renderReport(summarize(records), { model: "regrade", trials }));

type Raw = {
  skill: string;
  task: string;
  condition: Condition;
  trial: number;
  passed?: boolean;
  output: string;
  error?: unknown;
  attempts?: unknown;
};

function isRaw(value: unknown): value is Raw {
  if (typeof value !== "object" || value === null) return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row.skill === "string" &&
    typeof row.task === "string" &&
    (row.condition === "baseline" || row.condition === "with-skill") &&
    typeof row.trial === "number" &&
    typeof row.output === "string"
  );
}
