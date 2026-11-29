import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { GRADERS } from "./graders.ts";
import { taskSchema } from "./schema.ts";

export type LoadedTask = {
  skill: string;
  task: string;
  prompt: string;
  graders: string[];
  maxDurationMs?: number;
};

function readTask(file: string, skill: string, task: string): LoadedTask {
  const parsed = taskSchema.safeParse(parseYaml(readFileSync(file, "utf8")));
  if (!parsed.success) {
    const detail = parsed.error.issues.map((issue) => issue.message).join("; ");
    throw new Error(`${file} is invalid: ${detail}`);
  }
  for (const name of parsed.data.graders) {
    if (!GRADERS[name]) throw new Error(`${file}: unknown grader ${name}`);
  }
  if (parsed.data.graders.includes("max-duration") && parsed.data.maxDurationMs === undefined) {
    throw new Error(`${file}: max-duration requires maxDurationMs`);
  }
  return { skill, task, ...parsed.data };
}

export function loadTasks(root: string, skillFilter?: string): LoadedTask[] {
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

export function loadSkill(root: string, skill: string): string {
  const file = join(root, "skills", skill, "SKILL.md");
  if (!statSync(file, { throwIfNoEntry: false })?.isFile()) {
    throw new Error(`Missing skill file: skills/${skill}/SKILL.md`);
  }
  return readFileSync(file, "utf8");
}
