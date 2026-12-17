# Changelog

A repository gets these changes when it bumps its pin (`"@smor/workbench": "github:smor/workbench#<tag>"`).

## v0.2.1 (2026-12-17)

No config key was removed or renamed: a `workbench.json` accepted by v0.2.0 is accepted by v0.2.1.

### Fixes
- `wb line ls`: a job in a lane counts its minutes to now, not to its last step, so it no longer shows "0 min".
- `wb dispatch`: an issue that already has an open PR (`Fixes #n`, or the job's own branch), even one opened by hand,
  is never taken again; the job parked on it waits for that PR's merge, `needs-author` and `taken:local` are removed,
  and `wb line ls` shows it with ↗ instead of as a question (#36). The candidates query now also reads open PRs.
- `wb nightly`: `latest.md` names every step the suite failed (from its `wb-summary` or `FAILED:` line) before the
  red tests, says so when no test failed, and `history.jsonl` records `failedSteps` (#11).

### CI
- The re-test-after-rebase test compares real paths, so it passes on macOS.

## v0.2.0 (2026-12-17)

No config key was removed or renamed: a `workbench.json` accepted by v0.1.0 is accepted by v0.2.0.

### Fixes a repository on v0.1.0 gets
- The line's lock lets only one process take over a stale lock (#14).

### New
- `wb tower`: the control tower project follows the issues of `tower.repos`, keeps one issue per night job, opens a
  "Nuit rouge" issue per red test and posts the project's status (#12, phase 1). New config key `tower`.
- `wb dispatch`: `--dry` shows the Mac's queue; `--take` locks the first `ready-for-agent` + `go` issue, queues it in its
  repository's line and drives it to a PR with headless agents; labels pause and resume a job; the commit is re-tested
  after its rebase, so the push runs no gate (#12, #32). New config key `dispatch`.
- `wb schedule` and `night[].at` accept `*:MM` (every hour) and `*/N` (every N minutes), besides `HH:MM`.

### CI
- macOS no longer makes a PR red when GitHub has no Mac free (#17).

## v0.1.0 (2026-11-30)

The first tag: config, governor, clean, schedule, lanes, commit, land (on main or through a landing PR), line,
nightly, sentinels, notify, status.
