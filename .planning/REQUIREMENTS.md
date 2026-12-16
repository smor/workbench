# Requirements: `wb tower` (smor/workbench#12, phase 1)

Each requirement is a point of #12's "Wanted", with the test that proves it (#12, "Tests"). IDs are used by
ROADMAP.md and the plans.

| ID | #12 | Requirement | Proven by |
| --- | --- | --- | --- |
| TOWER-00 | — | `workbench.json` takes a `tower` section (`repos`, `project`, `nights`); `wb tower` reads the project and its items through the forge adapter; a fake GitHub replays recorded answers in tests. | `test/tower.test.ts`: config accepted and refused; snapshot read from the fake |
| TOWER-01 | 1 | Adds to project 3 every open issue and PR of `tower.repos` that it lacks. | an issue missing from the fake project is added once, a second run adds nothing |
| TOWER-02 | 2 | Computes Prochain pas for each open item: `needs-author`, `where:owner`, a PR requesting smor's review, or Status In review → Moi; `ready-for-agent` → Agent; `blocked` or `request` → Autre dépôt; type Nightly or label `nightly` → Nuit; else Rien. The first rule that matches wins (the order above). | one case per rule, and two labels at once (`needs-author` + `ready-for-agent` → Moi; `ready-for-agent` + `blocked` → Agent) |
| TOWER-03 | 3 | One permanent issue per night job (type Nightly, label `nightly`, pinned, never closed). After each night: its project fields (Résultat Vert/Rouge, Dernière nuit, Tests, Échecs), its body rewritten with the last 14 nights (date, commit, counts, duration, report), a comment only when the colour changes. | created once then updated; a comment on green → red and red → green, none on red → red |
| TOWER-04 | 4 | For each red test, opens "Nuit rouge : ‹test›" in P0 with label `nightly`, or comments the open issue with that title. | one issue per red test across two nights; a second run the same night comments nothing more |
| TOWER-05 | 5 | Posts a project status update (On track / At risk / Off track, one line). | the status chosen for each case; none posted when the line is the same as the last one |
| TOWER-06 | 6 | Résultat "Pas tourné" when Dernière nuit is older than 36 h. | at 36 h + 1 min, not at 35 h 59 min |
| TOWER-07 | 7 | `wb tower --dry` prints every change it would make and changes nothing. | the fake records no write call under `--dry`, for every kind of change |
| TOWER-08 | — | Runs at the end of each night (a `night` job of workbench, installed by `wb schedule`) and on demand; README documents it. | `wb schedule --print tower` renders the agent; README section present |

## Acceptance of the phase (from #12, phase 1 part)

```
pnpm typecheck && pnpm test && pnpm build && git diff --exit-code dist/ && wb tower --dry
```

passes on the Mac against the real project, and the owner sees in the GitHub app: "Nuits" with three lines dated
today, green or red, and "À moi" listing what waits for the owner.

# Requirements: `wb dispatch` (smor/workbench#12, phase 2)

Points 8 to 14 of #12, with the owner's decisions of 2026-12-15 (`ready-for-agent` is the visa, `go` the start,
`taken:local` / `taken:cloud` the lock, 1 agent on the Mac) and 2026-12-16 (`research` is taken like any task; the
`where:*` and `heavy` labels exist in the three repos).

| ID | #12 | Requirement | Proven by |
| --- | --- | --- | --- |
| DISPATCH-01 | 9 | Reads the open issues of `tower.repos` that carry both `ready-for-agent` and `go`, in Priority order (P0, P1, P2, P3, none; then oldest), Priority from the issue-field REST API. | `test/dispatch.test.ts`: P0 before P1 before an older P2; no Priority last |
| DISPATCH-02 | 10 | Takes an issue only if the timeline shows smor added both `ready-for-agent` and `go` (the last add of each), and it carries none of `where:cloud`, `where:owner`, `blocked`, `needs-author`, `parked`, `inspiration`, `experiment`, `taken:local`, `taken:cloud`. `research` is taken (no code, findings only). | one case per skip reason; a label added by another login starts nothing |
| DISPATCH-03 | 11 | At most one job in progress on the Mac across the repos (issues carrying `taken:local`); a `heavy` issue also waits for a governor slot. | the second waits with its reason; `heavy` waits when the slots are full |
| DISPATCH-04 | 14 | `wb dispatch --dry` prints the queue in order and the reason each other issue is skipped, and writes nothing. | the fake records no write under `--dry` |
| DISPATCH-05 | 12 | On take: label `taken:local`, one comment (machine, lane, session id, local time), a job queued in that repo's line (`wb line add issue-<n> --kind <kind> --title …`). | one comment per take; the line has the job |
| DISPATCH-06 | 12 | The job is driven without a person: each step `wb line next` prints is run as a headless Claude Code agent in the lane (builder, then a fresh reviewer), until the review passes; then a branch and a PR `Fixes #n` (draft as soon as there is a commit), never a landing PR, never a merge. A `research` job ends with its findings in the issue and no PR. | a fake agent runner: build → review blocking → fix → review pass → PR; the PR body starts with `Fixes #n` |
| DISPATCH-07 | 13 | Removing `go` or `ready-for-agent`, or adding `parked`, parks the job at its next step with one comment and removes `taken:local`; adding `go` back resumes it and puts `taken:local` back. | park at the next step, resume, one comment each |
| DISPATCH-08 | 12 | `taken:local` is removed when the job fails (one comment with the reason), or its PR is merged or closed. | removed on failure, merge and close |
| DISPATCH-09 | 8 | A launchd job every 10 minutes (`wb schedule`, `at` every 10 minutes), quiet when there is nothing to do. | `wb schedule --print dispatch`; a run with an empty queue prints nothing |

## Acceptance of the part (from #12)

```
pnpm typecheck && pnpm test && pnpm build && git diff --exit-code dist/ && wb tower --dry && wb dispatch --dry
```

passes, and the owner, from the phone: a small P0 test issue with `ready-for-agent` and `go` gets a "taken" comment
within 10 minutes and a PR within the hour; removing `go` from a running issue stops it at its next step, adding it
back resumes it.
