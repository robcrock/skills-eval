import type { ChatClient } from "./client.ts";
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
        const output = await options.client.complete({ model: options.model, messages });
        const graders = gradeOutput(task.graders, output, task.maxDurationMs);
        records.push({
          skill: task.skill,
          task: task.task,
          condition,
          trial,
          passed: graders.every((grader) => grader.pass),
          graders,
          output,
        });
      }
    }
  }
  return records;
}
