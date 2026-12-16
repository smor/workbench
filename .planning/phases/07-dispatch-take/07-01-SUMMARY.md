# Phase 7, plan 01: Take — summary

**Built 2026-12-16** on `wb/dispatch-7-take`, on top of phase 6 (#26).

- `wb dispatch --take`: `taken:local` first (the lock), then `line add issue-<n> --kind issue|research --title …
  --note …` in the repo's checkout with its own wb (`/bin/zsh -lc`, the title single-quoted), then one comment in
  French (Paris time). A failed job or comment removes the lock again; exit 1.
- `dispatch` in workbench.json (`machine`, `repos: {dir, wb}`), checked by config.ts; a repo missing there waits
  with its reason. smor/507 is left out: its own line has other kinds and no `--title` (request smor/507#63).
- Lane and session id are not in the comment yet: they exist from phase 8.
- Gate: 152 tests pass, 0 skipped, one of them running the real `wb line add` with a hostile title and reading the
  line file. Fresh reviewer: one blocking finding (507's line), fixed by leaving 507 out and making unconfigured
  repos wait; re-checked: pass.
