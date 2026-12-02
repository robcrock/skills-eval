import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { canonicalModel, createClient, DEFAULT_TIMEOUT_MS, requireApiKey } from "./client.ts";
import { loadSkill, loadTasks } from "./load.ts";
import { renderReport, summarize } from "./report.ts";
import { runEval } from "./run.ts";

// Eval run: load a dataset, call the model adapter on each task × condition × trial,
// evaluate with graders, write JSONL + markdown under results/.

const root = resolve(import.meta.dirname, "..");

function loadEnvFile(file: string): void {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    let trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (trimmed.startsWith("export ")) trimmed = trimmed.slice(7).trim();
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return undefined;
  const value = process.argv[index + 1];
  if (!value || value.startsWith("--")) throw new Error(`Missing value for --${name}`);
  return value;
}

function positiveInteger(value: string, flag: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`${flag} must be a positive integer`);
  }
  return parsed;
}

async function main(): Promise<void> {
  loadEnvFile(join(root, ".env"));
  const trials = positiveInteger(arg("trials") ?? "3", "--trials");
  const concurrency = positiveInteger(
    arg("concurrency") ?? process.env.EVAL_CONCURRENCY ?? "6",
    "--concurrency",
  );
  const timeoutMs = positiveInteger(
    arg("timeout") ?? process.env.EVAL_TIMEOUT_MS ?? String(DEFAULT_TIMEOUT_MS),
    "--timeout",
  );
  const requestedModel = arg("model") ?? process.env.XAI_MODEL ?? "grok-4.7";
  const skillFilter = arg("skill");
  requireApiKey();
  const model = canonicalModel(requestedModel);

  const tasks = loadTasks(root, skillFilter);
  const skills = new Map<string, string>();
  for (const task of tasks) {
    if (!skills.has(task.skill)) skills.set(task.skill, loadSkill(root, task.skill));
  }

  const records = await runEval({
    tasks,
    skills,
    client: createClient({ timeoutMs }),
    model,
    trials,
    concurrency,
    onProgress: (done, total) => {
      console.error(`${done}/${total} done`);
    },
  });

  const markdown = renderReport(summarize(records), { model, trials, concurrency, timeoutMs });
  const dir = join(root, "results");
  mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replaceAll(":", "-");
  const base = join(dir, stamp);
  writeFileSync(`${base}.jsonl`, `${records.map((record) => JSON.stringify(record)).join("\n")}\n`);
  writeFileSync(`${base}.md`, markdown);
  console.log(markdown);
  console.error(`Wrote ${base}.md and ${base}.jsonl`);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(message);
  process.exit(1);
});
