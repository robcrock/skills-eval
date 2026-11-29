import { z } from "zod";

export const taskSchema = z.object({
  prompt: z.string().min(1),
  graders: z.array(z.string().min(1)).min(1),
  maxDurationMs: z.number().positive().optional(),
});

export type TaskFile = z.infer<typeof taskSchema>;
