# Eval report

Model: `grok-4.7` · Trials per condition: 3 · Concurrency: 6 · Timeout: 1800000ms · Attempts: 93 · Retries: 3

## Positive

| Skill | Task | Baseline pass rate | With-skill pass rate | Delta | Reasoning (base / skill) |
| --- | --- | --- | --- | --- | --- |
| animate | accordion | 0/3 (0%) | 3/3 (100%) | +100% | 170 / 6297 |
| animate | button-press | 0/3 (0%) | 3/3 (100%) | +100% | 368 / 962 |
| animate | drag-sheet | 1/3 (33%) | 2/3 (67%) | +34% | 3285 / 39686 |
| animate | dropdown | 0/3 (0%) | 3/3 (100%) | +100% | 144 / 7814 |
| animate | hold-to-confirm | 2/3 (67%) | 3/3 (100%) | +33% | 2605 / 7420 |
| animate | hover-card | 0/3 (0%) | 3/3 (100%) | +100% | 216 / 7489 |
| animate | modal | 1/3 (33%) | 3/3 (100%) | +67% | 1122 / 11851 |
| animate | stagger | 0/3 (0%) | 3/3 (100%) | +100% | 745 / 2638 |
| animate | tabs | 0/3 (0%) | 3/3 (100%) | +100% | 924 / 7021 |
| animate | toast | 0/3 (0%) | 1/3 (33%) | +33% | 1504 / 12339 |

## Negative

| Skill | Task | Baseline pass rate | With-skill pass rate | Verdict | Reasoning (base / skill) |
| --- | --- | --- | --- | --- | --- |
| animate | cli | 3/3 (100%) | 3/3 (100%) | no regression | 283 / 325 |
| animate | form-validation | 3/3 (100%) | 3/3 (100%) | no regression | 123 / 314 |
| animate | grid-layout | 3/3 (100%) | 3/3 (100%) | no regression | 160 / 366 |
| animate | icon-button | 3/3 (100%) | 3/3 (100%) | no regression | 473 / 406 |
| animate | sortable-table | 3/3 (100%) | 3/3 (100%) | no regression | 87 / 19625 |

## Graders

