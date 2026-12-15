# Phase 3: One issue per night job — context

## Domain

#12 points 3 and 6: each night job has one permanent issue that the "Nuits" view shows, with the last night's
result in its project fields and the last 14 nights in its body.

## Decisions

- **The source is a history line per night**, one JSON line appended by the job:
  `{at, ref, tip, green, minutes, files, red, tests, failures, redTests}`. `wb nightly` (`src/nightly.ts`) gains
  `tests` (test cases run), `failures` (red test cases) and `redTests` (their names, at most 50) in this phase;
  readers accept older lines without them (Tests and Échecs left empty). The run-failed line (`tip: null`) is red
  with `failures: null`.
- **507's two jobs** are 507's code (`pnpm 507 nightly`, `pnpm 507 shadow`). 507's nightly already writes the old
  shape. This phase opens a request issue in smor/507 (request form headings) asking both jobs to append the new
  line; its acceptance: `tail -1 ~/dev/507/.cache/{nightly,shadow}/history.jsonl` has `green`, `tests`, `failures`.
  The waiting goes into workbench's sentinels file (AGENTS.md, "Waiting on another project"). Until shadow writes
  one, its issue says "Pas tourné: no history line yet" (STATE.md, question 1).
- **Finding the issue**: in the job's repo, an issue (open or closed) whose body holds the marker
  `<!-- wb-night-job: <job> -->`. The title is free (created as "Nuit : <job> (<repo name>)"), so the owner can
  rename it. Missing → created with type Nightly and label `nightly` (label ensured in the repo), then pinned, then
  added to the project. Found closed → reopened (never closed).
- **Fields** from the last line: Résultat Vert / Rouge, Dernière nuit (the date of `at` in the Mac's time zone),
  Tests, Échecs. Résultat "Pas tourné" when `now - at > 36 h` (strictly), or when there is no line.
- **Body**: written between `<!-- wb-night-body -->` markers (text outside them is kept): a table of the last 14
  nights, newest first: date, commit (linked), green/red, tests, failures, minutes, report (the local path, STATE.md
  question 2).
- **Comment only when Résultat changes** (Vert ↔ Rouge ↔ Pas tourné), compared with the project field before the
  run: one line, e.g. "Rouge depuis la nuit du 2026-12-15 (eb76b0c) : 2 échecs".
- **Prochain pas** of these issues is Nuit (phase 2's rule, via type and label).

## Canonical refs

- `src/nightly.ts` (`summarise`, the history line), `test/nightly.test.ts`.
- GraphQL `pinIssue`, `updateIssue` (`issueTypeId`), REST `PATCH repos/{repo}/issues/{n}` (body, state),
  `POST repos/{repo}/labels`.
