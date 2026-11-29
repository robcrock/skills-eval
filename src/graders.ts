import { extractCode } from "./extract.ts";

export type Grade = { name: string; pass: boolean; reason: string };

/**
 * Cubic-bezier class for the animate skill's enter curve.
 * Ease-out: both control points on or above the diagonal (y >= x), not linear.
 * Ease-in: both on or below. Anything else (including ease-in-out) is other.
 * The skill's enter curve is cubic-bezier(0.23, 1, 0.32, 1). CSS `ease-out`
 * is (0, 0, 0.58, 1). Both classify as out.
 */
function curveKind(x1: number, y1: number, x2: number, y2: number): "in" | "out" | "other" {
  if (y1 === x1 && y2 === x2) return "other";
  if (y1 >= x1 && y2 >= x2) return "out";
  if (y1 <= x1 && y2 <= x2) return "in";
  return "other";
}

const CURVE =
  /cubic-bezier\(\s*(-?\d*\.?\d+)\s*,\s*(-?\d*\.?\d+)\s*,\s*(-?\d*\.?\d+)\s*,\s*(-?\d*\.?\d+)\s*\)|ease\s*:\s*\[\s*(-?\d*\.?\d+)\s*,\s*(-?\d*\.?\d+)\s*,\s*(-?\d*\.?\d+)\s*,\s*(-?\d*\.?\d+)\s*\]/g;

function curveKinds(code: string): Array<"in" | "out" | "other"> {
  const kinds: Array<"in" | "out" | "other"> = [];
  for (const match of code.matchAll(CURVE)) {
    const nums = match
      .slice(1)
      .filter((part) => part !== undefined)
      .map(Number);
    const [x1, y1, x2, y2] = nums;
    if (x1 === undefined || y1 === undefined || x2 === undefined || y2 === undefined) continue;
    kinds.push(curveKind(x1, y1, x2, y2));
  }
  return kinds;
}

function hasEaseOut(code: string): boolean {
  return /\bease-out\b|\beaseOut\b/.test(code) || curveKinds(code).includes("out");
}

function hasEaseIn(code: string): boolean {
  return (
    /ease-in(?!-out)\b|(?<![A-Za-z])easeIn(?!Out)\b/.test(code) || curveKinds(code).includes("in")
  );
}

const LAYOUT =
  /^(width|height|top|right|bottom|left|margin|padding|margin(top|right|bottom|left)|padding(top|right|bottom|left)|margin-(top|right|bottom|left)|padding-(top|right|bottom|left))$/;