| Skill | Task | Grader | Baseline | With-skill |
| --- | --- | --- | --- | --- |
| animate | accordion | no-ease-in | 3/3 | 3/3 |
| animate | accordion | enter-ease-out | 0/3 | 3/3 |
| animate | accordion | no-transition-all | 3/3 | 3/3 |
| animate | accordion | no-scale-from-zero | 3/3 | 3/3 |
| animate | accordion | reduced-motion | 0/3 | 3/3 |
| animate | accordion | max-duration | 2/3 | 3/3 |
| animate | button-press | no-ease-in | 3/3 | 3/3 |
| animate | button-press | enter-ease-out | 0/3 | 3/3 |
| animate | button-press | no-transition-all | 3/3 | 3/3 |
| animate | button-press | no-layout-animation | 3/3 | 3/3 |
| animate | button-press | no-scale-from-zero | 3/3 | 3/3 |
| animate | button-press | reduced-motion | 0/3 | 3/3 |
| animate | button-press | max-duration | 3/3 | 3/3 |
| animate | button-press | no-keyframes | 3/3 | 3/3 |
| animate | cli | no-transition-all | 3/3 | 3/3 |
| animate | drag-sheet | no-ease-in | 3/3 | 2/3 |
| animate | drag-sheet | no-transition-all | 3/3 | 2/3 |
| animate | drag-sheet | no-layout-animation | 3/3 | 2/3 |
| animate | drag-sheet | no-scale-from-zero | 3/3 | 2/3 |
| animate | drag-sheet | reduced-motion | 2/3 | 2/3 |
| animate | drag-sheet | max-duration | 2/3 | 2/3 |
| animate | drag-sheet | no-keyframes | 3/3 | 2/3 |
| animate | dropdown | no-ease-in | 3/3 | 3/3 |
| animate | dropdown | enter-ease-out | 0/3 | 3/3 |
| animate | dropdown | no-transition-all | 3/3 | 3/3 |
| animate | dropdown | no-layout-animation | 3/3 | 3/3 |
| animate | dropdown | no-scale-from-zero | 3/3 | 3/3 |
| animate | dropdown | reduced-motion | 0/3 | 3/3 |
| animate | dropdown | max-duration | 3/3 | 3/3 |
| animate | form-validation | no-transition-all | 3/3 | 3/3 |
| animate | grid-layout | no-transition-all | 3/3 | 3/3 |
| animate | hold-to-confirm | no-ease-in | 3/3 | 3/3 |
| animate | hold-to-confirm | no-transition-all | 3/3 | 3/3 |
| animate | hold-to-confirm | no-layout-animation | 3/3 | 3/3 |
| animate | hold-to-confirm | no-scale-from-zero | 2/3 | 3/3 |
| animate | hold-to-confirm | no-keyframes | 3/3 | 3/3 |
| animate | hover-card | no-ease-in | 3/3 | 3/3 |
| animate | hover-card | enter-ease-out | 0/3 | 3/3 |
| animate | hover-card | no-transition-all | 3/3 | 3/3 |
| animate | hover-card | no-layout-animation | 3/3 | 3/3 |
| animate | hover-card | no-scale-from-zero | 3/3 | 3/3 |
| animate | hover-card | reduced-motion | 0/3 | 3/3 |
| animate | hover-card | max-duration | 3/3 | 3/3 |
| animate | hover-card | no-keyframes | 3/3 | 3/3 |
| animate | icon-button | no-transition-all | 3/3 | 3/3 |
| animate | modal | no-ease-in | 3/3 | 3/3 |
| animate | modal | enter-ease-out | 1/3 | 3/3 |
| animate | modal | no-transition-all | 3/3 | 3/3 |
| animate | modal | no-layout-animation | 3/3 | 3/3 |
| animate | modal | no-scale-from-zero | 3/3 | 3/3 |
| animate | modal | reduced-motion | 3/3 | 3/3 |
| animate | modal | max-duration | 3/3 | 3/3 |
| animate | sortable-table | no-transition-all | 3/3 | 3/3 |
| animate | stagger | no-ease-in | 3/3 | 3/3 |
| animate | stagger | enter-ease-out | 2/3 | 3/3 |
| animate | stagger | no-transition-all | 3/3 | 3/3 |
| animate | stagger | no-layout-animation | 3/3 | 3/3 |
| animate | stagger | no-scale-from-zero | 3/3 | 3/3 |
| animate | stagger | max-duration | 0/3 | 3/3 |
| animate | tabs | no-ease-in | 3/3 | 3/3 |
| animate | tabs | no-transition-all | 3/3 | 3/3 |
| animate | tabs | no-layout-animation | 3/3 | 3/3 |
| animate | tabs | no-scale-from-zero | 3/3 | 3/3 |
| animate | tabs | reduced-motion | 0/3 | 3/3 |
| animate | tabs | max-duration | 3/3 | 3/3 |
| animate | tabs | no-keyframes | 3/3 | 3/3 |
| animate | toast | no-ease-in | 3/3 | 3/3 |
| animate | toast | enter-ease-out | 2/3 | 1/3 |
| animate | toast | no-transition-all | 3/3 | 3/3 |
| animate | toast | no-layout-animation | 3/3 | 3/3 |
| animate | toast | no-scale-from-zero | 3/3 | 3/3 |
| animate | toast | reduced-motion | 1/3 | 3/3 |
| animate | toast | no-keyframes | 2/3 | 3/3 |

## No code or errors

| Skill | Task | Condition | No code | Errored |
| --- | --- | --- | --- | --- |
| animate | drag-sheet | with-skill | 1 | 0 |
