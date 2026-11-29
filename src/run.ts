import type { ChatClient, TokenUsage } from "./client.ts";
import { gradeOutput, type Grade } from "./graders.ts";
import type { LoadedTask } from "./load.ts";

export type Condition = "baseline" | "with-skill";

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
  error: string | null;
};

const CONDITIONS: Condition[] = ["baseline", "with-skill"];

export async function runEval(options: {
  tasks: LoadedTask[];
  skills: ReadonlyMap<string, string>;
  client: ChatClient;
  model: string;
  trials: number;
  onTrial?: (info: { skill: string; task: string; condition: Condition; trial: number }) => void;
}): Promise<TrialRecord[]> {
  const records: TrialRecord[] = [];
  for (const task of options.tasks) {
    const skill = options.skills.get(task.skill);
    if (skill === undefined) throw new Error(`Missing skill text for ${task.skill}`);
    for (const condition of CONDITIONS) {
      for (let trial = 1; trial <= options.trials; trial++) {
        options.onTrial?.({ skill: task.skill, task: task.task, condition, trial });
        const messages =
          condition === "with-skill"
            ? [
                { role: "system" as const, content: skill },
                { role: "user" as const, content: task.prompt },
              ]
            : [{ role: "user" as const, content: task.prompt }];
        const started = performance.now();
        try {
          const completion = await options.client.complete({ model: options.model, messages });
          const latencyMs = Math.round(performance.now() - started);
          const graders = gradeOutput(task.graders, completion.content, task.maxDurationMs);
          records.push({
            skill: task.skill,
            task: task.task,
            condition,
            trial,
            passed: graders.every((grader) => grader.pass),
            graders,
            output: completion.content,
            finishReason: completion.finishReason,
            usage: completion.usage,
            latencyMs,
            error: null,
          });
        } catch (error: unknown) {
          const message = error instanceof Error ? error.message : String(error);
          records.push({
            skill: task.skill,
            task: task.task,
            condition,
            trial,
            passed: false,
            graders: [],
            output: "",
            finishReason: null,
            usage: null,
            latencyMs: Math.round(performance.now() - started),
            error: message,
          });
        }
      }
    }
  }
  return records;
}
