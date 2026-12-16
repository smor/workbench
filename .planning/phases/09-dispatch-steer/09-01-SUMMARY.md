# Phase 9, plan 01: Steer — summary

**Built 2026-12-16** on `wb/dispatch-9-steer`, on top of phase 8 (#28). The phase's CONTEXT is on the plan branch (#25).

- Before each step of a job (and so on every run that resumes one), `drive` reads the issue's labels
  (`DispatchHost.labels`, one REST call). `go` or `ready-for-agent` gone, or `parked` added: the job is parked in the
  line, one comment ("En pause : `go` retiré. …"), `taken:local` removed. A running agent is never killed: the pause
  comes at the step's end.
- Resume: the issue with its labels back is a candidate like any other; `take` sees the parked job and comments
  "Repris …" instead of the first comment; `drive` re-queues it (`L.answer`) and the line restores its lane's work.
  This also resumes a job parked by a failure once the owner removes `needs-author`.
- Release: already in phase 8 (the PR or the findings remove `taken:local`; research now removes `go` too, so the
  same question is not studied twice).
- A job parked with its PR open is not resumed when `go` comes back: one comment (comment on the PR, or close it and
  `wb line skip` the job), `go` and `taken:local` removed. A research job taken again runs a new study.
- Fresh reviewer: one blocking finding (a PR's job resumed into a second commit), fixed; nits fixed (the comment
  after `parked`, the latest job of a key everywhere).
- Tests: go removed after the first build pauses the job, then go back resumes it to its PR (one job in the line);
  the resume comment; `steered`. the PR case. Gate: 163 tests.
