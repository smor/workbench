# Control tower: phase 1 (`wb tower`) and phase 2 (`wb dispatch`)

## What this is

Phase 1 of smor/workbench#12 (P0 milestone "Control tower"): a command, `wb tower`, run on the owner's Mac at the
end of each night and on demand, that makes GitHub project 3 ("Tour de contrôle",
https://github.com/users/smor/projects/3) follow the issues of smor/nurbs-ts, smor/507 and smor/workbench, and makes
the nights visible there. Phase 2 (planned 2026-12-16): `wb dispatch`, run every 10 minutes on the Mac, takes the
first issue the owner labelled `ready-for-agent` + `go` (not `where:cloud`), locks it with `taken:local` and builds
it to a PR with headless agents, one at a time. Phases 3 to 5 of #12 (the cloud dispatcher, the phone page, the
rules) are not planned here.

## Core value

The owner opens the GitHub app on a phone and sees, without asking a thread:
- in the "À moi" view, exactly what waits for the owner (Prochain pas = Moi);
- in the "Nuits" view, one line per night job with last night's date and colour, and one "Nuit rouge" issue per red
  test.

## Sources

- The issue: https://github.com/smor/workbench/issues/12 (points 1 to 7 are this phase, with the tests and the
  acceptance).
- The loop's plan: https://claude.ai/artifact/AW2A5zpxAFm6kBjuNX38Z4 ("Faire tourner la tour de contrôle").
- The tower's plan: https://claude.ai/artifact/9H1RHAQPWK29FK8CJBUX2R ("Tour de contrôle").
- workbench's design: https://claude.ai/artifact/LsnYwuNGAVcA9ReNjSgtGf, and README.md.

## Decisions

**The owner's decision, 2026-12-15** (thread "lance la phase 1"): each GSD phase below reaches main through its own
small PR, from a short branch cut from main (`wb/tower-<n>-<slug>`), with no `milestone/<name>` branch. This replaces,
for this milestone only, AGENTS.md's "milestone: on a `milestone/<name>` branch".

**The owner's decisions, 2026-12-15, recorded in #12** and binding here: `ready-for-agent` is the owner's visa, `go`
the start signal; the lock is `taken:local` / `taken:cloud`; at most 1 agent on the Mac and 2 in the cloud, which
also holds while building this milestone (so the five phases are built one after the other).

## What was seen (2026-12-15, read for this plan)

- Project 3 has the fields this phase writes: Status (Backlog, Todo, In progress, In review, Done), Prochain pas
  (Moi, Agent, Autre dépôt, Nuit, Rien), Résultat (Vert, Rouge, Pas tourné), Dernière nuit (date), Tests (number),
  Échecs (number), Chantier. Views: Tri, À moi (`is:open prochain-pas:Moi`), Nuits (`label:nightly`), and 7 others.
- Priority and Effort are account issue fields, read on each issue through REST
  (`GET repos/<repo>/issues/<n>/issue-field-values`, field `Priority`, option `P0`..`P3`) and GraphQL
  (`issueFieldValues`).
- The three repos have the issue type `Nightly`, and no pinned issue (GitHub allows 3 per repo).
- The night jobs on the Mac (`launchctl list`): `local.nurbs-ts.nightly` (workbench's `wb nightly`, 23:30, history in
  `~/dev/nurbs-ts/.cache/workbench/nightly/history.jsonl`), `local.507.nightly` (507's own nightly, 03:30, the same
  history shape in `~/dev/507/.cache/nightly/history.jsonl`), `local.507.shadow` (507's shadow run, writes
  `~/dev/507/.cache/shadow/meta.json` and `report.json`, no history line).
- A history line today: `{at, ref, tip, green, minutes, files, red}` where `red` is red *files*, not red tests, and
  there is no test count. Points 3 and 4 need tests, failures and red test names.
- `gh` on the Mac is signed in as smor with the `project` scope, so the Mac can write project fields (cloud sessions
  cannot, checked 2026-12-14). `wb tower` therefore runs on the Mac.
- The machine manifest `~/.config/workbench/repos.json` lists 507, nurbs-ts and workbench with their paths
  (`status.ts`, `loadManifest`).
- workbench has no `workbench.json` yet; `config.ts` refuses unknown keys, so `tower` must be added to `TOP` and
  `OBJECTS`.

## Constraints

- Plain code decides; no model is called by `wb tower`.
- Every write goes through the forge adapter (`src/forge.ts`), so tests run against a fake GitHub (recorded REST
  and GraphQL answers) and another host can be added behind it.
- Idempotent: a second run right after a first changes nothing and posts nothing.
- `--dry` prints every change it would make and changes nothing (no write call reaches the forge).
- The gate: `pnpm typecheck && pnpm test && pnpm build && git diff --exit-code dist/`.
- Out of scope (from #12): merging, GitHub Actions CI, a paid plan.
