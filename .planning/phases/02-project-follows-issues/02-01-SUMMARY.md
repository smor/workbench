# Phase 2, plan 01: The project follows the issues — summary

**Built 2026-12-15** on `wb/tower-2-follow`.

## What exists now

- `src/tower/rules/follow.ts`: `nextStep(open, item, owner)` (first match wins) and `follow(owner)`, the rule that
  adds every open issue and PR of `tower.repos` the project lacks and sets "Prochain pas" where it differs.
  `rules(tower)` in `src/tower/index.ts` runs it by default.
- `src/tower/host.ts`: `addItem` (`addProjectV2ItemById`) and `setField` (`updateProjectV2ItemFieldValue`, the
  value by field type: option id, `-F` number, date, text). A write fails on a non-zero exit, GraphQL `errors` (with
  exit 0 too) or output that is not JSON. `Open.draft` is read from the pulls list.

## Deviation from the plan, a question for the owner

The review rule ("a PR that requests smor's review → Moi") never matches here: all 21 open PRs are opened as smor,
and GitHub can't ask a PR's author for a review. As written, every PR waiting for the owner's merge would be Rien.
Built with the recommended reading: **an open PR that is not a draft → Moi** (the owner merges every one). Asked
the owner on 2026-12-15; STATE.md, question 4.

## Verified

- Gate: `pnpm typecheck && pnpm test && pnpm build && git diff --exit-code dist/`: 107 tests pass, 0 skipped.
- Real writes tried once each on the real project, 2026-12-15: Prochain pas of smor/workbench#12 set to Agent;
  smor/workbench#19 added and set to Moi.
- `node bin/wb.ts tower --dry` on the Mac: 211 items, 200 open, 202 changes. 4 items added; Prochain pas → Rien 120,
  Agent 32, Moi 24, Autre dépôt 22.
- A fresh reviewer: one blocking finding (the PR rule above, now the question), nits fixed: GraphQL errors and
  non-JSON answers tested, every field type's write tested, the refusal test simplified, the header updated.
