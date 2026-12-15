# Phase 2: The project follows the issues — context

## Domain

#12 points 1 and 2: add what the project lacks, and compute Prochain pas. The first phase that writes to GitHub.

## Decisions

- **Prochain pas, first match wins**, in #12's order:
  1. Moi: label `needs-author` or `where:owner`; a PR whose requested reviewers include `tower.owner`; Status In review.
  2. Agent: label `ready-for-agent`.
  3. Autre dépôt: label `blocked` or `request`.
  4. Nuit: issue type Nightly or label `nightly`.
  5. Rien: otherwise.
  So `needs-author` + `ready-for-agent` is Moi, and `ready-for-agent` + `blocked` is Agent (the visa wins over the
  wait; the owner can read "Agent" as "an agent will take it once unblocked"). Phase 2 of #12 (`wb dispatch`) skips
  `blocked` anyway.
- **Only open items** of `tower.repos` are computed. A closed item keeps its value (the views filter `is:open`).
- **Adding items**: `addProjectV2ItemById(projectId, contentId)` for every open issue and PR of the repos that has no
  item. The new item gets its Prochain pas in the same run (apply resolves the id returned by the add).
- **Items of other repos** in the project are left alone.
- **First real run** sets Prochain pas on about 194 items. The PR shows the `--dry` output of that first run (counts
  per value), so the owner sees it before merging.

## Canonical refs

- GraphQL mutations `addProjectV2ItemById`, `updateProjectV2ItemFieldValue` (single select: `{singleSelectOptionId}`).
- 01-CONTEXT.md (plan/apply, content keys).
