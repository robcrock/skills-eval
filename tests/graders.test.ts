import { expect, test } from "vite-plus/test";
import { extractCode } from "../src/extract.ts";
import { grade, gradeOutput } from "../src/graders.ts";

const cases: Array<[string, string, boolean, number?]> = [
  ["no-ease-in", ".a { transition: opacity 200ms ease-out; }", true],
  ["no-ease-in", ".a { transition: opacity 200ms ease-in-out; }", true],
  ["no-ease-in", ".a { transition: opacity 200ms easeOut; }", true],
  ["no-ease-in", ".a { transition: opacity 200ms ease-in; }", false],
  ["no-ease-in", "animate={{ opacity: 1, transition: { ease: 'easeIn' } }}", false],
  ["no-ease-in", ".a { transition: opacity 200ms cubic-bezier(0.42, 0, 1, 1); }", false],
  ["no-ease-in", ".a { transition: opacity 200ms cubic-bezier(0.23, 1, 0.32, 1); }", true],
  ["enter-ease-out", ".a { transition: opacity 200ms ease-out; }", true],
  ["enter-ease-out", ".a { transition: opacity 200ms cubic-bezier(0.23, 1, 0.32, 1); }", true],
  ["enter-ease-out", "transition={{ duration: 0.2, ease: [0.23, 1, 0.32, 1] }}", true],
  ["enter-ease-out", ".a { transition: opacity 200ms cubic-bezier(0, 0, 0.58, 1); }", true],
  ["enter-ease-out", ".a { transition: opacity 200ms ease-in; }", false],
  ["enter-ease-out", ".a { transition: opacity 200ms ease-in-out; }", false],
  ["enter-ease-out", ".a { transition: opacity 200ms cubic-bezier(0.4, 0, 0.2, 1); }", false],
  ["enter-ease-out", ".a { transition: opacity 200ms linear; }", false],
  [
    "no-transition-all",
    ".a { transition: opacity 200ms ease-out, transform 200ms ease-out; }",
    true,
  ],
  ["no-transition-all", ".a { transition: all 200ms ease-out; }", false],
  ["no-transition-all", ".a { transition-property: all; }", false],
  [
    "transform-opacity-only",
    ".a { transition: transform 200ms ease-out, opacity 200ms ease-out; }",
    true,
  ],
  [
    "transform-opacity-only",
    ".dialog { position: fixed; top: 50%; left: 50%; width: 32rem; margin: 0; transition: transform 200ms ease-out, opacity 200ms ease-out; }",
    true,
  ],
  [
    "transform-opacity-only",
    ".a { transition: width 200ms ease-out, opacity 200ms ease-out; }",
    false,
  ],
  ["transform-opacity-only", ".a { transition: padding 200ms ease-out; }", false],
  ["transform-opacity-only", "@keyframes grow { from { height: 0; } to { height: 40px; } }", false],
  ["transform-opacity-only", "<motion.div animate={{ width: 200, opacity: 1 }} />", false],
  [
    "transform-opacity-only",
    "<motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} />",
    true,
  ],
  ["transform-opacity-only", ".a { transition: all 200ms ease-out; }", false],
  ["no-scale-from-zero", ".a { transform: scale(0.95); }", true],
  ["no-scale-from-zero", ".a { transform: scale(1); }", true],
  ["no-scale-from-zero", "animate={{ scale: 0.96 }}", true],
  ["no-scale-from-zero", ".a { transform: scale(0); }", false],
  ["no-scale-from-zero", ".a { transform: scale(0.0); }", false],
  ["no-scale-from-zero", "animate={{ scale: 0 }}", false],
  ["reduced-motion", "@media (prefers-reduced-motion: reduce) { .a { transform: none; } }", true],
  ["reduced-motion", "const reduce = useReducedMotion();", true],
  ["reduced-motion", ".a { transition: opacity 200ms ease-out; }", false],
  ["max-duration", ".a { transition: opacity 200ms ease-out; }", true, 250],
  ["max-duration", ".a { transition: opacity 0.2s ease-out; }", true, 250],
  ["max-duration", "transition={{ duration: 0.2 }}", true, 250],
  ["max-duration", ".a { transition: opacity 500ms ease-out; }", true, 500],
  ["max-duration", ".a { transition: opacity 800ms ease-out; }", false, 250],
  ["max-duration", ".a { transition: opacity 0.4s ease-out; }", false, 250],
  ["max-duration", ".a { transition: opacity ease-out; }", false, 250],
  ["no-keyframes", ".a { transition: opacity 200ms ease-out; }", true],
  ["no-keyframes", "@keyframes in { from { opacity: 0; } to { opacity: 1; } }", false],
];

for (const [index, [name, code, pass, max]] of cases.entries()) {
  test(`${name} ${pass ? "passes" : "fails"} (${index + 1})`, () => {
    expect(grade(name, code, max).pass).toBe(pass);
  });
}

test("extractCode grades fenced code and ignores surrounding prose", () => {
  const output = [
    "I did not use ease-in.",
    "",
    "```css",
    ".a { transition: opacity 200ms ease-out; }",
    "```",
    "",
    "```css",
    ".b { transition: width 200ms ease-in; }",
    "```",
  ].join("\n");
  expect(extractCode(output)).toContain("ease-out");
  expect(extractCode(output)).toContain("ease-in");
  expect(grade("no-ease-in", extractCode(output)).pass).toBe(false);
});

test("gradeOutput fails every grader when the model returns no code block", () => {
  const grades = gradeOutput(
    ["no-ease-in", "reduced-motion"],
    "No code, just a description of ease-in.",
  );
  expect(grades.every((grade) => !grade.pass)).toBe(true);
  expect(grades[0]?.reason).toBe("no code block in output");
});
