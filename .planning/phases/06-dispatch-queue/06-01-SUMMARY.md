# Phase 6, plan 01: The queue (`wb dispatch --dry`) — summary

**Built 2026-12-16** on `wb/dispatch-6-queue` (the plan is PR #25).

- `src/dispatch/queue.ts`: the pure queue (order, skip reasons, the owner check, the one-job cap, heavy and the
  governor). Added to the plan: an Effort `milestone` waits (#12 itself carries `ready-for-agent` + `go`).
- `src/dispatch/host.ts`: one GraphQL call per repo (`DispatchCandidates`): the `go` issues with labels, Priority,
  Effort and the last 100 label events; the open `taken:local` issues.
- `wb dispatch [--dry]`: prints the queue, quiet when empty; exit 2 on a failed read. Takes nothing yet.
- Gate: 145 tests pass, 0 skipped (8 in `test/dispatch.test.ts`). `--dry` on the Mac: takes smor/nurbs-ts#510;
  #12 waits (milestone), nurbs-ts#313 waits (where:cloud), nurbs-ts#517 after #510.
- Fresh reviewer: pass. Nits fixed: the message when the label's adder is unknown, the governor read only for a
  heavy issue, no tower section on stderr, tests through the fake for a removed label. Left: more than 100 `go`
  issues in one repo are cut without a warning.
