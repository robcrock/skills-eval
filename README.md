# skills-eval

Offline eval harness for an agent skill. Each **task** is run through an LLM **adapter** twice — **baseline** (no skill) and **with-skill** (skill files as the system prompt) — then an **evaluator** scores fenced code with deterministic **graders**. The report shows pass rates per **condition**, the delta, and mean reasoning tokens.

## Vocabulary

| Term             | Meaning here                                                                                                                                     |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Eval harness** | This offline scaffolding: YAML tasks, parallel trials, retries, adapters, graders.                                                               |
| **Dataset**      | The set of tasks under `tasks/<skill>/` (for animate: 10 positive + 5 negative).                                                                 |
| **Task**         | One YAML file: `prompt`, `graders`, and optional flags.                                                                                          |
| **Adapter**      | LLM client behind `ChatClient`. Streams with the Vercel AI SDK. xAI is the wired provider.                                                       |
| **Evaluator**    | `evaluate` / `gradeOutput`: apply graders to fenced code in the reply.                                                                           |
| **Grader**       | One leaf check (`no-ease-in`, `enter-ease-out`, …).                                                                                              |
| **Condition**    | `baseline` or `with-skill`. The same tasks, run with no skill or with the skill as the system prompt. Also called an arm or treatment elsewhere. |
| **Trial**        | One model call for a task × condition. Closest to a single-trace row if you map onto observability tools.                                        |
| **Eval run**     | One `vp run eval` invocation; writes `results/<stamp>.jsonl` and `.md`.                                                                          |

JSONL rows store `condition` and `trial`. Regrade still reads an older row that stored the condition as `arm` and maps that field to `condition`. There is no Session or Persona layer: this harness is a paired A/B, not a multi-turn product tracer.

A trial passes only when every grader that applies to that task passes. `expected_checks` names those graders. When it is omitted, every grader on the task applies. Raw JSONL is written under `results/` and is gitignored. Each row is one trial and includes `finishReason`, `usage` (`promptTokens`, `completionTokens`, `totalTokens`, `reasoningTokens`), `latencyMs`, `ttftMs`, `attempts`, and `error`. `usage` is null when the response has no token counts. `reasoningTokens` is null when the response usage has no reasoning-token count. `ttftMs` is the time until the first content delta, and null when the trial errors or the stream sends no content. If the model call throws, `error` is the message, that trial does not pass, and the run continues. The markdown report header records the provider and model (`provider:id`), trials per condition, concurrency, timeout, total attempts, and retries. The body has Positive and Negative sections, a per-grader breakdown, and counts of trials that returned no code or threw. Positive rows show each pass rate, the delta, and the mean reasoning tokens. Negative tasks set `should_trigger: false`. Their rows show the same pass rates, a no-regression verdict, and the mean reasoning tokens. The verdict holds when the with-skill pass rate is at least the baseline. A grader row counts every trial, so its denominator matches the pass rate. When `expected_checks` is set, graders left off that list are omitted from the task's counts. An errored trial counts as a fail for each grader that applies. The last table lists the trials that returned no code or threw.

## Run

```bash
vp install
cp .env.example .env   # set XAI_API_KEY
vpr eval               # or: vp run eval
```

The runner exits immediately if `XAI_API_KEY` is missing. It never prints the key.

```bash
vp run eval --trials 3 --concurrency 6 --model xai:grok-4.7
vp run eval --skill animate
```

`--trials` defaults to 3. `--model` is `provider:id`, for example `xai:grok-4.7`. A bare id stays on xAI, so `grok-4.7` and `xai:grok-4.7` are the same call. The report header shows `provider:id`. `--model` defaults to `grok-4.7`, or `XAI_MODEL` when that is set. `--concurrency` defaults to 6, or `EVAL_CONCURRENCY` when that is set; the flag wins when both are set. It is how many trials are in flight. `--concurrency 1` runs one trial at a time. `--timeout` is the request budget in milliseconds. It defaults to 1800000, or `EVAL_TIMEOUT_MS` when that is set; the flag wins when both are set. `--skill` limits the eval run to one skill’s dataset; omit it to load every task under `tasks/`.

The adapter is `streamText` from the Vercel AI SDK (`ai`), with xAI connected through `@ai-sdk/xai`. That provider calls xAI's Responses API. The previous client called chat completions. Another provider is one entry in the registry in `src/client.ts`. The SDK does not retry (`maxRetries: 0`); the runner below is the retry policy. The request budget is the stream's abort signal. Reasoning deltas are not graded. The reasoning column is the mean `reasoningTokens` for each condition, rounded, and `-` when a condition recorded none.

Baseline and with-skill trials alternate in the queue, so a rate limit mid-run hits both conditions. JSONL rows and the markdown report stay in skill, task, condition, trial order. Stderr prints `12/90 done` as each trial finishes, and never prints the API key.

A 429 or 5xx response, a network error, or a mid-stream error is retried with exponential backoff and jitter, at most 4 attempts. The ceiling starts at 1s, doubles, and stops at 30s; the wait is between half of that and the ceiling. A `Retry-After` header replaces that wait. A timeout at the full request budget is not retried. Any other failure, including any other 4xx, stops the retry. `attempts` is how many adapter calls that trial made. A trial that still errors is recorded, and the eval run continues. Retries in the report are attempts past the first.

