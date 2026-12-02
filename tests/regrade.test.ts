import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "vite-plus/test";
import { trialCondition } from "../src/load.ts";

const root = resolve(import.meta.dirname, "..");

test("trialCondition reads condition and maps a legacy arm field", () => {
  expect(trialCondition({ condition: "baseline" })).toBe("baseline");
  expect(trialCondition({ arm: "with-skill" })).toBe("with-skill");
  expect(trialCondition({ condition: "with-skill", arm: "baseline" })).toBe("with-skill");
  expect(trialCondition({ arm: "treatment" })).toBeUndefined();
  expect(trialCondition({})).toBeUndefined();
});

test("regrade reads an old-format record that stored the condition as arm", () => {
  const dir = mkdtempSync(join(tmpdir(), "skills-eval-regrade-"));
  const file = join(dir, "old.jsonl");
  try {
    writeFileSync(
      file,
      [
        JSON.stringify({
          skill: "animate",
          task: "dropdown",
          arm: "baseline",
          trial: 1,
          output: "no code here",
        }),
        JSON.stringify({
          skill: "animate",
          task: "dropdown",
          condition: "with-skill",
          trial: 1,
          output: "",
          error: "boom",
        }),
        "",
      ].join("\n"),
    );
    const result = spawnSync(
      process.execPath,
      [
        "--disable-warning=ExperimentalWarning",
        "--experimental-strip-types",
        "src/regrade.ts",
        file,
      ],
      { cwd: root, encoding: "utf8" },
    );
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("Trials per condition: 1");
    expect(result.stdout).toContain("| animate | dropdown | baseline | 1 | 0 |");
    expect(result.stdout).toContain("| animate | dropdown | with-skill | 0 | 1 |");
    expect(result.stdout).toContain("| animate | dropdown | 0/1 (0%) | 0/1 (0%) | 0% | - / - |");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
