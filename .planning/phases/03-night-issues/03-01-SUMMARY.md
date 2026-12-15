# Phase 3, plan 01: One issue per night job — summary

**Built 2026-12-15** on `wb/tower-3-nights`.

## What exists now

- `src/nightly.ts`: the history line gains `tests` (test cases), `failures` (red test cases, or the red files when a
  red night has no red test, never 0 under a red; null when there is no report) and `redTests` (first 50), and
  `report`. README documents the line.
- `src/tower/history.ts`: `readHistory(path)`, the last 14 nights; a missing file, a torn line or a line without a
  date are skipped.
- `src/tower/rules/nights.ts`: the night issue rule (03-CONTEXT.md): found by its marker, opened with type Nightly and
  label `nightly` (label created once per repo when missing), pinned, added as Nuit, reopened if closed; Résultat,
  Dernière nuit, Tests, Échecs (emptied when the last line has no count); Pas tourné past 36 h; the body's table of
  the last 14 nights between markers, the owner's text kept; a comment only when Résultat changes.
- `src/tower/plan.ts`: new changes (`clear-field`, `ensure-label`, `create-issue`, `edit-issue`, `pin`, `comment`);
  an issue opened in the run is named by a placeholder until apply knows its number; when GitHub refuses to open it,
  what follows on it fails with "the issue was not opened".
- `src/tower/host.ts`: `nightRepo` (GraphQL `TowerNights`: the label, the pinned issues, the `nightly` issues),
  `clearField`, `createLabel`, `createIssue` (REST, with `type` and `labels[]`), `editIssue`, `comment`, `pin`.
- smor/507#59: the request for 507's nightly and shadow to write the same line (the `request` label does not exist
  in 507 yet); watched by `sentinels/waiting.json`, named in workbench.json.

## Deviations

- The report column shows the report only for the newest night (`latest.md` is rewritten every night).
- An open night issue missing from the project is added by the follow rule, not twice.

## Verified

- Gate: 119 tests pass, 0 skipped.
- `node bin/wb.ts tower --dry` on the Mac: the three night issues would be opened, pinned and added; nurbs-ts nightly
  Rouge, 507 nightly Rouge, 507 shadow Pas tourné (no history line yet); Dernière nuit 2026-12-15.
- A fresh reviewer: two blocking findings, both fixed (stale Tests/Échecs under a failed run, now emptied; "0 échecs"
  on a red night with no red test, now the red files). Nits fixed: one add per item, clearer cascade, the report
  column, the sentinel check. Left: the idempotence test builds the second run's body with `nightBody` instead of
  replaying the first run's write; `tests` counts skipped tests too.

## First real run of step 2 (2026-12-15)

`wb tower` with the follow rule only: 205 changes, 0 failed (Prochain pas: Rien 121, Agent 32, Moi 25, Autre dépôt
22; items added); a second run: 0 changes.
