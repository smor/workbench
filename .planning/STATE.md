# State

**Milestone:** smor/workbench#12, phase 1 (`wb tower`)
**Status:** phase 2 built (2026-12-15), in review
**Current phase:** 2, The project follows the issues: built on `wb/tower-2-follow` (02-01-SUMMARY.md). Phase 1 is on
main once #19 merges (#16 merged into the plan's branch after the plan had landed).
**Next step:** the owner answers question 4 and merges #19 then phase 2's PR; the first real `wb tower` run follows;
then phase 3 on `wb/tower-3-nights`.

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
