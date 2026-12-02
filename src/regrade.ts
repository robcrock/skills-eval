import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { evaluate, type Grade } from "./graders.ts";
import { applicableGraders, loadTasks, trialCondition } from "./load.ts";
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
  const row = readTrial(raw);
  if (!row) throw new Error(`${file}:${index + 1} is not a trial record`);
  const task = tasks.get(`${row.skill}/${row.task}`);
  if (!task) throw new Error(`${file}:${index + 1} has no task ${row.skill}/${row.task}`);

  const error = typeof row.error === "string" && row.error ? row.error : null;
  const attempts =
    typeof row.attempts === "number" && Number.isInteger(row.attempts) && row.attempts >= 1
      ? row.attempts
      : 1;
  const names = applicableGraders(task);
  let graders: Grade[];
  let passed: boolean;
  if (error) {
    graders = names.map((name) => ({ name, pass: false, reason: "request failed" }));
    passed = false;
  } else {
    graders = evaluate(names, row.output, task.maxDurationMs);
    passed = graders.every((grader) => grader.pass);
    if (Boolean(row.passed) !== passed) {
      const before = row.passed ? "pass" : "fail";
      const after = passed ? "pass" : "fail";
      console.error(
        `${row.skill}/${row.task} ${row.condition} trial ${row.trial}: ${before} -> ${after}`,
      );
    }
  }
  records.push({
    skill: row.skill,
    task: row.task,
    condition: row.condition,
    trial: row.trial,
    passed,
    graders,
    output: row.output,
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

function readTrial(value: unknown): Raw | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  const condition = trialCondition(record);
  if (
    typeof record.skill !== "string" ||
    typeof record.task !== "string" ||
    condition === undefined ||
    typeof record.trial !== "number" ||
    typeof record.output !== "string"
  ) {
    return undefined;
  }
  return {
    skill: record.skill,
    task: record.task,
    condition,
    trial: record.trial,
    passed: record.passed as boolean | undefined,
    output: record.output,
    error: record.error,
    attempts: record.attempts,
  };
}
