# Phase 9: Steer — context

## Domain

#12 points 12 (release) and 13 (park, resume), from the phone, with labels alone.

## Decisions

- **Checked before each step** (phase 8's loop) and on every 10-minute run: the issue still has `ready-for-agent`
  and `go`, and not `parked`. If not: `wb line park issue-<n>` at the step's end (a running agent is not killed),
  one comment "En pause : `go` retiré.", `taken:local` removed.
- **Resume:** a parked `issue-<n>` job whose issue has both labels again (added by smor) and no `taken:*`: the
  dispatcher takes it like a new one (phase 7), but the line resumes it on its lane (`wb line resume`), one comment
  "Repris.".
- **Failure:** an agent exits non-zero, a step passes 90 minutes, or 3 fix rounds stay red: one comment with the
  reason and the log path, `taken:local` removed, `needs-author` added, the job parked.
- **PR merged or closed:** the next run sees it (the issue closed, or the PR's state) and removes `taken:local`.

## Canonical refs

- `wb line park|resume`; phase 7's take.
