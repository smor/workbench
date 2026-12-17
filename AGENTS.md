# workbench: rules for agents

smor/workbench is the loop shared by smor's repositories, as plain code: lanes, the governor, the tested
commit and the landing, the line, night jobs and sentinels. 507 and the next repositories pin a release tag
of it, so a change here reaches them only when they bump the tag.

<!-- smor/.github:shared:start -->
## Shared rules (from smor/.github; edit them there, not here)

### The ledger is git and the issues
- State lives in git and in GitHub issues and PRs, never only in a session. A session starts by
  reading the repository's `AGENTS.md`, the issue it works on, and the git log. It leaves what the
  next session needs in a commit, an issue comment or a committed note.
- What has been checked is derived from what is committed (a check record, a trailer), not from a
  cache on one machine or from memory.
- A decision of the owner is written into the issue with its date: "**The owner's decision,
  2026-11-29:** …". It is then a rule, and the work cites it.

### Issues
- An issue says what was **seen** (with the case and the date), **why** it matters, what is
  **wanted** as a numbered list, the **tests** that prove it, and its **acceptance**: a command or
  check that passes when it is done. The issue forms in smor/.github ask for these. An agent
  writing an issue through the API uses the same headings.
- Labels move the work (the dispatcher in smor/workbench reads the same names):
  - `ready-for-agent`: fully specified, no open question. An agent may build it now.
  - `needs-author`: an agent asked a question in a comment and waits for the owner. Ask one
    question, in one line, and stop.
  - `blocked`: waits on another issue or an outside event, named in a comment.
  - `request`: asked by another project. The requester's own check closes the loop (below).
- Don't start work on an issue without `ready-for-agent`, unless the owner asked for it in words.
- Every issue has a **Size**, under its own heading (the forms ask for it):
  - `small`: one PR. The short path: a branch, the change, the gate, a PR. No GSD.
  - `milestone`: planned in phases with GSD, on a `milestone/<name>` branch. It reaches main by PR,
    like everything else. GSD is for milestones only.

### One writer per change
- One job, one branch, one worktree, one writer. Parallel work goes across jobs, never inside one.
- Never work in the main checkout while other work lands there. An untracked file written in main
  can block a landing.
