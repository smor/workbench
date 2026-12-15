# State

**Milestone:** smor/workbench#12, phase 1 (`wb tower`)
**Status:** phase 3 built (2026-12-15), in review
**Current phase:** 3, One issue per night job: built on `wb/tower-3-nights` (03-01-SUMMARY.md). Phases 1 and 2 are on
main (#19, #20); phase 2's first real run made 205 changes, the second none.
**Next step:** the owner merges phase 3's PR; its first real run opens the three night issues; then phase 4 on
`wb/tower-4-red`. 507 writes its night line when smor/507#59 is done.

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

## Decisions log

- 2026-12-15, the owner: one small PR per phase, short branches, no milestone branch (PROJECT.md).
- 2026-12-15, the owner said "go" before the plan PR merged: phase 1's PR is stacked on the plan's branch.

## Blockers

None.
