# Phase 4, plan 01: A "Nuit rouge" issue per red test — summary

**Built 2026-12-15** on `wb/tower-4-red`.

## What exists now

- `src/tower/rules/red.ts`: for each job whose last night is red and less than 36 h old, one open issue
  `Nuit rouge : ‹test›` per red test (its red files when the line names no test), matched by exact title among the
  repo's open `nightly` issues (and once per repo when two jobs share a red test). New: type Bug, label `nightly`,
  Priority P0, in the project as Nuit; its body names the night, the commit and the job's night issue. Already open:
  one "Encore rouge" comment per night (a marker per night makes a second run quiet), and P0 again if it has no
  Priority (a failed write); a Priority the owner set is kept. More than 20 red tests: one issue per job,
  `Nuit rouge : ‹n› tests (‹job›)`, commented on the next flooded night whatever its count. Nothing closes them: the
  fix's PR does.
- `src/tower/host.ts`: Priority is the owner's issue field. TowerNights reads it (`repository.issueFields`) and each
  issue's value (`issueFieldValues`), the 100 open `nightly` issues updated last and the 30 closed ones updated last, with
  their last 30 comments. `setIssueField` writes it (`setIssueFieldValue`), tried on #12 (already P0).
- `src/tower/plan.ts`: `set-issue-field`.

## Verified

- Gate: 128 tests pass, 0 skipped.
- `node bin/wb.ts tower --dry` on the Mac: one issue for nurbs-ts, "Nuit rouge : test/testImplicit.cjs (fichier
  rouge)", P0, Nuit (its last line names a red file and no test).
- A fresh reviewer: two blocking findings, both fixed (a failed P0 write never repaired; a flood title with the date
  that opened a new P0 each night, now the CONTEXT's title). Nits fixed: open issues read apart from closed ones,
  50 issue fields, titles trimmed and cut by code point, tests for the default rules and the shared fake.
