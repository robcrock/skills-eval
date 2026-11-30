import { extractCode } from "./extract.ts";
import type { Condition, TrialRecord } from "./run.ts";

export type ReportRow = {
  skill: string;
  task: string;
  baselinePassed: number;
  baselineTotal: number;
  withSkillPassed: number;
  withSkillTotal: number;
  shouldTrigger: boolean;
  baselineReasoning: number | null;
  withSkillReasoning: number | null;
};

export type GraderRow = {
  skill: string;
  task: string;
  grader: string;
  baselinePassed: number;
  baselineGraded: number;
  withSkillPassed: number;
  withSkillGraded: number;
};

export type UnscoredRow = {
  skill: string;
  task: string;
  condition: Condition;
  noCode: number;
  errored: number;
};

export type Summary = {
  rows: ReportRow[];
  graders: GraderRow[];
  unscored: UnscoredRow[];
  attempts: number;
  retries: number;
};

type RowAcc = {
  skill: string;
  task: string;
  baselinePassed: number;
  baselineTotal: number;
  withSkillPassed: number;
  withSkillTotal: number;
  shouldTrigger: boolean;
  baselineReasoningSum: number;
  baselineReasoningCount: number;
  withSkillReasoningSum: number;
  withSkillReasoningCount: number;
};

export function summarize(records: TrialRecord[]): Summary {
  const rows = new Map<string, RowAcc>();
  const graders = new Map<string, GraderRow>();
  const unscored = new Map<string, UnscoredRow>();
  let attempts = 0;

  for (const record of records) {
    attempts += record.attempts;
    const key = `${record.skill}/${record.task}`;
    const row = rows.get(key) ?? {
      skill: record.skill,
      task: record.task,
      baselinePassed: 0,
      baselineTotal: 0,
      withSkillPassed: 0,
      withSkillTotal: 0,
      shouldTrigger: record.shouldTrigger,
      baselineReasoningSum: 0,
      baselineReasoningCount: 0,
      withSkillReasoningSum: 0,
      withSkillReasoningCount: 0,
    };
    if (record.condition === "baseline") {
      row.baselineTotal += 1;
      if (record.passed) row.baselinePassed += 1;
    } else {
      row.withSkillTotal += 1;
      if (record.passed) row.withSkillPassed += 1;
    }
    const reasoning = record.usage?.reasoningTokens;
    if (typeof reasoning === "number") {
      if (record.condition === "baseline") {
        row.baselineReasoningSum += reasoning;
        row.baselineReasoningCount += 1;
      } else {
        row.withSkillReasoningSum += reasoning;
        row.withSkillReasoningCount += 1;
      }
    }
    rows.set(key, row);

    for (const grader of record.graders) {
      const graderKey = `${key}/${grader.name}`;
      const graderRow = graders.get(graderKey) ?? {
        skill: record.skill,
        task: record.task,
        grader: grader.name,
        baselinePassed: 0,
        baselineGraded: 0,
        withSkillPassed: 0,
        withSkillGraded: 0,
      };
      if (record.condition === "baseline") {
        graderRow.baselineGraded += 1;
        if (grader.pass) graderRow.baselinePassed += 1;
      } else {
        graderRow.withSkillGraded += 1;
        if (grader.pass) graderRow.withSkillPassed += 1;
      }
      graders.set(graderKey, graderRow);
    }

    const errored = Boolean(record.error);
    const noCode = !errored && extractCode(record.output).trim() === "";
    if (!errored && !noCode) continue;
    const unscoredKey = `${key}/${record.condition}`;
    const unscoredRow = unscored.get(unscoredKey) ?? {
      skill: record.skill,
      task: record.task,
      condition: record.condition,
      noCode: 0,
      errored: 0,
    };
    if (noCode) unscoredRow.noCode += 1;
    if (errored) unscoredRow.errored += 1;
    unscored.set(unscoredKey, unscoredRow);
  }

  return {
    rows: [...rows.values()].map((row) => ({
      skill: row.skill,
      task: row.task,
      baselinePassed: row.baselinePassed,
      baselineTotal: row.baselineTotal,
      withSkillPassed: row.withSkillPassed,
      withSkillTotal: row.withSkillTotal,
      shouldTrigger: row.shouldTrigger,
      baselineReasoning: mean(row.baselineReasoningSum, row.baselineReasoningCount),
      withSkillReasoning: mean(row.withSkillReasoningSum, row.withSkillReasoningCount),
    })),
    graders: [...graders.values()],
    unscored: [...unscored.values()],
    attempts,
    retries: attempts - records.length,
  };
}

