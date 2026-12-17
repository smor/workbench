# workbench

The loop shared by smor's repos, as plain code: jobs on reused git worktrees, a machine-wide governor so parallel
work never swaps the machine, commits that land only as the tree their tests ran on, night jobs, and sentinels that
wait on another repo. A model is called at named steps (build, review); code decides everything else.

It started as 507's tooling (`pnpm 507 line`, `governor`, `commit`, `land`, `nightly`, `sentinels`). Everything about
507's models stays in 507; what was generic moves here, and each repo plugs in its own gate through `workbench.json`.

Design: [smor/workbench: design](https://claude.ai/artifact/LsnYwuNGAVcA9ReNjSgtGf).

## Status

| Part | State |
| --- | --- |
| `config`: workbench.json, defaults, env overrides | here (PR 1) |
| `governor`: slots shared by every repo on the machine, disk and memory guards (macOS and Linux) | here (PR 1) |
| `clean`: sweep leftovers by rule | here (PR 1) |
| `schedule`: night jobs as launchd agents (macOS) or systemd user timers (Linux) | here (PR 1) |
| `lanes`, `commit`, `land` | here (PR 2) |
| `line` (queue, take, park, built, review, next) | here (PR 3) |
| `nightly`, `sentinels`, `notify`, forge adapter | here (PR 4) |
| `affected` (tests a change can reach) | PR 6 |
| `status`: every repo's dirty trees, unpushed commits and pin drift | here (PR 7) |
| landing through a PR, for a main that takes nothing without one | here (PR 8) |
| `tower`: the control tower project follows the issues (#12, phase 1; plan in `.planning/`) | here: steps 1 to 5, run every hour |
| `dispatch`: a label starts work on the Mac (#12, phase 2; plan in `.planning/`) | steps 6 to 10: `wb dispatch --dry` shows the queue, `--take` locks the first, queues it and drives it to a PR, labels pause and resume it, every 10 minutes once installed |

## Use it in a repo

Pin a release tag, as any dependency:

```json
"devDependencies": { "@smor/workbench": "github:smor/workbench#v0.2.0" }
```

The compiled JavaScript is committed in `dist/` (CI checks it matches `src/`), so installing runs no build and needs
only Node 22.18 or later. Never link workbench from a sibling folder: a repo must get the same workbench on every
machine and in every lane until it bumps the tag. While developing workbench itself, `pnpm wb …` runs the TypeScript
sources directly.

Then add a `workbench.json` at the repo root (all fields optional):

```json
{
  "name": "507",
  "main": "main",
  "governor": { "slots": 3, "heavy": ["pnpm 507 check", "pnpm 507 test", "pnpm vitest"] },
  "clean": [
    { "glob": "$TMPDIR/507-chrome-*", "why": "Chrome profile (snapshot)" },
    { "glob": "$TMPDIR/507-snapshots/*", "olderThan": "1d", "why": "old snapshot" }
  ],
  "night": [
    { "job": "nightly", "at": "03:30", "run": "pnpm 507 nightly", "log": ".cache/nightly/launchd.log" }
  ],
  "notify": { "ntfy": "https://ntfy.sh/<topic>" }
}
```

An unknown key is an error, so a typo never falls back to a default silently.

## Commands

```
wb load                                     slots in use on this machine (every repo), free disk and memory
wb run [--heavy] [--label L] -- <cmd…>      run a command; under a slot with --heavy, or when it starts with a governor.heavy prefix
wb clean [--dry]                            sweep what workbench.json's clean rules match
wb schedule [<job>] [--print|--install|--remove] [--at HH:MM|*:MM|*/N]
wb config                                   the config in effect
wb lane <n> [--reset|--remove]              a reused worktree for jobs, on lane-<n>
wb commit <key> [--title T] [--body B] [--trailer 'K: v']… [--staged] [--onto B] [--no-rebase] [--dry] [--retest]
wb land [--branches 'lane-*'] [--untested]   on main, or through one landing PR (land.via pr)
wb line [ls|add|take|built|review|next|park|answer|move|skip|stage|pause|resume|lanes|land] …
wb tree                                     the git tree of this checkout's sources now
wb nightly [--ref main] [--forks n] [--no-notify]
wb sentinels [--offline] [--pull] [--hook] | wb sentinels done <id>
wb status [--offline] [--hook] [--strict]   every repo on this machine: dirty, unpushed, behind, worktrees, pin drift
wb tower [--dry]                            the control tower project follows the issues of workbench.json's tower.repos
wb dispatch [--dry|--take]                  what the Mac takes next: issues labelled ready-for-agent + go by the owner
wb cost [--month YYYY-MM] [--ref main]      what the agent jobs of one month cost, from their Agent-Cost trailers
```

## The line

Jobs go one at a time from queued to landed, each on a lane. One agent builds, a fresh one reviews, and code does the
rest: `wb line next`, run after every agent report, reads each lane's facts and prints one JSON line per job with its
next step (`build`, `fix`, `review`, `second-look`, `wait`), committing and landing by itself when the review passed.

| Step | Who | Command |
| --- | --- | --- |
| queue | owner | `wb line add <key…> [--kind k] [--title t] [--note n] [--top]` |
| take | main session | `wb line take <lane>`: prints the job, the lane's path and the builder's model |
| build | builder agent, in the lane | runs the repo's check until green, then `wb line built <key>` |
| review | fresh reviewer agent | `wb line review <key> pass\|blocking [--visual] [--note n]` |
| commit and land | `wb line next` | `wb commit` in the lane, then `wb land` |
| steer | owner | `park`, `answer`, `move`, `skip`, `pause`, `resume`, `lanes <n>` |

The repo's check writes the job's verdict where `line.check` says (default `.cache/workbench/jobs/<key>/check.json`):
`{ "ok": true, "at": "<ISO time>", "tree": "<wb tree>" }`, with `"quick": true` for a partial check. A check is current
only while `tree` is the lane's tree. Models come from `agents` (`builder` by job kind, with `default`; `reviewer`;
`secondLook`). A parked job keeps its lane; when another job takes the lane, its work is saved on `parked/<key>` and
put back when it is taken again.

## Commits and landings

`wb commit` in a lane stages the job's changes, runs the repo's `gate.typecheck` and `gate.affected` on exactly the
staged tree (everything else set aside), and commits only on green, with these trailers:

| Trailer | Says |
| --- | --- |
| `Workbench-Job` | the job (507's `Speedrun-Model` is accepted too) |
| `Tested-Affected` | `pass, <what ran> vs main <sha>` |
| `Tested-Tree` | the tree the gates ran on |
| from `.cache/workbench/run.json` and `--trailer` | `Task: smor/<repo>#<n>`, `Agent-Run`, `Model`, `Co-Authored-By`… |

`wb land` in the main checkout moves main only to a tree that was tested: when main moved since, the combined tree's
gates run in a scratch worktree first. `git log --grep` then answers what the machines did, and `git revert` undoes
it. The trailer names are the ones smor/.github's shared AGENTS.md lists.

### When main takes nothing without a PR

With `"land": { "via": "pr" }`, `wb land` (and `wb line next`) never move main and never push it. Every ready lane is
picked onto the remote's main in one scratch worktree (retested when main moved since its tests), pushed to
`land/<stamp>`, and one landing PR is opened through the forge adapter. It is merged at once when the repo requires no
check, else set to auto-merge (`land.merge`, `rebase` by default) and merged by the host once its checks pass. One
landing PR is in flight at a time (`.cache/workbench/landing.json`): the next round sees it merged, fast-forwards the
main checkout to the remote's main and marks its jobs landed. If the remote's main moves before it merges, it is
closed and landed again, retested, on the new main, so what merges is always a tree that was tested. Commits on the
local main that the remote lacks stop the round: they too go through a PR.

```json
"land": { "via": "pr", "remote": "origin", "branch": "land/{stamp}", "merge": "rebase" }
```

A required check on these PRs can read the trailers: every commit with a `Workbench-Job` (or `Speedrun-Model`) trailer
carries `Tested-Affected: pass …` and `Tested-Tree`. It should not compare `Tested-Tree` with the commit's own tree:
a landing retested on a newer main keeps the trailers of its first run.

A gate command can print `wb-summary: <text>` to say what it covered; otherwise the trailer uses the runner's test-file
count.

`wb run` is how a repo without its own CLI uses the governor: `wb run --heavy -- node scripts/gate.cjs` waits for a
slot, refuses on a full disk, waits while memory is low, and passes the command's exit code through. Commands it
starts see `WB_SLOT` and run under the same slot.

## The governor

Slots are files in `~/.cache/workbench/slots` (one directory for every repo on the machine), created atomically and
holding the owner's pid; a slot whose process is gone is taken over. Defaults: 3 slots, clean under 15 GB free,
refuse under 8 GB, wait under 15 % free memory.

| Setting | workbench.json | Environment (507's old name also read) |
| --- | --- | --- |
| slots | `governor.slots` | `WB_SLOTS` (`SLOTS_507`) |
| slot directory | `governor.dir` | `WB_SLOTS_DIR` (`SLOTS_DIR_507`) |
| clean below | `governor.diskCleanGB` | `WB_DISK_CLEAN_GB` (`DISK_CLEAN_GB_507`) |
| refuse below | `governor.diskRefuseGB` | `WB_DISK_REFUSE_GB` (`DISK_REFUSE_GB_507`) |
| wait below (memory %) | `governor.memWaitPct` | `WB_MEM_WAIT_PCT` (`MEM_WAIT_PCT_507`) |

## Control tower

`wb tower` keeps one GitHub project (`tower.project`, "Tour de contrôle") in step with the issues and PRs of
`tower.repos` and with the night jobs of `tower.nights`. It reads everything first, prints one line per change, then
writes (`--dry` writes nothing). Exit 0: done; 1: a write failed (the others still ran); 2: a read failed, nothing
written. Run it on demand from `~/dev/workbench` (`pnpm wb tower`); it runs every hour on the hour (`night` in
workbench.json, `"at": "*:00"`; `pnpm wb schedule --install tower` installs `local.workbench.tower`). On the command
line, quote it: `--at '*:05'` (zsh reads a bare `*` as a file pattern).

What it writes:
- **Every open issue and PR in the project, with its Prochain pas**, the first that applies: *Moi* (`needs-author`,
  `where:owner`, an open PR that is not a draft, a review asked of the owner, Status In review), *Agent*
  (`ready-for-agent`), *Autre dépôt* (`blocked`, `request`), *Nuit* (type Nightly, label `nightly`), else *Rien*.
- **One pinned issue per night job** (type Nightly, label `nightly`, found by a marker in its body): Résultat (Vert,
  Rouge, Pas tourné past 36 h), Dernière nuit, Tests, Échecs; its body holds the last 14 nights (text outside the
  markers is kept); a comment when Résultat changes.
- **A "Nuit rouge : ‹test›" issue per red test** of a night less than 36 h old: type Bug, Priority P0, Nuit; one
  "Encore rouge" comment a night while open; more than 20 red tests: one issue for the job. The fix's PR closes it.
- **The project's status update**: Off track when a job did not run or was red two nights running, At risk when one
  was red, On track otherwise, with one line per job; posted only when it changes.

It reads each job's history line (below, Night jobs): `{at, tip, green, tests, failures, redTests, red}`.

## Dispatch

`wb dispatch` (smor/workbench#12, phase 2, being built) picks the work the Mac does next among the open issues of
`tower.repos` that the owner (`tower.owner`) labelled both `ready-for-agent` (approved) and `go` (start now). Order:
Priority P0, P1, P2, P3, none, then the oldest. It skips an issue that carries `taken:local` or `taken:cloud`
(running), `where:cloud`, `where:owner`, `needs-author`, `blocked`, `parked`, `inspiration` or `experiment`, an
Effort `milestone` (the issue's Size in AGENTS.md), or whose labels someone else added; `research` is taken (its job is the study, no code). One job
at a time on the Mac: an open `taken:local` anywhere makes everything wait; `heavy` also waits for a governor slot.
It prints the queue and says nothing when there is no candidate. `--take` takes the first: it adds `taken:local` (the
lock), queues the job `issue-<n>` (kind `issue`, or `research`) in that repo's own line with that repo's own wb, and
posts one comment; if the job or the comment fails, the lock is removed again. Where each repo lives and how to run
its wb is `dispatch` in workbench.json: `{ "machine": "le Mac", "repos": { "smor/nurbs-ts": { "dir": "~/dev/nurbs-ts",
"wb": "node node_modules/.bin/wb" } } }`; a repo missing there is skipped with its reason (smor/507 today: its own line
has other job kinds and no `--title`). Two runs by hand at once take the same issue twice at worst (two comments,
one job); the 10-minute run never overlaps itself.

Then it drives the job to a PR, with no person: workbench decides each step with the line's own rules
(`nextStep`, on the repo's line file) and each step is one headless Claude Code session in the lane (`claude -p
… --permission-mode auto`, the model from the repo's `agents`). The builder works; code runs the repo's check
(`gate.check`, else `gate.typecheck && gate.affected`) and writes the job's verdict; a new reviewer session reads the
diff and ends with `{"verdict": …}`; after blocking findings the builder fixes and a new reviewer looks again; a
pass goes through `wb commit` (the tested commit), is pushed to `issue/<n>-<slug>`, and a PR `Fixes #n` is opened and
assigned to the owner, with one comment on the issue; `go` and `taken:local` are then removed (the Mac is free, the
issue is not taken twice). Never a landing, never a merge. No free lane or a paused line: the lock stays and the next
run drives the job again. One `wb dispatch` at a time (`dispatch.pid` in the governor's folder). A `research` job gets one session, whose
`findings.md` is posted as one comment. 3 red rounds, a session past 90 minutes (the check: 60), a refused commit or push, or any error: one
comment with the reason, `needs-author`, the lock removed. Either way the job is parked in the line, and its journal
is `.cache/workbench/jobs/issue-<n>/dispatch.log` in the repo.

Steering is by labels, from the phone, read before each step: removing `go` or `ready-for-agent`, or adding
`parked`, pauses the job once the agent at work ends its step (nothing is killed): it is parked in the line, one
comment says so, and `taken:local` is removed, so the Mac takes the next issue. Putting the labels back (and removing
`needs-author` after a failure) makes the issue a candidate again: when taken, its parked job resumes where it
stopped, its lane's work restored, with a comment "Repris". A job whose PR is open is not resumed (more work goes
through the PR: one comment says so, `go` is removed); a research job taken again runs a new study. An issue that
already has an open PR (its body says `Fixes #n`, `Closes #n` or `Resolves #n`, or its branch is `issue/<n>-…` or
`parked/issue-<n>`) is never taken: the queue says which PR it waits for. When its job was parked here (a failure, a
pause) and the PR was opened by hand, `--take` parks the job on that PR as if dispatch had opened it, removes
`needs-author` and `taken:local`, and posts one comment (#36). `wb line ls` shows the questions with `?`, then the
jobs waiting for their PR's merge with `↗`. It runs every 10 minutes: `{ "job": "dispatch", "at": "*/10", "run": "node bin/wb.ts dispatch --take" }` in
`night` (`at` `*/N` is every N minutes: launchd `StartInterval`, systemd `OnCalendar=*:00/N`), installed with
`wb schedule dispatch --install`. launchd never starts a second copy while one runs, so a job that builds for an
hour holds the next runs; with nothing to take, a run prints nothing.

## Cost

Measure before cutting (#41). Each headless session `wb dispatch` runs reports its tokens, the cost the CLI computes and
its time (`claude -p --output-format json`: `modelUsage`, `duration_ms`). The job keeps them in
`.cache/workbench/jobs/<key>/cost.jsonl` of the main checkout, so a job driven over several runs keeps them all, and its
commit carries them as trailers, one per role and model:
`Agent-Cost: builder claude-opus-5-5 in=1200 out=5000 cache-read=40000 cache-write=9000 usd=1.700 min=1.5 kind=kernel`.
The kind of work is the kind most of the job's changed files belong to, by `cost.kinds` in workbench.json (kind →
regexps of paths, the first that matches a file counts it, a file none matches is `code`; the default: `docs`, `line`,
`tooling`). nurbs-ts would set `{ "cost": { "kinds": { "kernel": ["^src/", "^packages/"], "docs": ["^docs/", "\\.md$"] } } }`.

`wb cost [--month 2026-12]` prints the month's report in Markdown from main's history: the totals, then the cost per
issue (`Task:`), per kind, per model and per merged PR. Its limits make it a floor of the bill, and it says so: only jobs
workbench runs and that reach main are summed. Work done in an interactive or a cloud session leaves no trailer; a research
job, a failed job or a job whose PR is closed unmerged writes its use in its issue comment, which the report does not
read; a session killed at its time limit returns no use at all; and a commit merged by rebase shows as "(not merged by a
PR)", since only a merge commit or a squash's `(#n)` names its PR. Once a job's use is carried (its PR opened, its
findings posted), its file is set aside, so a later job of the same issue starts at 0.

## Night jobs

`wb nightly` runs `gate.suite` on main's tip in its own full worktree (`.claude/nightly`), under one governor slot, with
`{forks}` (half the cores) and `{report}` (a path for a vitest, jest or mocha JSON report) filled in. Pass or fail is
the suite's exit code; the report only names the red tests and the slowest files, so a suite with none still works
(`latest.md` then holds the end of its log). A suite made of several steps names those it failed in its summary line,
`wb-summary: <gate> (failed: a, b)`, or `<gate>: FAILED: a, b`: `latest.md` lists them under "Failed steps" before the
red tests, and a red exit with no red test in the report says so and quotes the end of the log (#11). With mocha: `mocha --reporter json --reporter-option output={report}`. The report goes to
`.cache/workbench/nightly/` (`latest.md`, `history.jsonl`, the log). Each night appends one line to `history.jsonl`: `{at, ref, tip, green, minutes, files, red, tests, failures, redTests, failedSteps, report}` (`red` the red files, `redTests` the first 50 red tests, `failedSteps` the steps the suite says it failed); `wb tower` reads it. Red, or a run that failed before the suite, is
pushed to `notify.ntfy` (and a macOS notification on the Mac); green is silent. Add it to `night` to run it every
night: `{ "job": "nightly", "at": "03:30" }`.

`wb schedule --install` installs every job in `night`: on macOS `~/Library/LaunchAgents/local.<name>.<job>.plist`
(the same bytes 507's launchd.ts wrote, so it replaces 507's agents in place), on Linux
`~/.config/systemd/user/wb-<name>-<job>.{service,timer}` with `Persistent=true`. On a headless Linux box, user timers
run without a login only after `sudo loginctl enable-linger <user>`; install says so when it is needed.

## Sentinels: work waiting on another repo

A waiting file (workbench.json `sentinels`) lists what this repo waits for upstream, each task with its watches (the
upstream's issues, commit subjects on its main) and how to tell it is done: a probe module run against the upstream's
build, or a `check` command that exits 0, the *Acceptance* line of a request made with smor/.github's request form.
`wb sentinels` says each task's stage (waiting, heads-up, ready); `--hook` prints only what needs the owner, for a
session-start hook; `--pull` pulls and builds the upstream first. Issue states come through the forge adapter
(GitHub's REST API through `gh` today), so another host can be added behind it.

## Status of every repo

`wb status` reads a manifest of the repos on this machine (`~/.config/workbench/repos.json`, or `WB_MANIFEST`):

```json
{ "repos": [ { "name": "507", "path": "~/dev/507" }, { "name": "verb-nurbs-ts", "path": "~/dev/verb-nurbs-ts" } ] }
```

For each it shows uncommitted changes, commits not pushed, commits on the remote not pulled, extra worktrees, and
`link:` dependencies that point outside the repo. For each pinned dependency (`github:owner/repo#tag`) whose clone is
in the manifest, it says how far that repo's main has moved past the pin. `--offline` skips the fetch, `--hook` prints
only what needs attention (for a session-start hook), and `--strict` exits 1 when anything does. It runs outside any
repo and needs no workbench.json.

## Develop

```
pnpm install
pnpm typecheck
pnpm test        # node --test, no other dependency
pnpm build       # dist/, committed with the change that needs it
```