function splitCommas(input: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth = Math.max(0, depth - 1);
    else if (ch === "," && depth === 0) {
      parts.push(input.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(input.slice(start));
  return parts;
}

function matchBrace(code: string, openIndex: number): string {
  let depth = 0;
  for (let i = openIndex; i < code.length; i++) {
    if (code[i] === "{") depth++;
    else if (code[i] === "}") {
      depth--;
      if (depth === 0) return code.slice(openIndex + 1, i);
    }
  }
  return code.slice(openIndex + 1);
}

function animatedProps(code: string): string[] {
  const props: string[] = [];
  for (const match of code.matchAll(/transition-property\s*:\s*([^;]+)/gi)) {
    for (const part of splitCommas(match[1] ?? "")) {
      const name = part.trim().toLowerCase();
      if (name) props.push(name);
    }
  }
  for (const match of code.matchAll(/(^|[{;\s])transition\s*:\s*([^;]+)/gi)) {
    for (const part of splitCommas(match[2] ?? "")) {
      const token = part.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
      if (/^[a-z-]+$/.test(token)) props.push(token);
    }
  }
  for (const match of code.matchAll(/@keyframes\b[^{]*\{/gi)) {
    const open = (match.index ?? 0) + match[0].length - 1;
    for (const prop of matchBrace(code, open).matchAll(/(^|[{;\s])([A-Za-z-]+)\s*:/g)) {
      if (prop[2]) props.push(prop[2].toLowerCase());
    }
  }
  for (const match of code.matchAll(
    /\b(?:animate|initial|exit|whileHover|whileTap|whileFocus)\s*=\s*\{(\{)/g,
  )) {
    const open = (match.index ?? 0) + match[0].length - 1;
    for (const prop of matchBrace(code, open).matchAll(/(^|[{,\s])([A-Za-z][\w-]*)\s*:/g)) {
      if (prop[2]) props.push(prop[2].toLowerCase());
    }
  }
  return props;
}

function layoutProp(code: string): string | undefined {
  if (/\btransition-property\s*:\s*all\b|(^|[{;\s])transition\s*:\s*all\b/i.test(code)) {
    return "all";
  }
  return animatedProps(code).find((prop) => LAYOUT.test(prop));
}

/** Numbers under 10 given to `duration` are seconds (Motion). `ms` / `s` keep their unit. */
function durationsMs(code: string): number[] {
  const found: number[] = [];
  for (const match of code.matchAll(/(\d*\.?\d+)\s*ms\b/gi)) found.push(Number(match[1]));
  for (const match of code.matchAll(/(\d*\.?\d+)\s*(?<!m)s\b/gi))
    found.push(Number(match[1]) * 1000);
  for (const match of code.matchAll(/\bduration\s*[:=]\s*(\d*\.?\d+)\b/gi)) {
    const value = Number(match[1]);
    found.push(value < 10 ? value * 1000 : value);
  }
  return found.filter((value) => Number.isFinite(value));
}

const SCALE_ZERO =
  /scale3d\(\s*0(?:\.0+)?\s*[,)]|scale(?:X|Y|Z)?\(\s*0(?:\.0+)?\s*[,)]|\bscale\s*:\s*0(?:\.0+)?(?![\d.])/;

type Check = (code: string, maxDurationMs?: number) => { pass: boolean; reason: string };

export const GRADERS: Record<string, Check> = {
  "no-ease-in"(code) {
    return hasEaseIn(code)
      ? { pass: false, reason: "uses ease-in" }
      : { pass: true, reason: "no ease-in" };
  },
  "enter-ease-out"(code) {
    return hasEaseOut(code)
      ? { pass: true, reason: "enter/exit uses ease-out" }
      : { pass: false, reason: "enter/exit easing is not ease-out" };
  },
  "no-transition-all"(code) {
    const hit = /\btransition-property\s*:\s*all\b|(^|[{;\s])transition\s*:\s*all\b/i.test(code);
    return hit
      ? { pass: false, reason: "uses transition: all" }
      : { pass: true, reason: "no transition: all" };
  },
  "transform-opacity-only"(code) {
    const hit = layoutProp(code);
    return hit
      ? { pass: false, reason: `animates ${hit}` }
      : { pass: true, reason: "animates transform/opacity only" };
  },
  "no-scale-from-zero"(code) {
    return SCALE_ZERO.test(code)
      ? { pass: false, reason: "scales from 0" }
      : { pass: true, reason: "does not scale from 0" };
  },
  "reduced-motion"(code) {
    const hit = /prefers-reduced-motion|useReducedMotion/.test(code);
    return hit
      ? { pass: true, reason: "handles reduced motion" }
      : { pass: false, reason: "missing prefers-reduced-motion" };
  },
  "max-duration"(code, maxDurationMs) {
    if (maxDurationMs === undefined) return { pass: false, reason: "maxDurationMs is not set" };
    const durations = durationsMs(code);
    if (durations.length === 0) return { pass: false, reason: "no duration found" };
    const over = durations.find((value) => value > maxDurationMs);
    return over === undefined
      ? { pass: true, reason: `within ${maxDurationMs}ms` }
      : { pass: false, reason: `${over}ms exceeds ${maxDurationMs}ms` };
  },
  "no-keyframes"(code) {
    return /@keyframes\b/i.test(code)
      ? { pass: false, reason: "uses @keyframes" }
      : { pass: true, reason: "no @keyframes" };
  },
};

export function grade(name: string, code: string, maxDurationMs?: number): Grade {
  const grader = GRADERS[name];
  if (!grader) throw new Error(`Unknown grader: ${name}`);
  return { name, ...grader(code, maxDurationMs) };
}

export function gradeOutput(names: string[], output: string, maxDurationMs?: number): Grade[] {
  const code = extractCode(output);
  if (!code.trim()) {
    return names.map((name) => ({ name, pass: false, reason: "no code block in output" }));
  }
  return names.map((name) => grade(name, code, maxDurationMs));
}
