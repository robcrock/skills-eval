import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { taskSchema } from "./schema.ts";

/** One task in a dataset: prompt plus the graders that score the reply. */
export type LoadedTask = {
  skill: string;
  task: string;
  prompt: string;
  graders: string[];
  shouldTrigger: boolean;
  expectedChecks?: string[];
  maxDurationMs?: number;
};

/** The set of tasks under `tasks/` (or one skill). */
export type Dataset = LoadedTask[];

/** Graders that count for this task. Omitting expectedChecks scores every grader. */
export function applicableGraders(task: Pick<LoadedTask, "graders" | "expectedChecks">): string[] {
  const expected = task.expectedChecks;
  if (!expected) return task.graders;
  return task.graders.filter((name) => expected.includes(name));
}

function readTask(file: string, skill: string, task: string): LoadedTask {
  const parsed = taskSchema.safeParse(parseYaml(readFileSync(file, "utf8")));
  if (!parsed.success) {
    const detail = parsed.error.issues.map((issue) => issue.message).join("; ");
    throw new Error(`${file} is invalid: ${detail}`);
  }
  const data = parsed.data;
  if (data.graders.includes("max-duration") && data.maxDurationMs === undefined) {
    throw new Error(`${file}: max-duration requires maxDurationMs`);
  }
  return {
    skill,
    task,
    prompt: data.prompt,
    graders: data.graders,
    shouldTrigger: data.should_trigger,
    expectedChecks: data.expected_checks,
    maxDurationMs: data.maxDurationMs,
  };
}

/** Load a dataset from `tasks/`, optionally limited to one skill directory. */
export function loadTasks(root: string, skillFilter?: string): Dataset {
  const tasksRoot = join(root, "tasks");
  let skills: string[];
  if (skillFilter) {
    const dir = join(tasksRoot, skillFilter);
    if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error(`No tasks for skill ${skillFilter}`);
    }
    skills = [skillFilter];
  } else {
    skills = readdirSync(tasksRoot).sort();
  }

  const tasks: LoadedTask[] = [];
  for (const skill of skills) {
    const dir = join(tasksRoot, skill);
    if (!statSync(dir).isDirectory()) continue;
    for (const file of readdirSync(dir)
      .filter((name) => name.endsWith(".yaml"))
      .sort()) {
      tasks.push(readTask(join(dir, file), skill, file.replace(/\.yaml$/, "")));
    }
  }
  if (tasks.length === 0) throw new Error("No tasks found");
  return tasks;
}

function referencedMarkdown(skillText: string, dir: string): string[] {
  const names = new Set<string>();
  for (const match of skillText.matchAll(/(?:^|[\s(/])([\w.-]+\.md)\b/g)) {
    const name = match[1];
    if (!name || name === "SKILL.md" || name === "NOTICE.md") continue;
    if (statSync(join(dir, name), { throwIfNoEntry: false })?.isFile()) names.add(name);
  }
  return [...names].sort();
}

export function loadSkill(root: string, skill: string): string {
  const dir = join(root, "skills", skill);
  const file = join(dir, "SKILL.md");
  if (!statSync(file, { throwIfNoEntry: false })?.isFile()) {
    throw new Error(`Missing skill file: skills/${skill}/SKILL.md`);
  }
  const text = readFileSync(file, "utf8");
  const extras = referencedMarkdown(text, dir);
  if (extras.length === 0) return text;
  let prompt = text.endsWith("\n") ? text : `${text}\n`;
  for (const name of extras) {
    const body = readFileSync(join(dir, name), "utf8");
    prompt += `\n# File: ${name}\n\n${body.endsWith("\n") ? body : `${body}\n`}`;
  }
  return prompt;
}

/**
 * Condition on a saved trial row.
 * Result JSONL uses `condition`. A row that still stores that value as `arm`
 * is accepted here and mapped to `condition`. `condition` wins when both are set.
 */
export function trialCondition(row: object): "baseline" | "with-skill" | undefined {
  const record = row as { condition?: unknown; arm?: unknown };
  const value = record.condition ?? record.arm;
  if (value === "baseline" || value === "with-skill") return value;
  return undefined;
}
