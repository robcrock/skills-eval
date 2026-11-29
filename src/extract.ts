/** Fenced code blocks only. Prose around them is not graded. */
export function extractCode(output: string): string {
  const blocks: string[] = [];
  for (const match of output.matchAll(/```[^\n]*\n([\s\S]*?)```/g)) {
    const body = match[1];
    if (body) blocks.push(body.trimEnd());
  }
  return blocks.join("\n\n");
}
