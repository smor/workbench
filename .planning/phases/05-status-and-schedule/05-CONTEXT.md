# Phase 5: Status update, schedule, docs — context

## Domain

#12 point 5, and "end of each night and on demand": the project's one-line status, `wb tower` scheduled, the
README, and the acceptance on the Mac.

## Decisions

- **Status** (STATE.md question 3, recommended): Off track when a night job is Pas tourné or red two nights running;
  At risk when one is red; On track otherwise. The line names what drives it, e.g. "At risk : 507 nightly rouge
  (2 échecs) · nurbs-ts vert · shadow vert". Posted with `createProjectV2StatusUpdate` only when the status or the
  line differs from the project's last status update, so on-demand runs do not repeat it.
- **Schedule**: workbench's `workbench.json` `night` gets `{ "job": "tower", "at": "07:00", "run": "node bin/wb.ts
  tower" }`. 07:00 is after the three jobs (23:30, about 01:00 and 03:30, each under an hour). `wb schedule --install
  tower` installs `local.workbench.tower`. A night that ran late is caught by the next run or by hand.
- **On demand**: `pnpm wb tower` in ~/dev/workbench, or from a session.
- **README**: a "Control tower" section (what it writes, the Prochain pas rules, the night line, `--dry`), and the five
  tower PRs in the status table.

## Canonical refs

- `src/schedule.ts`, `src/cli.ts` `jobsOf` (a night job with `run`).
- GraphQL `createProjectV2StatusUpdate(input: {projectId, status, body})`, `projectV2.statusUpdates(last: 1)`.