- Branches are named for the job (`fix/…`, `claude/…`, or the repository's own scheme).
- **Nothing reaches main without a pull request**, for agents and for the owner alike: no direct
  push, no bypass. A line (507's, workbench's) lands through a landing PR that workbench opens and
  merges once its required checks pass; a GSD milestone lands through its milestone PR. A commit
  that is only on one machine is not landed. The undo is `git revert`, also by PR.

### Gates decide, not the model
- Every repository has one gate command, named in its `AGENTS.md` (and in `workbench.json`,
  `gate`, once it uses smor/workbench). Run it before asking for a
  review and before a PR. Report its real result with counts ("111 tests pass, 1 skipped"), and
  say plainly what was not run.
- Test what lands: the gate runs on the tree that is committed, not on a working tree with other
  work or scratch in it.
- Tests read the real output (the built part, the evaluated surface, the rendered page), never
  constants retyped from the code or a function checked against itself.
- Never skip, disable or loosen a test, a gate or a hook to get green (`--no-verify` included). A waiver is written down with its
  reason, where the reviewer will judge it.

### Stop and ask
Report back with a one-line question instead of guessing when the change:
- goes against a recorded decision of the owner, or changes what the owner sees (a layout, an API,
  a public name);
- needs a change to shared code that other jobs or other repositories use;
- goes past twice its estimate.

Label the issue `needs-author` and park the job.

### Review
- A fresh reviewer, not the builder, reads the diff and the issue. Its job is to find what is
  wrong, not to approve.
- The verdict is **pass**, or **blocking findings**, each one concrete. The builder fixes them; the
  reviewer then looks again only at what it flagged.
- The builder says plainly when its job is done ("built"). A green check alone is not a report:
  the builder may still be working.
- An agent never merges a PR. The owner merges; the only exception is workbench's landing PRs,
  which merge by themselves once their required checks pass (code decides, not the model).

### Commits
- Subject: what changed, in plain words, with the issue or job it serves: `(#12)`, `Fixes #12`,
  `smor/<repo>#12`, or a job trailer (`Task:`, `Workbench-Job:`). The `commit-msg` hook refuses a
  commit that names none. Body: why, what was seen,
  and what the tests cover. Then **one** trailer paragraph, so `git interpret-trailers` reads all
  of them.
- Trailers every repository understands (the names smor/workbench writes and reads):
  - `Co-Authored-By:` and `Claude-Session:` on agent commits;
  - `Tested-Affected: pass, <what ran> vs <base> <sha>` and `Tested-Tree: <tree id>`: the gate's
    result and the exact tree it ran on. A landing compares `Tested-Tree` with the tree it would
    land, and re-tests when they differ;
  - `Workbench-Job:`, `Task: smor/<repo>#<n>`, `Agent-Run:` and `Model:` (the AI model) on a job
    run by workbench;
  - `Agent-Cost: <role> <model> in=<n> out=<n> cache-read=<n> cache-write=<n> usd=<x> min=<x>
    kind=<kind>` on the commit of a job run by workbench (a job that ends without a commit, such as
    research or a failure, puts the same lines in its issue comment): one line per role (builder,
    reviewer, research) and model, the tokens and the cost its agents used and their time, and the
    job's kind of work (smor/workbench#41). `wb cost` sums the commits' lines by month;
  - a repository's own trailers carry its prefix (507: `Speedrun-*`, which workbench still accepts).
- `git log --grep=Claude-Session` (or `--grep=Agent-Run`) answers "what did the agents do";
  reverting a run's commits undoes it.

### Pull requests
- Title: what the PR does for the owner, in plain words.
- Body, in this order (the PR template has it): `Fixes #n` and the reading chosen; **Changes**;
  **Tests**, with what ran and the counts; **Migration** when existing state needs a step; **Not
  in the repo** for anything changed outside git (a local prompt, a launchd agent).
- One PR does one issue or one tight group of findings from the same run. Say when it overlaps
  work owned by another thread or job.

### Waiting on another project
- Work that waits on another repository is written down, not remembered: a `request` issue in the
  provider's repository, and an entry in the requester's sentinels list (`sentinels/waiting.json`,
  run by `pnpm 507 sentinels` today and by smor/workbench's `sentinels` later).
- The request names an **acceptance** probe that the requester runs against the provider's build.
- A closed issue is only a heads-up. The work counts as ready when the probe passes on the build
  the requester really uses.

### What holds these rules
Rules that matter are enforced, not only written here. From hardest to softest:
1. **GitHub**: the ruleset "main moves only by pull request" on every repository, with no bypass
   (`rulesets/` and `scripts/rulesets.sh` in smor/.github). A repository's required checks sit
   in the same place.
2. **Git hooks**, in `.githooks/` (core.hooksPath): `commit-msg` refuses a commit that names no
   issue or job; `pre-push` refuses a push to main. They bind every agent and person on the
   machine, Claude or not. The shared ones live in `.githooks/smor/`, synced from smor/.github.
3. **Claude Code**: `.claude/settings.json` denies bypassing them (`--no-verify`, force push,
   changing core.hooksPath, merging a PR, editing `.githooks/` or the settings themselves). On
   the owner's machines, a guard from smor/dotfiles (`~/.claude/hooks/repo-guard`) also stops
   a session from writing to or committing in another repository's checkout.
4. **This file**: the why, and everything a check can't see.

An agent never loosens a rule that holds it. When one is in the way, stop, say which and why,
and label the issue `needs-author`.

### Writing for the owner
- The owner reads from a phone, often hours later. Lead with the result or the question. Use plain,
  full sentences; name files and commands exactly; keep the evidence (a path, a count, a picture)
  next to the claim.
- No secrets, tokens or machine caches in commits, issues or PRs.
<!-- smor/.github:shared:end -->

## This repository

### Gate
```
pnpm typecheck && pnpm test && pnpm build && git diff --exit-code dist/
```
`dist/` is committed (repositories install a tag with no build), so the gate also checks it matches `src/`.

### Where work happens
- One PR per part, stacked when a part needs the previous one (the README's status table names them).
- Never link workbench into another repository from a sibling folder; test it here, or in a repository
  that pins a branch of it for the test.

### Trailers
- workbench writes the shared ones (`Workbench-Job`, `Tested-Affected`, `Tested-Tree`, `Task`, `Agent-Run`,
  `Model`) and still reads 507's `Speedrun-Model`. A new trailer name goes into smor/.github's AGENTS.md
  first, in the same change.

### Landing PRs
- With `land.via: "pr"`, `wb land` pushes a `land/<stamp>` branch and opens one landing PR, which merges by
  itself once its required checks pass. That is the only PR an agent's tooling merges (AGENTS.md, Review).

### Read before starting
1. README.md (commands, config, the line).
2. The design: https://claude.ai/artifact/LsnYwuNGAVcA9ReNjSgtGf
