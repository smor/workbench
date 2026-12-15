# Phase 5, plan 01: Status update, schedule, docs — summary

**Built 2026-12-15** on `wb/tower-5-status`.

## What exists now

- `src/tower/rules/status.ts`: the project's status update. Off track when a night job did not run (no line, or one
  older than 36 h) or was red two nights running (the line before red and dated the previous day where the Mac is);
  At risk when one was red; On track otherwise. The line names each job, the worst first, with its failures (the red
  files on an older line). Posted with `createProjectV2StatusUpdate` only when the status or the line differs from the
  project's newest update (`statusUpdates(first: 1, orderBy: CREATED_AT DESC)`).
- `workbench.json`: `night` runs `node bin/wb.ts tower` at 07:00 (`local.workbench.tower`, log
  `.cache/workbench/tower/launchd.log`). The owner installs it: `pnpm wb schedule --install tower`.
- README: a "Control tower" section; the status table.

## Verified

- Gate: 136 tests pass, 0 skipped. A schedule test renders the agent from this repo's real workbench.json.
- `node bin/wb.ts tower --dry` on the Mac: OFF_TRACK, "nurbs-ts nightly : rouge 2 nuits de suite · 507 nightly :
  rouge 2 nuits de suite · 507 shadow : pas tourné". 507 shadow stays "pas tourné" until smor/507#59.
- A fresh reviewer: one blocking finding, fixed (a gap or a same-night rerun counted as two nights). Not verified:
  whether GitHub rewrites a status body; the second run after the first real post will show it.

## Left

- The owner's check from the phone the morning after (05-01-PLAN.md, checkpoint).
- Step 5 bis (owner's decision, 2026-12-15): the `fix-conflicts` button.
