import { setTimeout as delay } from "node:timers/promises";
import {
  ApiError,
  isRequestTimeout,
  StreamError,
  type Adapter,
  type TokenUsage,
} from "./client.ts";
import { evaluate, type Grade } from "./graders.ts";
import { applicableGraders, type LoadedTask } from "./load.ts";

/** Arm of the paired A/B (also called a condition): no skill vs skill as system prompt. */
export type Condition = "baseline" | "with-skill";

/** Alias for Condition when speaking in experiment / harness terms. */
export type Arm = Condition;

/**
 * One sample for a task × arm. Closest to a single-trace row in LLM observability
 * tools (one model span inside). JSONL field names stay `condition` and `trial`.
 */
export type TrialRecord = {
  skill: string;
  task: string;
  condition: Condition;
  trial: number;
  passed: boolean;
  graders: Grade[];
  output: string;
  finishReason: string | null;
  usage: TokenUsage | null;
  latencyMs: number | null;
  ttftMs: number | null;
  attempts: number;
  error: string | null;
  shouldTrigger: boolean;
};

const CONDITIONS: Condition[] = ["baseline", "with-skill"];
const DEFAULT_CONCURRENCY = 6;
const DEFAULT_MAX_ATTEMPTS = 4;
const BACKOFF_BASE_MS = 1_000;
const BACKOFF_CAP_MS = 30_000;

type Job = {
  order: number;
  taskIndex: number;
  conditionIndex: number;
  task: LoadedTask;
  skillText: string;
  condition: Condition;
  trial: number;
};

export async function runEval(options: {
  tasks: LoadedTask[];
  skills: ReadonlyMap<string, string>;
  /** LLM adapter used for every trial. */
  client: Adapter;
  model: string;
  trials: number;
  concurrency?: number;
  maxAttempts?: number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  onProgress?: (done: number, total: number) => void;
}): Promise<TrialRecord[]> {
  const concurrency = options.concurrency ?? DEFAULT_CONCURRENCY;
  const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new Error("concurrency must be a positive integer");
  }
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
    throw new Error("maxAttempts must be a positive integer");
  }
  const sleep = options.sleep ?? delay;
  const random = options.random ?? Math.random;
  const jobs = planJobs(options.tasks, options.skills, options.trials);
  const slots: Array<TrialRecord | undefined> = Array.from({ length: jobs.length });
  let done = 0;

  await runPool(interleaveConditions(jobs), concurrency, async (job) => {
    slots[job.order] = await runTrial(job, {
      client: options.client,
      model: options.model,
      maxAttempts,
      sleep,
      random,
    });
    done += 1;
    options.onProgress?.(done, jobs.length);
  });

  return Array.from(slots, (record) => {
    if (record === undefined) throw new Error("missing trial record");
    return record;
  });
}

function planJobs(tasks: LoadedTask[], skills: ReadonlyMap<string, string>, trials: number): Job[] {
  const jobs: Job[] = [];
  for (const [taskIndex, task] of tasks.entries()) {
    const skillText = skills.get(task.skill);
    if (skillText === undefined) throw new Error(`Missing skill text for ${task.skill}`);
    for (const [conditionIndex, condition] of CONDITIONS.entries()) {
      for (let trial = 1; trial <= trials; trial += 1) {
        jobs.push({
          order: jobs.length,
          taskIndex,
          conditionIndex,
          task,
          skillText,
          condition,
          trial,
        });
      }
    }
  }
  return jobs;
}

// Trial, then task, then condition: baseline and with-skill alternate in the queue.
function interleaveConditions(jobs: readonly Job[]): Job[] {
  return [...jobs].sort(
    (a, b) => a.trial - b.trial || a.taskIndex - b.taskIndex || a.conditionIndex - b.conditionIndex,
  );
}

async function runPool<T>(
  items: readonly T[],
  limit: number,
  task: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  let next = 0;
  const runWorker = async (): Promise<void> => {
    while (next < items.length) {
      const item = items[next];
      next += 1;
      if (item === undefined) continue;
      await task(item);
    }
  };
  const workers = Math.min(limit, items.length);
  await Promise.all(Array.from({ length: workers }, () => runWorker()));
}

async function runTrial(
  job: Job,
  options: {
    client: Adapter;
    model: string;
    maxAttempts: number;
    sleep: (ms: number) => Promise<void>;
    random: () => number;
  },
): Promise<TrialRecord> {
  const messages =
    job.condition === "with-skill"
      ? [
          { role: "system" as const, content: job.skillText },
          { role: "user" as const, content: job.task.prompt },
        ]
      : [{ role: "user" as const, content: job.task.prompt }];
  const names = applicableGraders(job.task);
  const started = performance.now();
  let attempts = 0;

  for (;;) {
    attempts += 1;
    try {
      const completion = await options.client.complete({ model: options.model, messages });
      const graders = evaluate(names, completion.content, job.task.maxDurationMs);
      return trialRecord(job, {
        passed: graders.every((grader) => grader.pass),
        graders,
        output: completion.content,
        finishReason: completion.finishReason,
        usage: completion.usage,
        latencyMs: elapsed(started),
        ttftMs: completion.ttftMs,
        attempts,
        error: null,
      });
    } catch (error: unknown) {
      if (attempts < options.maxAttempts && isRetryable(error)) {
        await options.sleep(retryDelayMs(attempts, error, options.random));
        continue;
      }
      return trialRecord(job, {
        passed: false,
        graders: names.map((name) => ({
          name,
          pass: false,
          reason: "request failed",
        })),
        output: "",
        finishReason: null,
        usage: null,
        latencyMs: elapsed(started),
        ttftMs: null,
        attempts,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

function trialRecord(
  job: Job,
  fields: {
    passed: boolean;
    graders: Grade[];
    output: string;
    finishReason: string | null;
    usage: TokenUsage | null;
    latencyMs: number;
    ttftMs: number | null;
    attempts: number;
    error: string | null;
  },
): TrialRecord {
  return {
    skill: job.task.skill,
    task: job.task.task,
    condition: job.condition,
    trial: job.trial,
    shouldTrigger: job.task.shouldTrigger,
    ...fields,
  };
}

function isRetryable(error: unknown): boolean {
  // A timeout already used the whole budget. Node fetch reports it as
  // TypeError("fetch failed") with a TimeoutError cause, so check it first.
  if (isRequestTimeout(error)) return false;
  if (error instanceof StreamError) return true;
  if (error instanceof ApiError) {
    return error.status === 429 || (error.status >= 500 && error.status <= 599);
  }
  return isTransportFailure(error);
}

// Node fetch rejects a dropped connection as TypeError("fetch failed").
// The client keeps that error as cause.
function isTransportFailure(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (typeof current === "object" && current !== null && !seen.has(current)) {
    seen.add(current);
    if (isFetchFailure(current)) return true;
    current = "cause" in current ? current.cause : undefined;
  }
  return false;
}

function isFetchFailure(error: object): boolean {
  return error instanceof TypeError && error.message === "fetch failed";
}

function retryDelayMs(attempt: number, error: unknown, random: () => number): number {
  if (error instanceof ApiError && error.retryAfterMs !== null) return error.retryAfterMs;
  const exponential = Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** (attempt - 1));
  const half = exponential / 2;
  return Math.round(half + random() * half);
}

function elapsed(started: number): number {
  return Math.round(performance.now() - started);
}
