# Phase 8: Drive — context

## Domain

#12 point 12, second half: the job goes from queued to a PR with no person, under the line's rules.

## Decisions (open question 5 and 6 in STATE.md; the plan follows the recommendations)

- **wb drives, agents do one step each:** `wb dispatch` runs `<wb> line next` in the repo; for each step it starts
  `claude -p "<the step's prompt>" --model <agents model> --permission-mode auto --output-format json` in the lane,
  waits for it, then runs `line next` again. The builder and the reviewer are always separate sessions, so the
  review is fresh. Code decides the steps; the model only does them.
- **Prompts** are files in `src/dispatch/prompts/` (build, fix, review, research), each naming the issue, the
  repo's AGENTS.md, the gate, and "report with `wb line built` / `wb line review`".
- **The end:** review passed → `wb commit` in the lane (the line already does it) → push `issue/<n>-<slug>` → a PR
  `Fixes #n`, the PR template's headings, assigned to smor; draft from the first commit, ready when the review
  passed. Never `wb land`, never a merge: the owner merges (#12, out of scope).
- **research:** the agent writes its sources and findings as one comment on the issue, then `needs-author` is
  added and `taken:local` removed; no branch, no PR.
- **Limits:** one agent at a time (the Mac's rule); a step that runs past 90 minutes is stopped and the job fails
  (phase 9 says how); at most 3 fix rounds, then fail.
- **Session id** of each step is written in the job's note and the first one in the "taken" comment.

## Canonical refs

- `src/line.ts` `next`, `nextStep`; `agents` in config.ts; `claude --help` (`-p`, `--permission-mode`,
  `--output-format json`).
