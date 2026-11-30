import { z } from "zod";
import { GRADERS } from "./graders.ts";

export const taskSchema = z
  .object({
    prompt: z.string().min(1),
    graders: z.array(z.string().min(1)).min(1),
    should_trigger: z.boolean().default(true),
    expected_checks: z.array(z.string().min(1)).min(1).optional(),
    maxDurationMs: z.number().positive().optional(),
  })
  .superRefine((task, ctx) => {
    const listed: Array<[string, readonly string[] | undefined]> = [
      ["graders", task.graders],
      ["expected_checks", task.expected_checks],
    ];
    for (const [key, names] of listed) {
      if (!names) continue;
      for (const [index, name] of names.entries()) {
        if (Object.hasOwn(GRADERS, name)) continue;
        ctx.addIssue({
          code: "custom",
          path: [key, index],
          message: `unknown grader ${name}`,
        });
      }
    }
    if (!task.expected_checks) return;
    for (const [index, name] of task.expected_checks.entries()) {
      if (task.graders.includes(name)) continue;
      ctx.addIssue({
        code: "custom",
        path: ["expected_checks", index],
        message: `expected_checks includes ${name}, which is not in graders`,
      });
    }
  });

export type TaskFile = z.infer<typeof taskSchema>;
