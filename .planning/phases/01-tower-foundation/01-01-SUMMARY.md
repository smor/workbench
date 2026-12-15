# Phase 1, plan 01: Foundation — summary

**Built 2026-12-15** on `wb/tower-1-foundation`.

## What exists now

- `workbench.json` takes a `tower` section (`repos`, `project`, `owner`, `nights`), validated key by key
  (`towerProblems` in `src/config.ts`); night history paths are expanded (`~`). workbench has its own
  `workbench.json` with the three repos, project 3 and the three night jobs.
- `src/tower/host.ts`: the `TowerHost` port. Reads: `project(owner, number)` (GraphQL `TowerProject`, paginated
  by gh, drafts skipped, field values and single-select option ids) and `openItems(repo)` (REST issues and pulls:
  labels, issue type, author, the reviewers asked). Writes `addItem` and `setField` are declared and throw until
  phase 2. A failed read is a `ReadError`.
- `src/tower/plan.ts`: `Change` (`add-item`, `set-field`, keyed by content), `describe`, `apply` (resolves item ids,
  a new item's included; a failed change is reported, the others still run).
- `src/tower/index.ts`: `tower(cfg, {dry, now, host, log, rules})`, `RULES` (empty), `snapshot`. Exit 0, 1 when a
  write failed, 2 when a read failed (before any write) or there is no tower section. `wb tower [--dry]` in the CLI.
- `test/fake-github.ts`: a `Run` answering `gh api` calls from answers in the real shapes (invented contents:
  smor/507 is private), recording writes; an unanswered call throws.

## Deviations from the plan

- The snapshot lives in `src/tower/index.ts`, not a separate `snapshot.ts` (a dozen lines).
- Fixtures are built by `projectPages` and `repoAnswers` in the real shapes instead of trimmed recordings: the
  recorded answers held private titles from smor/507.
- `Change` has only the two kinds phase 2 needs; later phases add theirs.

## Verified

- Gate: `pnpm typecheck && pnpm test && pnpm build && git diff --exit-code dist/`: 84 tests pass (16 new), 0 skipped.
- On the Mac against the real project: `node bin/wb.ts tower --dry` → "Tour de contrôle: 210 items, 199 open in 3
  repos, 0 changes (dry run: nothing written)", exit 0, in about 14 s; `node bin/wb.ts tower` the same, nothing
  written.

## Review

A fresh reviewer gave **pass**, with no blocking findings. Nits fixed:
- `wb tower` refuses an unknown flag. Before, `--dyr` would have meant a real run.
- An answer of an unexpected shape is a failed read (exit 2), not a crash.
- A repo listed twice in `tower.repos` is refused (the comparison ignores case).
- The fake GitHub sees every kind of write: `--method`, REST calls with fields, and mutations.
- One test now asserts the exact message.

Nits left for later:
- the fake returns every page whatever the cursor (the live run covers pagination);
- no option check for a numeric value sent to a single-select field;
- errors go to stdout;
- `gh` and `why` are now exported from the package.
