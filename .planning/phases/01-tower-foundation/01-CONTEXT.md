# Phase 1: Foundation — context

## Domain

Everything later phases need, and nothing that writes to GitHub yet: the `tower` config, a read of the project and
the repos (a *snapshot*), a list of changes computed from it (a *plan*), printing the plan, and applying it. With no
rule yet, the plan is empty, so `wb tower` and `wb tower --dry` both print "0 changes".

## Decisions

- **Plan, then apply.** Rules are pure functions `(snapshot, now) → Change[]`. `--dry` prints the changes and stops;
  a real run prints the same lines and applies them. So `--dry` cannot drift from the real run, and the rules are
  tested without any fake writes.
- **A port for the host.** `TowerHost` (reads and writes the tower needs) is implemented over `gh` with forge.ts's
  injectable `Run`; tests pass a fake `Run` that replays recorded answers and records every write. Reads use GraphQL
  for the project (items, field values, option ids, status updates) and REST for issues, PRs and issue fields.
- **Writes keyed by content, not item.** A change names the issue or PR (`smor/507#58`); apply resolves the project
  item id, so phase 2 can add an item and set its field in one run.
- **Idempotent by construction.** A rule emits a change only when the wanted value differs from the snapshot's.
- **Failure.** A write that fails is reported and the others continue; the exit code is 1 if any failed. A read
  that fails stops the run before any write (exit 2), so a half-read snapshot never drives writes.

## Config (workbench.json)

```json
"tower": {
  "repos": ["smor/nurbs-ts", "smor/507", "smor/workbench"],
  "project": { "owner": "smor", "number": 3 },
  "owner": "smor",
  "nights": [
    { "repo": "smor/nurbs-ts", "job": "nightly", "history": "~/dev/nurbs-ts/.cache/workbench/nightly/history.jsonl" },
    { "repo": "smor/507", "job": "nightly", "history": "~/dev/507/.cache/nightly/history.jsonl" },
    { "repo": "smor/507", "job": "shadow", "history": "~/dev/507/.cache/shadow/history.jsonl" }
  ]
}
```

`owner` is the login whose review requests and labels count (smor). `nights` is read from phase 3 on; phase 1 only
validates it.

## Canonical refs

- `src/forge.ts` (`Run`, `why`, the adapter pattern), `src/config.ts` (`TOP`, `OBJECTS`, `problems`, `loadConfig`),
  `src/cli.ts` (`main`, `parse`), `src/status.ts` (`expand` of `~`, manifest), `test/helpers.ts`.
- GitHub GraphQL: `user(login).projectV2(number)`, `items(first:100, after)` with `fieldValues`, `content { ... on
  Issue / PullRequest }`; REST `repos/{repo}/issues?state=open` (PRs included), `repos/{repo}/pulls?state=open`
  (`requested_reviewers`), `repos/{repo}/issues/{n}/issue-field-values`.
