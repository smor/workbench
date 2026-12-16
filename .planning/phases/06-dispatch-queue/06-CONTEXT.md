# Phase 6: The queue (`wb dispatch --dry`) — context

## Domain

#12 points 9, 10, 11 and 14: which issue the Mac takes next, and why each other one waits. Read only.

## Decisions

- **Candidates:** open issues of `tower.repos` carrying both `ready-for-agent` and `go`. One GraphQL query per repo
  (operation `DispatchCandidates`): `issues(labels: ["go"], states: OPEN)` with labels, issue type, created date,
  `issueFieldValues` (Priority) and `timelineItems(itemTypes: [LABELED_EVENT, UNLABELED_EVENT], last: 50)` with the
  actor's login. #12 said "the repo REST issue-field API"; GraphQL gives the same values in one call per repo instead
  of three per issue (the Mac has the owner's user token, so GraphQL is allowed there).
- **Who labelled:** an issue counts only if the last `LabeledEvent` of `ready-for-agent` and of `go` were both by
  `tower.owner`, and no `UnlabeledEvent` came after.
- **Order:** Priority P0, P1, P2, P3, then no Priority; then the oldest (`createdAt`); then the repo order of
  `tower.repos`.
- **Skipped, each with its reason:** `where:cloud` (the cloud's), `where:owner` (yours), `blocked`, `needs-author`,
  `parked`, `inspiration`, `experiment`, `taken:local` or `taken:cloud` (running), a label added by someone else.
  `research` is taken (the owner's decision, 2026-12-16): its job is the study, no code.
- **Cap:** one issue carrying `taken:local` across the repos means the Mac is busy: every candidate waits ("the Mac
  runs smor/507#58"). `heavy` also waits while the governor has no free slot (`holders(governor.dir)` against
  `governor.slots`).
- **Output of `--dry`:** "Dispatch: N candidates in 3 repos" then "  take smor/nurbs-ts#508 (P0, opened 2026-12-15)"
  and one "  waits smor/507#58: where:cloud" per other; nothing at all when there is no candidate (the 10-minute run is
  quiet).
- **Where the code goes:** `src/dispatch/` (queue.ts pure, host.ts the GraphQL read through `forge.gh`, index.ts),
  `wb dispatch [--dry]` in cli.ts. Without `--dry` this phase prints the same and says "taking comes in phase 7".

## Canonical refs

- #12 "Wanted" 8 to 14 and "Tests" (`test/dispatch.test.ts`).
- `src/tower/host.ts` (the gh port, `ReadError`), `test/fake-github.ts` (answers keyed by operation and repo).
- `src/governor.ts` `holders`.
