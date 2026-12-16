# Roadmap: control tower, phase 1 (`wb tower`), done 2026-12-15

Milestone: smor/workbench#12, phase 1 only. Five GSD phases, built one after the other (1 agent on the Mac). Each
phase is **one small PR to main from a short branch** cut from main once the previous phase is merged (the owner's
decision, 2026-12-15, PROJECT.md). Each PR passes the gate and is useful alone; nothing writes to GitHub before
phase 2.

| Phase | Branch | Requirements | What the owner gets when it merges | Size |
| --- | --- | --- | --- | --- |
| 1. Foundation: config, project snapshot, plan and apply, `--dry` | `wb/tower-1-foundation` | TOWER-00, TOWER-07 | `wb tower --dry` reads project 3 and says "no change" (read only) | ~400 lines with tests |
| 2. The project follows the issues | `wb/tower-2-follow` | TOWER-01, TOWER-02 | every open issue and PR is in the project; "À moi" fills itself | ~300 |
| 3. One issue per night job | `wb/tower-3-nights` | TOWER-03, TOWER-06 | "Nuits" shows three lines, dated, green, red or "Pas tourné" | ~450 |
| 4. "Nuit rouge" issues | `wb/tower-4-red` | TOWER-04 | each red test has its P0 issue, commented night after night | ~200 |
| 5. Status update, schedule, docs | `wb/tower-5-schedule` | TOWER-05, TOWER-08 | a one-line project status each morning; `wb tower` runs by itself at 07:00 | ~200 |

## Phase details

### Phase 1: Foundation
**Goal:** `wb tower --dry` reads the project, its fields and every open item of the three repos, and prints the
changes it would make (none yet), through one plan/apply core that every later phase adds rules to.
**Depends on:** nothing.
**Success criteria:**
1. `workbench.json` with a `tower` section is accepted; an unknown key inside it is refused.
2. `wb tower --dry` on the Mac prints the project's title, its item count and "0 changes", and makes no write call.
3. `test/tower.test.ts` runs against `test/fake-github.ts` (recorded answers), with no network.

### Phase 2: The project follows the issues
**Goal:** missing issues and PRs are added; Prochain pas is right on every open item.
**Depends on:** phase 1.
**Success criteria:**
1. After `wb tower`, every open issue and PR of the three repos is an item of project 3.
2. Prochain pas follows TOWER-02's rules, first match wins; a second run changes nothing.
3. "À moi" in the GitHub app lists the items with `needs-author`, `where:owner`, a PR waiting for smor's review, or
   Status In review.

### Phase 3: One issue per night job
**Goal:** each night job has its permanent issue, and its fields and body say how the last nights went.
**Depends on:** phase 2 (items are in the project). Needs the history line extended (done in this phase for
`wb nightly`) and, for 507's two jobs, a request issue in smor/507 (sent in this phase).
**Success criteria:**
1. One issue per job, type Nightly, label `nightly`, pinned, created once.
2. Résultat, Dernière nuit, Tests, Échecs written from the job's last history line; Pas tourné past 36 h.
3. Body: a table of the last 14 nights; a comment only when the colour changes.

### Phase 4: "Nuit rouge" issues
**Goal:** a red test becomes a P0 issue the owner sees, without duplicates.
**Depends on:** phase 3 (red test names in the history line).
**Success criteria:**
1. One open "Nuit rouge : ‹test›" per red test, in the job's repo, P0, label `nightly`.
2. A test still red the next night: one comment on that issue, not a new issue; a second run the same night adds
   nothing.

### Phase 5: Status update, schedule, docs
**Goal:** `wb tower` runs by itself after the nights and posts the project's state in one line.
**Depends on:** phases 3 and 4.
**Success criteria:**
1. A status update (On track / At risk / Off track) is posted when its line changes.
2. workbench's `workbench.json` has the night job `tower` at 07:00; `wb schedule --install tower` installs
   `local.workbench.tower`.
3. README: a "Control tower" section; the status table names the five tower PRs.
4. The acceptance command passes on the Mac; the owner checks "Nuits" and "À moi" from the phone.

# Roadmap: control tower, phase 2 (`wb dispatch`)

