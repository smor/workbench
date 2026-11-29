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
| `lanes`, `commit`, `land` | PR 2 |
| `line` (queue, take, park, next) | PR 3 |
| `nightly`, `sentinels`, forge adapter | PR 4 |
| `affected` (tests a change can reach) | PR 6 |

## Use it in a repo

Workbench is TypeScript run directly by Node (22.18 or later, 24 recommended): no build step. Node only strips types
outside `node_modules`, so a repo links it rather than installing a copy:

```json
"devDependencies": { "@smor/workbench": "link:../workbench" }
```

with this repo cloned beside it (`~/dev/workbench`). In a pnpm monorepo it is `workspace:*` and nothing else changes.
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
```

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

`wb schedule --install` installs every job in `night`: on macOS `~/Library/LaunchAgents/local.<name>.<job>.plist`
(the same bytes 507's launchd.ts wrote, so it replaces 507's agents in place), on Linux
`~/.config/systemd/user/wb-<name>-<job>.{service,timer}` with `Persistent=true`. On a headless Linux box, user timers
run without a login only after `sudo loginctl enable-linger <user>`; install says so when it is needed.

## Develop

```
pnpm install
pnpm typecheck
pnpm test        # node --test, no other dependency
```
