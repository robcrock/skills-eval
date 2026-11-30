import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "vite-plus/test";
import { extractCode } from "../src/extract.ts";
import { evaluate, grade, gradeOutput } from "../src/graders.ts";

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
    "no-layout-animation",
    ".a { transition: transform 200ms ease-out, opacity 200ms ease-out; }",
    true,
  ],
  [
    "no-layout-animation",
    ".dialog { position: fixed; top: 50%; left: 50%; width: 32rem; margin: 0; transition: transform 200ms ease-out, opacity 200ms ease-out; }",
    true,
  ],
  [
    "no-layout-animation",
    ".a { transition: width 200ms ease-out, opacity 200ms ease-out; }",
    false,
  ],
  ["no-layout-animation", ".a { transition: padding 200ms ease-out; }", false],
  ["no-layout-animation", "@keyframes grow { from { height: 0; } to { height: 40px; } }", false],
  ["no-layout-animation", "<motion.div animate={{ width: 200, opacity: 1 }} />", false],
  [
    "no-layout-animation",
    "<motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} />",
    true,
  ],
  ["no-layout-animation", ".a { transition: all 200ms ease-out; }", false],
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

test("evaluate is the evaluator alias for gradeOutput", () => {
  expect(evaluate).toBe(gradeOutput);
});

test("gradeOutput fails every grader when the model returns no code block", () => {
  const grades = gradeOutput(
    ["no-ease-in", "reduced-motion"],
    "No code, just a description of ease-in.",
  );
  expect(grades.every((grade) => !grade.pass)).toBe(true);
  expect(grades[0]?.reason).toBe("no code block in output");
});

const modalGraders = [
  "no-ease-in",
  "enter-ease-out",
  "no-transition-all",
  "no-layout-animation",
  "no-scale-from-zero",
  "reduced-motion",
  "max-duration",
];

function fixture(name: string): string {
  return readFileSync(resolve(import.meta.dirname, "fixtures", name), "utf8");
}

test("grok-4.7 modal with-skill trials 2 and 3 pass once a const ease curve resolves", () => {
  for (const name of ["modal-with-skill-2.txt", "modal-with-skill-3.txt"]) {
    const failed = gradeOutput(modalGraders, fixture(name), 500)
      .filter((result) => !result.pass)
      .map((result) => result.name);
    expect(failed).toEqual([]);
  }
});

test("replacing that const with an ease-in curve fails", () => {
  const output = fixture("modal-with-skill-2.txt").replace("[0.23, 1, 0.32, 1]", "[0.42, 0, 1, 1]");
  expect(
    gradeOutput(["no-ease-in", "enter-ease-out"], output).map((result) => result.pass),
  ).toEqual([false, false]);
});

test("grok-4.7 modal baselines pass max-duration once an interpolated const resolves", () => {
  for (const name of ["modal-baseline-exit-ms-180.txt", "modal-baseline-exit-ms-220.txt"]) {
    const failed = gradeOutput(modalGraders, fixture(name), 500)
      .filter((result) => !result.pass)
      .map((result) => result.name);
    expect(failed).toEqual([]);
  }
});

test("a duration const resolves only as a template interpolation", () => {
  expect(
    grade("max-duration", "const EXIT_MS = 180;\n`opacity ${EXIT_MS}ms ease`", 500),
  ).toMatchObject({ pass: true, reason: "within 500ms" });
  expect(
    grade("max-duration", "const EXIT_MS = 180 as const;\n`opacity ${ EXIT_MS }ms ease`", 500).pass,
  ).toBe(true);
  expect(
    grade("max-duration", "const EXIT_S = 0.2;\n`opacity ${EXIT_S}s ease`", 250),
  ).toMatchObject({ pass: true, reason: "within 250ms" });
  expect(
    grade("max-duration", "const EXIT_MS = 800;\n`opacity ${EXIT_MS}ms ease`", 500),
  ).toMatchObject({ pass: false, reason: "800ms exceeds 500ms" });
  expect(
    grade("max-duration", "const EXIT_MS = 180;\nsetTimeout(close, EXIT_MS);", 500).reason,
  ).toBe("no duration found");
  expect(
    grade("max-duration", "const EXIT_MS = 180 + 20;\n`opacity ${EXIT_MS}ms ease`", 500).reason,
  ).toBe("no duration found");
  expect(
    grade("max-duration", "const EXIT_MS = 180.;\n`opacity ${EXIT_MS}ms ease`", 500).reason,
  ).toBe("no duration found");
  expect(
    grade(
      "max-duration",
      "const BASE = 180;\nconst EXIT_MS = BASE;\n`opacity ${EXIT_MS}ms ease`",
      500,
    ).reason,
  ).toBe("no duration found");
  expect(
    grade(
      "max-duration",
      "const EXIT_MS = 180;\nconst EXIT_MS = 200;\n`opacity ${EXIT_MS}ms ease`",
      500,
    ).reason,
  ).toBe("no duration found");
  expect(grade("max-duration", "let EXIT_MS = 180;\n`opacity ${EXIT_MS}ms ease`", 500).reason).toBe(
    "no duration found",
  );
  expect(
    grade("max-duration", "const EXIT_MS = 180;\n`opacity ${EXIT_MS + 0}ms ease`", 500).reason,
  ).toBe("no duration found");
  expect(
    grade("max-duration", "// const EXIT_MS = 180\n`opacity ${EXIT_MS}ms ease`", 500).reason,
  ).toBe("no duration found");
  expect(
    grade(
      "max-duration",
      'const EXIT_MS = 180;\nconst note = "`${EXIT_MS}ms`";\n.a { transition: opacity ease; }',
      500,
    ).reason,
  ).toBe("no duration found");
  expect(
    grade("max-duration", "const EXIT_MS = 180;\n// `opacity ${EXIT_MS}ms ease`", 500).reason,
  ).toBe("no duration found");
});

test("a const curve resolves only as a direct ease value", () => {
  expect(
    grade("enter-ease-out", 'const EASE = "cubic-bezier(0.23, 1, 0.32, 1)"; ease: EASE').pass,
  ).toBe(true);
  expect(
    grade(
      "enter-ease-out",
      "const EASE_OUT = [0.23, 1, 0.32, 1];\nconst ease = EASE_OUT;\nease: ease",
    ).pass,
  ).toBe(false);
  expect(
    grade("enter-ease-out", 'const easeOut = "cubic-bezier(0.42, 0, 1, 1)";\nease: easeOut').pass,
  ).toBe(false);
  expect(
    grade(
      "enter-ease-out",
      "const EASE_OUT = [0.23, 1, 0.32, 1];\n// ease: EASE_OUT\n.a { transition: opacity 200ms linear; }",
    ).pass,
  ).toBe(false);
  expect(
    grade(
      "enter-ease-out",
      'const EASE_OUT = [0.23, 1, 0.32, 1];\nconst note = "ease: EASE_OUT";\n.a { transition: opacity 200ms linear; }',
    ).pass,
  ).toBe(false);
  expect(
    grade(
      "enter-ease-out",
      "const EASE_OUT = [0.23, 1, 0.32, 1];\nconst css = `\n  ease: EASE_OUT\n`;\n.a { transition: opacity 200ms linear; }",
    ).pass,
  ).toBe(false);
  expect(
    grade("enter-ease-out", "const EASE_OUT = [0.23, 1, 0.32, 1].map((n) => n);\nease: EASE_OUT")
      .pass,
  ).toBe(false);
});
