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
| one PR per job, reviewed and merged by the owner (`land.via: "review"`) | here (v0.2.0) |

## Use it in a repo

Pin a release tag, as any dependency:

```json
"devDependencies": { "@smor/workbench": "github:smor/workbench#v0.1.0" }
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
wb schedule [<job>] [--print|--install|--remove] [--at HH:MM]
wb config                                   the config in effect
wb lane <n> [--reset|--remove]              a reused worktree for jobs, on lane-<n>
wb commit <key> [--title T] [--body B] [--trailer 'K: v']… [--staged] [--onto B] [--no-rebase] [--dry] [--retest]
wb land [--branches 'lane-*'] [--untested]   on main, or through one landing PR (land.via pr)
wb line [ls|add|take|built|review|next|park|answer|move|skip|stage|pause|resume|lanes|land] …
wb review <key>                             a job's PR (land.via review) checked out in .claude/review/<key>, set up
wb tree                                     the git tree of this checkout's sources now
wb nightly [--ref main] [--forks n] [--no-notify]
wb sentinels [--offline] [--pull] [--hook] | wb sentinels done <id>
wb status [--offline] [--hook] [--strict]   every repo on this machine: dirty, unpushed, behind, worktrees, pin drift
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

### One PR per job, reviewed by the owner

With `"land": { "via": "review" }`, nothing merges by itself. A job that passed its gates and its review is
*proposed*: picked onto the remote's main (retested if main moved since its tests), pushed to its own branch
(`land.reviewBranch`, `model/{key}`), and opened as its own PR. The PR body carries the job, the review, its commits
and its pictures (`line.pictures`, lane paths with `{key}`, pushed to the `land.assets` side branch, `review-assets`,
which never reaches main). The job's stage becomes `proposed` and its lane is freed.

Each `wb line next` then reads every open job PR first (`.cache/workbench/reviews/`):

| On the PR | The line |
| --- | --- |
| merged by the owner | the main checkout fast-forwards; the job is `landed`, `onLanded` runs |
| closed without merging | the job is `skipped` |
| the owner's review, line comments or comments since the last push | the job is queued again at the top, their words in its note, its work on `parked/<key>` so the next take starts from the PR; the fix is pushed to the same PR, which says what changed |
| the remote's main moved | rebased and retested, pushed again; a conflict or a red retest sends it back like a review |
| nothing new | it waits for the owner |

Only the owner's words count (`land.owner`, by default the PR's author: the owner's own `gh`); workbench's own
comments carry a marker and are never read back. A job whose PR would change a shared file (one no job owns, by
`line.private`) that another open job PR changes waits until that one is merged or closed.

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

## Night jobs

`wb nightly` runs `gate.suite` on main's tip in its own full worktree (`.claude/nightly`), under one governor slot, with
`{forks}` (half the cores) and `{report}` (a path for a vitest, jest or mocha JSON report) filled in. Pass or fail is
the suite's exit code; the report only names the red tests and the slowest files, so a suite with none still works
(`latest.md` then holds the end of its log). With mocha: `mocha --reporter json --reporter-option output={report}`. The report goes to
`.cache/workbench/nightly/` (`latest.md`, `history.jsonl`, the log). Red, or a run that failed before the suite, is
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