Planned 2026-12-16, once phase 1 was on main (#19 to #23). Same rule: one small PR per GSD phase, from a short branch
cut from main, built one after the other (1 agent on the Mac). Nothing starts an agent before phase 8; nothing runs by
itself before phase 10.

| Phase | Branch | Requirements | What the owner gets when it merges | Size |
| --- | --- | --- | --- | --- |
| 6. The queue: `wb dispatch --dry` | `wb/dispatch-6-queue` | DISPATCH-01 to 04 | `wb dispatch --dry` lists, in order, what the Mac would take, and why each other issue waits | ~400 lines with tests |
| 7. Take: the lock, the comment, the line job | `wb/dispatch-7-take` | DISPATCH-05 | `wb dispatch --take` locks the first issue (`taken:local`, one comment) and queues it in its repo's line; nothing builds yet | ~250 |
| 8. Drive: headless agents to a PR | `wb/dispatch-8-drive` | DISPATCH-06 | `wb dispatch` builds the job to a PR (`Fixes #n`) with a fresh review, no person in the loop | ~450 |
| 9. Steer: park, resume, release | `wb/dispatch-9-steer` | DISPATCH-07, 08 | removing `go` from the phone parks the job; adding it back resumes it; the lock goes on failure or merge | ~250 |
| 10. Every 10 minutes, and the end-to-end check | `wb/dispatch-10-schedule` | DISPATCH-09 | `local.workbench.dispatch` runs every 10 minutes; README; the owner's phone check | ~150 |

## Phase details (part 2)

### Phase 6: The queue
**Goal:** one pure function says which issue the Mac takes next and why the others wait; `--dry` prints it.
**Depends on:** phase 1's TowerHost and fake GitHub (reused); the labels of 2026-12-16.
**Success criteria:**
1. Order: P0, P1, P2, P3, no Priority; then the oldest.
2. Every skip reason of DISPATCH-02 and 03 has its line, e.g. "smor/507#58: waits, where:cloud".
3. A label added by another login than `tower.owner` starts nothing (timeline read per candidate only).

### Phase 7: Take
**Goal:** taking is one atomic-looking step: lock first, then comment, then the line job; a second dispatcher run
sees the lock and takes nothing.
**Depends on:** phase 6.
**Success criteria:**
1. `taken:local` added before anything else; if the comment or the line job fails, the lock is removed again and
   the failure printed.
2. The job is in the repo's own line (that repo's pinned wb, from `dispatch.repos`), kind `issue` or `research`.

### Phase 8: Drive
**Goal:** a taken job reaches a PR with no person in the loop, under the line's rules (fresh reviewer, gate, check).
**Depends on:** phase 7.
**Success criteria:**
1. Each `wb line next` step runs `claude -p` in the lane with the step's prompt and model (`agents`), one agent per
   step, the reviewer always a new session.
2. Review passed: `wb commit` in the lane, a branch `issue/<n>-<slug>`, a PR `Fixes #n` assigned to smor (draft
   from the first commit, ready when the review passed). No landing PR, no merge.
3. A `research` job: the findings posted as one comment on the issue, `needs-author` added, no PR.

### Phase 9: Steer
**Goal:** the phone steers a running job with labels alone.
**Depends on:** phase 8.
**Success criteria:**
1. `go` or `ready-for-agent` removed, or `parked` added: the job parks at its next step (`wb line park`), one comment,
   `taken:local` removed.
2. `go` added back: the job resumes on its lane, `taken:local` back, one comment.
3. Failure (an agent exits non-zero, the gate stays red after the fix limit): one comment with the reason,
   `taken:local` removed, `needs-author` added. PR merged or closed: `taken:local` removed.

### Phase 10: Every 10 minutes
**Goal:** it runs by itself and says nothing when there is nothing to do.
**Depends on:** phase 9.
**Success criteria:**
1. `night` gets `{ "job": "dispatch", "at": "*/10" }` (every 10 minutes; `wb schedule` learns it like `*:MM`).
2. README: a "Dispatch" section; the status table.
3. The owner's check from #12 ("How you'll check it", 2 and 3) on a throwaway issue in smor/workbench.

## After this part

#12 phases 3 (the cloud takes `where:cloud`), 4 (phone page) and 5 (rules) get their own plan once phase 2 is merged.
