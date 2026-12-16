# State

**Milestone:** smor/workbench#12. Phase 1 (`wb tower`) on main, 2026-12-15 (#19 to #23; hourly since #24). Phase 2
(`wb dispatch`) planned 2026-12-16 (phases 6 to 10 of ROADMAP.md).
**Status:** phase 2 planned, not started
**Next step:** the owner reads the plan (questions 5 and 6 below); phase 6 (`wb dispatch --dry`, read only) starts on
`wb/dispatch-6-queue` right away, since it writes nothing and does not depend on those answers.

## Open questions for the owner

Each has a recommended answer that the plans follow until the owner says otherwise.

1. **507's shadow run: what is green?** It writes `meta.json` and `report.json`, no pass/fail line. Recommended: a
   request issue in smor/507 (phase 3) asks both 507 night jobs to append the shared history line
   (`{at, tip, green, minutes, tests, failures, redTests}`); until it lands, `wb tower` shows that job as
   "Pas tourné" with a note in its issue body saying why.
2. **"Report link" in the night issue body.** The reports are local files on the Mac. Recommended: the body shows
   the commit link and the report's local path; the red tests are in their "Nuit rouge" issues.
3. **Status update rule.** Recommended: Off track when a night job is "Pas tourné" or red two nights in a row; At
   risk when one is red; On track otherwise.

4. **Which PRs are "Moi"?** Agents open PRs as smor, and GitHub can't ask a PR's author for a review, so the rule
   "a PR that requests smor's review" never matches. Recommended, and built: an open PR that is not a draft → Moi.

5. **Who drives a dispatched job's agents?** Recommended, and planned (phase 8): `wb` runs each step of the line as
   its own headless `claude -p` session in the lane (builder, then a new session as reviewer), so code decides the
   steps and the review is always fresh. The other way, one long Claude session per job that runs the line itself,
   is simpler but lets the model skip steps.
6. **What a headless agent may do without asking.** Recommended: `--permission-mode auto`, the mode the project's
   threads already run in on the Mac, with each repo's `.claude/settings.json` deny list (no hook bypass, no force
   push, no merge) still binding. Nothing is merged: the job ends at a PR you merge.

## Decisions log

- 2026-12-15, the owner: one small PR per phase, short branches, no milestone branch (PROJECT.md).
- 2026-12-15, the owner said "go" before the plan PR merged: phase 1's PR is stacked on the plan's branch.

- 2026-12-16, the owner: `wb tower` hourly (#24); `research` + `ready-for-agent` is taken like any task (smor/.github
  PR 10); the `where:*` and `heavy` labels exist in the three repos (smor/.github PR 9); plan phase 2 now.

## Blockers

None.
