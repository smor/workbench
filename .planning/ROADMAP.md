# Roadmap: control tower, phase 1 (`wb tower`)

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

## After this milestone part

#12 phases 2 (`wb dispatch`), 3 (cloud), 4 (phone page) and 5 (rules) get their own plan, in the same way, once
phase 1 is merged.
