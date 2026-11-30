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

const CURVE_CONST =
  /\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*(\[\s*-?\d*\.?\d+\s*,\s*-?\d*\.?\d+\s*,\s*-?\d*\.?\d+\s*,\s*-?\d*\.?\d+\s*,?\s*\]|(["'])cubic-bezier\(\s*-?\d*\.?\d+\s*,\s*-?\d*\.?\d+\s*,\s*-?\d*\.?\d+\s*,\s*-?\d*\.?\d+\s*\)\3)(?:\s*as\s+const\b)?/g;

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
  const resolved = codeForEasing(code);
  return /\bease-out\b|\beaseOut\b/.test(resolved) || curveKinds(resolved).includes("out");
}

function hasEaseIn(code: string): boolean {
  const resolved = codeForEasing(code);
  return (
    /ease-in(?!-out)\b|(?<![A-Za-z])easeIn(?!Out)\b/.test(resolved) ||
    curveKinds(resolved).includes("in")
  );
}

type CurveBinding = { name: string; literal: string; nameAt: number };

/** Comments, quoted strings, and template text. `${}` expressions stay visible. */
function hiddenRanges(code: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  let i = 0;
  while (i < code.length) {
    const ch = code[i];
    const next = code[i + 1];
    if (ch === "/" && next === "/") {
      const end = code.indexOf("\n", i);
      const stop = end === -1 ? code.length : end;
      ranges.push([i, stop]);
      i = stop;
      continue;
    }
    if (ch === "/" && next === "*") {
      const end = code.indexOf("*/", i + 2);
      const stop = end === -1 ? code.length : end + 2;
      ranges.push([i, stop]);
      i = stop;
      continue;
    }
    if (ch === "'" || ch === '"') {
      i = skipQuoted(code, i, ranges);
      continue;
    }
    if (ch === "`") {
      i = skipTemplate(code, i, ranges);
      continue;
    }
    i++;
  }
  return ranges;
}

function skipQuoted(code: string, start: number, ranges: Array<[number, number]>): number {
  const quote = code[start];
  let i = start + 1;
  while (i < code.length) {
    if (code[i] === "\\") {
      i += 2;
      continue;
    }
    if (code[i] === quote) {
      ranges.push([start, i + 1]);
      return i + 1;
    }
    if (code[i] === "\n") return start + 1;
    i++;
  }
  return start + 1;
}

function skipTemplate(code: string, start: number, ranges: Array<[number, number]>): number {
  let i = start + 1;
  let textStart = start;
  while (i < code.length) {
    if (code[i] === "\\") {
      i += 2;
      continue;
    }
    if (code[i] === "`") {
      ranges.push([textStart, i + 1]);
      return i + 1;
    }
    if (code[i] === "$" && code[i + 1] === "{") {
      ranges.push([textStart, i]);
      i = skipBraces(code, i + 1, ranges);
      textStart = i;
      continue;
    }
    i++;
  }
  ranges.push([textStart, code.length]);
  return code.length;
}

function skipBraces(code: string, open: number, ranges: Array<[number, number]>): number {
  let depth = 0;
  let i = open;
  while (i < code.length) {
    const ch = code[i];
    const next = code[i + 1];
    if (ch === "/" && next === "/") {
      const end = code.indexOf("\n", i);
      const stop = end === -1 ? code.length : end;
      ranges.push([i, stop]);
      i = stop;
      continue;
    }
    if (ch === "/" && next === "*") {
      const end = code.indexOf("*/", i + 2);
      const stop = end === -1 ? code.length : end + 2;
      ranges.push([i, stop]);
      i = stop;
      continue;
    }
    if (ch === "'" || ch === '"') {
      i = skipQuoted(code, i, ranges);
      continue;
    }
    if (ch === "`") {
      i = skipTemplate(code, i, ranges);
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return i + 1;
    }
    i++;
  }
  return code.length;
}

function covers(ranges: Array<[number, number]>, index: number): boolean {
  return ranges.some(([start, end]) => index >= start && index < end);
}

function curveBindings(code: string, hidden: Array<[number, number]>): Map<string, CurveBinding> {
  const found = new Map<string, CurveBinding>();
  const ambiguous = new Set<string>();
  for (const match of code.matchAll(CURVE_CONST)) {
    const name = match[1];
    const literal = match[2];
    const start = match.index ?? 0;
    if (!name || literal === undefined) continue;
    const nameAt = start + match[0].search(new RegExp(`\\b${escapeRegExp(name)}\\b`));
    if (covers(hidden, nameAt)) continue;
    const end = start + match[0].length;
    if (/^[\w.[(]/.test(code.slice(end))) continue;
    if (found.has(name) || ambiguous.has(name)) {
      found.delete(name);
      ambiguous.add(name);
      continue;
    }
    found.set(name, { name, literal, nameAt });
  }
  return found;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const NUMBER_CONST = /\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*(\d+\.\d+|\d+|\.\d+)(?:\s*as\s+const\b)?/g;

function closesInitializer(code: string, index: number): boolean {
  const rest = code.slice(index).trimStart();
  if (rest === "") return true;
  const ch = rest[0];
  return (
    ch === ";" ||
    ch === "," ||
    ch === "}" ||
    ch === ")" ||
    ch === "\n" ||
    ch === "\r" ||
    rest.startsWith("//") ||
    rest.startsWith("/*")
  );
}

/** `const NAME = <number>`, optionally `as const`. A second binding drops the name. */
function numberBindings(code: string, hidden: Array<[number, number]>): Map<string, string> {
  const found = new Map<string, string>();
  const ambiguous = new Set<string>();
  for (const match of code.matchAll(NUMBER_CONST)) {
    const name = match[1];
    const literal = match[2];
    const start = match.index ?? 0;
    if (!name || literal === undefined) continue;
    if (!closesInitializer(code, start + match[0].length)) continue;
    const nameAt = start + match[0].search(new RegExp(`\\b${escapeRegExp(name)}\\b`));
    if (covers(hidden, nameAt)) continue;
    if (found.has(name) || ambiguous.has(name)) {
      found.delete(name);
      ambiguous.add(name);
      continue;
    }
    found.set(name, literal);
  }
  return found;
}

/**
 * Inline `const NAME = <number>` at `${NAME}` in a template.
 * The binding has to be that literal, optionally `as const`. A second binding,
 * an alias, or any other expression stays unresolved.
 */
function codeForDurations(code: string): string {
  const hidden = hiddenRanges(code);
  const bindings = numberBindings(code, hidden);
  if (bindings.size === 0) return code;
  return code.replace(/\$\{\s*([A-Za-z_$][\w$]*)\s*\}/g, (full, name: string, offset: number) => {
    if (covers(hidden, offset)) return full;
    return bindings.get(name) ?? full;
  });
}

/**
 * Inline `const NAME = [n, n, n, n]` or a cubic-bezier string at `ease: NAME`.
 * The binding has to be that literal, optionally `as const`. Aliases and other
 * expressions stay unresolved. The declaration's name is blanked so `easeOut`
 * cannot pass on the identifier alone.
 */
function codeForEasing(code: string): string {
  const hidden = hiddenRanges(code);
  const bindings = curveBindings(code, hidden);
  if (bindings.size === 0) return code;
  let resolved = code;
  for (const binding of bindings.values()) {
    resolved =
      resolved.slice(0, binding.nameAt) +
      "x".repeat(binding.name.length) +
      resolved.slice(binding.nameAt + binding.name.length);
  }
  return resolved.replace(
    /\bease\s*:\s*([A-Za-z_$][\w$]*)\b/g,
    (full, name: string, offset: number) => {
      const binding = bindings.get(name);
      if (!binding || covers(hidden, offset)) return full;
      return `ease: ${binding.literal}`;
    },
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
  const resolved = codeForDurations(code);
  const found: number[] = [];
  for (const match of resolved.matchAll(/(\d*\.?\d+)\s*ms\b/gi)) found.push(Number(match[1]));
  for (const match of resolved.matchAll(/(\d*\.?\d+)\s*(?<!m)s\b/gi))
    found.push(Number(match[1]) * 1000);
  for (const match of resolved.matchAll(/\bduration\s*[:=]\s*(\d*\.?\d+)\b/gi)) {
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
  "no-layout-animation"(code) {
    const hit = layoutProp(code);
    return hit
      ? { pass: false, reason: `animates ${hit}` }
      : { pass: true, reason: "no layout animation" };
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

/** Apply each grader to fenced code in the model output. */
export function gradeOutput(names: string[], output: string, maxDurationMs?: number): Grade[] {
  const code = extractCode(output);
  if (!code.trim()) {
    return names.map((name) => ({ name, pass: false, reason: "no code block in output" }));
  }
  return names.map((name) => grade(name, code, maxDurationMs));
}

/** Evaluator entry point: same as gradeOutput. */
export const evaluate = gradeOutput;
