# Changelog

A repository gets these changes when it bumps its pin (`"@smor/workbench": "github:smor/workbench#<tag>"`).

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
