# Phase 7: Take — context

## Domain

#12 point 12, first half: the lock, the one comment, the job in the repo's line. Nothing builds yet.

## Decisions

- **Config:** `dispatch` in workbench.json: `{ "machine": "mac", "repos": { "smor/507": { "dir": "~/dev/507",
  "wb": "pnpm 507" }, "smor/nurbs-ts": { "dir": "~/dev/nurbs-ts", "wb": "pnpm exec wb" }, "smor/workbench":
  { "dir": "~/dev/workbench", "wb": "node bin/wb.ts" } } }`. Each repo's own pinned wb runs its own line; a repo
  missing from `dispatch.repos` is skipped with a reason.
- **Order of writes:** 1. add `taken:local` (the lock; another dispatcher run sees it); 2. queue the job:
  `<wb> line add issue-<n> --kind <issue|research> --title "<title>" --note "smor/<repo>#<n>"` in `dir`; 3. one
  comment: "Pris sur le Mac (lane ‹n›), ‹heure de Paris›. Session : ‹id›. Retirer `go` le met en pause." If 2 or 3
  fails, the lock is removed and the failure printed (exit 1).
- **Job key:** `issue-<n>`, so the line, the branch and the issue name each other.
- **`wb dispatch --take`:** takes the first of the queue (the 10-minute run uses it in phase 10).

## Canonical refs

- `src/line.ts` `addJobs`, `take`; `wb line add` in cli.ts.