function mean(sum: number, count: number): number | null {
  return count === 0 ? null : Math.round(sum / count);
}

function percent(passed: number, total: number): number {
  return total === 0 ? 0 : Math.round((passed / total) * 100);
}

function taskTable(rows: readonly ReportRow[], mode: "delta" | "verdict"): string[] {
  if (rows.length === 0) return ["None."];
  const last = mode === "delta" ? "Delta" : "Verdict";
  const lines = [
    `| Skill | Task | Baseline pass rate | With-skill pass rate | ${last} | Reasoning (base / skill) |`,
    "| --- | --- | --- | --- | --- | --- |",
  ];
  for (const row of rows) {
    const tail = mode === "delta" ? delta(row) : verdict(row);
    lines.push(
      `| ${row.skill} | ${row.task} | ${cell(row.baselinePassed, row.baselineTotal)} | ${cell(row.withSkillPassed, row.withSkillTotal)} | ${tail} | ${count(row.baselineReasoning)} / ${count(row.withSkillReasoning)} |`,
    );
  }
  return lines;
}

function delta(row: ReportRow): string {
  const value =
    percent(row.withSkillPassed, row.withSkillTotal) -
    percent(row.baselinePassed, row.baselineTotal);
  const sign = value > 0 ? "+" : "";
  return `${sign}${value}%`;
}

function verdict(row: ReportRow): string {
  const baseline = row.baselineTotal === 0 ? 0 : row.baselinePassed / row.baselineTotal;
  const withSkill = row.withSkillTotal === 0 ? 0 : row.withSkillPassed / row.withSkillTotal;
  return withSkill >= baseline ? "no regression" : "regression";
}

function cell(passed: number, total: number): string {
  return `${passed}/${total} (${percent(passed, total)}%)`;
}

function count(value: number | null): string {
  return value === null ? "-" : String(value);
}

export function renderReport(
  summary: Summary,
  meta: { model: string; trials: number; concurrency?: number; timeoutMs?: number },
): string {
  const header = [
    `Model: \`${meta.model}\``,
    `Trials per condition: ${meta.trials}`,
    ...(meta.concurrency === undefined ? [] : [`Concurrency: ${meta.concurrency}`]),
    ...(meta.timeoutMs === undefined ? [] : [`Timeout: ${meta.timeoutMs}ms`]),
    `Attempts: ${summary.attempts}`,
    `Retries: ${summary.retries}`,
  ];
  const lines = [
    "# Eval report",
    "",
    header.join(" · "),
    "",
    "## Positive",
    "",
    ...taskTable(
      summary.rows.filter((row) => row.shouldTrigger),
      "delta",
    ),
    "",
    "## Negative",
    "",
    ...taskTable(
      summary.rows.filter((row) => !row.shouldTrigger),
      "verdict",
    ),
    "",
    "## Graders",
    "",
  ];
  if (summary.graders.length === 0) {
    lines.push("No graded trials.");
  } else {
    lines.push(
      "| Skill | Task | Grader | Baseline | With-skill |",
      "| --- | --- | --- | --- | --- |",
    );
    for (const row of summary.graders) {
      lines.push(
        `| ${row.skill} | ${row.task} | ${row.grader} | ${row.baselinePassed}/${row.baselineGraded} | ${row.withSkillPassed}/${row.withSkillGraded} |`,
      );
    }
  }

  lines.push("", "## No code or errors", "");
  if (summary.unscored.length === 0) {
    lines.push("None.");
  } else {
    lines.push(
      "| Skill | Task | Condition | No code | Errored |",
      "| --- | --- | --- | --- | --- |",
    );
    for (const row of summary.unscored) {
      lines.push(
        `| ${row.skill} | ${row.task} | ${row.condition} | ${row.noCode} | ${row.errored} |`,
      );
    }
  }

  lines.push("");
  return lines.join("\n");
}
