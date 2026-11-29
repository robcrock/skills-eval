import type { TrialRecord } from "./run.ts";

export type ReportRow = {
  skill: string;
  task: string;
  baselinePassed: number;
  baselineTotal: number;
  withSkillPassed: number;
  withSkillTotal: number;
};

export function summarize(records: TrialRecord[]): ReportRow[] {
  const rows = new Map<string, ReportRow>();
  for (const record of records) {
    const key = `${record.skill}/${record.task}`;
    const row = rows.get(key) ?? {
      skill: record.skill,
      task: record.task,
      baselinePassed: 0,
      baselineTotal: 0,
      withSkillPassed: 0,
      withSkillTotal: 0,
    };
    if (record.condition === "baseline") {
      row.baselineTotal += 1;
      if (record.passed) row.baselinePassed += 1;
    } else {
      row.withSkillTotal += 1;
      if (record.passed) row.withSkillPassed += 1;
    }
    rows.set(key, row);
  }
  return [...rows.values()];
}

function percent(passed: number, total: number): number {
  return total === 0 ? 0 : Math.round((passed / total) * 100);
}

function cell(passed: number, total: number): string {
  return `${passed}/${total} (${percent(passed, total)}%)`;
}

export function renderReport(rows: ReportRow[], meta: { model: string; trials: number }): string {
  const lines = [
    "# Eval report",
    "",
    `Model: \`${meta.model}\` · Trials per condition: ${meta.trials}`,
    "",
    "| Skill | Task | Baseline pass rate | With-skill pass rate | Delta |",
    "| --- | --- | --- | --- | --- |",
  ];
  for (const row of rows) {
    const delta =
      percent(row.withSkillPassed, row.withSkillTotal) -
      percent(row.baselinePassed, row.baselineTotal);
    const sign = delta > 0 ? "+" : "";
    lines.push(
      `| ${row.skill} | ${row.task} | ${cell(row.baselinePassed, row.baselineTotal)} | ${cell(row.withSkillPassed, row.withSkillTotal)} | ${sign}${delta}% |`,
    );
  }
  lines.push("");
  return lines.join("\n");
}
