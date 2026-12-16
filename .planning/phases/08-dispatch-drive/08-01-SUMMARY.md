# Phase 8, plan 01: Drive — summary

**Built 2026-12-16** on `wb/dispatch-8-drive`, on top of phase 7 (#27). The phase's CONTEXT is on the plan branch (#25).

- `src/dispatch/drive.ts`: after `--take`, the job goes from queued to a PR. The steps come from the line's own
  `nextStep` (workbench's library on the repo's line file), not from `<wb> line next` in the repo: that one would
  land a committed job on main, and dispatch must only open a PR.
- Each agent step is its own `claude -p --permission-mode auto --output-format json` in the lane, 90 minutes at
  most; prompts are in drive.ts (build, fix, review, research), not separate files.
- Departure from the line: after blocking findings and a green fix, a new reviewer always looks again (the line
  would commit on green gates alone). AGENTS.md, Review.
- The PR body follows the template headings (Fixes, Changes from the builder's report, Tests). It opens ready, not
  as a draft: it only exists after the pass.
- Session ids go to the job's journal (`dispatch.log`), not to the comment; phase 9 shows them.
- research: findings.md posted as one comment, `needs-author`, lock removed, job parked.
- Failure, including anything thrown on the way: one comment, `needs-author`, lock removed, job parked.
- After the PR: one comment with the link; `go` and `taken:local` removed, so the Mac is free and the issue is not
  taken again.
- No free lane, or the repo's line paused: the lock stays; the next run sees the issue running and, its job still
  queued or active in the line, drives it again (`resumable`). One run at a time: `dispatch.pid` in the governor's
  folder (launchd never overlaps a job; this covers a run by hand).
- The check runs with 60 minutes, not the shell's 2.
- Known, left as is: while an agent works, the job is active in the repo's own line, so a `wb line next` run there
  by hand could commit and land it; `commitJob` rebases on the local main, which dispatch does not fetch; a second
  run on an existing `issue/` branch is refused by the push (no force) and fails cleanly.
- Tests: a real repo with a bare origin, the real line and lanes, fake agents, `gh` faked: build → blocking review →
  fix → second review → PR (the pushed commit carries Tested-Tree; main untouched); 3 red rounds fail cleanly;
  research; a paused line then resumed; a thrown error; one run at a time; verdict parsing, branch slug, check command.
