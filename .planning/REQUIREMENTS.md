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