Re-grade a saved JSONL with the current graders, without calling the API. A regrade header includes attempts and retries from the saved rows. Concurrency is recorded only on a live eval run:

```bash
vp run regrade results/<stamp>.jsonl
```

Checks and tests:

```bash
vp check
vp test
```

## Latest results

[`reports/animate-grok-4.7.md`](reports/animate-grok-4.7.md) is a real eval run: grok-4.7 on 2026-11-29, 15 animate tasks (10 positive, 5 negative), 3 trials per condition, concurrency 6, timeout 1800s.

## Layout

- `skills/<name>/SKILL.md` — skill under test. The with-skill condition sends this file as the system message, then appends same-directory markdown it names. For animate that is `RECIPES.md`, under a `# File: RECIPES.md` header. `NOTICE.md` is not sent.
- `tasks/<skill>/<task>.yaml` — one task in the dataset: `prompt`, `graders`, and any grader settings (`should_trigger`, `expected_checks`, `maxDurationMs`).
- `src/client.ts` — model adapter (`Adapter` / `ChatClient`) and the provider registry.
- `src/graders.ts` — evaluator (`evaluate` / `gradeOutput`) and leaf graders.
- `src/run.ts` — plans task × condition × trial jobs, concurrency, retries; writes `TrialRecord`s.
- `results/` — one eval run: `<timestamp>.jsonl` (raw trials, gitignored) and `<timestamp>.md`. The formatter ignores this directory.
- `reports/` — committed eval reports. The formatter ignores this directory.

## Add a skill

1. Add `skills/<name>/SKILL.md`. If you vendor someone else's skill, keep the file unchanged and record the commit SHA, blob, and license in `skills/<name>/NOTICE.md`.
2. Add tasks under `tasks/<name>/` (that directory is the skill’s dataset).

## Add a task

Create `tasks/<skill>/<task>.yaml`:

```yaml
prompt: |
  What the model should build. Ask for CSS or React in one fenced code block.
  Do not paste the skill's rules into the prompt.
graders:
  - no-ease-in
  - enter-ease-out
maxDurationMs: 250 # only when max-duration is listed
```

Positive tasks map to a recipe or section in the skill.

`should_trigger` defaults to true. Set it to false when the prompt is not an animation request and the skill should not change the result (negative cases). `expected_checks` is optional. It lists the grader ids that apply to this task, and each id has to be one of that task's graders. An unknown id in `graders` or `expected_checks` fails when the task file is loaded. Omit `expected_checks` to score every grader.

Graders in this repo, taken from the vendored `animate` skill:

- `no-ease-in` — never `ease-in` on UI. `ease-in-out` is allowed. An ease-in `cubic-bezier` fails too.
- `enter-ease-out` — enter and exit use `ease-out` or an ease-out cubic-bezier (control points on or above the diagonal). The skill's curve is `cubic-bezier(0.23, 1, 0.32, 1)`. A same-file `const` initialized to a four-number array or a cubic-bezier string counts when the code uses `ease: NAME`. A second binding of that name, an alias, or any other expression does not.
- `max-duration` — every duration is `<= maxDurationMs`. Dropdowns use 250ms and modals 500ms, from the skill's duration table. Toasts are a documented exception with no numeric cap, so they do not use this grader. A bare `duration` below 10 is read as seconds (Motion). A same-file `const` initialized to a number counts when a template interpolates that name, as in `` `${EXIT_MS}ms` ``. A second binding of that name, an alias, or any other expression does not.
- `no-layout-animation` — animated `width`, `height`, `margin`, `padding`, `top`, or `left` fails. Those are the properties the skill names. `right` and `bottom` fail too, for the same layout cost as `top` and `left`. Static layout CSS is ignored. `transition: all` fails. The check does not require the animation to be transform or opacity; it only rejects layout properties and `transition: all`.
- `no-transition-all` — no `transition: all` or `transition-property: all`.
- `no-scale-from-zero` — no `scale(0)` or `scale: 0`. `scale(0.95)` passes.
- `reduced-motion` — `prefers-reduced-motion` or `useReducedMotion` is present.
- `no-keyframes` — no `@keyframes`. The skill says transitions, not keyframes, for something that can fire twice in a second.

An LLM judge is not in this slice. Graders only see fenced code. A reply with no code block fails every grader.

## Vendored skill

`skills/animate/SKILL.md` and `skills/animate/RECIPES.md` are Emil Kowalski's `animate` skill from [emilkowalski/skills](https://github.com/emilkowalski/skills) at commit [`0f2e23b32bb1265e84cff8d3e75785fec953fb1b`](https://github.com/emilkowalski/skills/commit/0f2e23b32bb1265e84cff8d3e75785fec953fb1b). That repository is MIT licensed, which allows redistribution, so both files are vendored unchanged. `SKILL.md` tells the model to load `RECIPES.md` for a modal, dropdown, or toast. The with-skill system message is `SKILL.md` followed by `RECIPES.md` under a `# File: RECIPES.md` header, which is the file an agent would read from the skill directory. Attribution, the blob SHAs, and the MIT text are in `skills/animate/NOTICE.md`.

`SKILL.md` also points at `../pick-ui-library/SKILL.md`. That is a different skill, not a file in this directory, so it is not vendored here.
