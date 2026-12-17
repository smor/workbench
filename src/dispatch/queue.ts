/**
 * `wb dispatch`'s queue (smor/workbench#12, phase 2, points 9 to 11): which issue the Mac takes next, and why each
 * other one waits. Pure: the read is in host.ts.
 *
 * - Candidates: open issues carrying both `ready-for-agent` (the owner's visa) and `go` (start now).
 * - Taken only if the owner added both labels (the last time each was added) and the issue carries none of the
 *   labels below; `research` is taken like any task (the owner's decision, 2026-12-16): its job is the study.
 * - Order: Priority P0, P1, P2, P3, none; then the oldest; then the order of `tower.repos`.
 * - A `milestone` (the Effort issue field, the issue's Size in AGENTS.md) is not taken: it is planned in phases with GSD and built phase by phase (AGENTS.md).
 * - An issue with an open PR (`Fixes #n`, or the job's own branch) is not taken: its work waits for the owner's merge (#36).
 * - One issue carrying `taken:local` anywhere: the Mac is busy and every candidate waits (1 agent on the Mac, the
 *   owner's decision of 2026-12-15). A `heavy` issue also waits while the governor has no free slot.
 */

export type Candidate = {
  repo: string;
  number: number;
  title: string;
  labels: string[];
  priority?: string;
  /** the Effort issue field: `small` or `milestone` */
  effort?: string;
  created: string;
  /** who added each label the last time it was added, and whether it was removed since */
  labelledBy: Record<string, string | undefined>;
  /** an open PR for this issue, by dispatch or by hand (host.ts `prFor`): the issue is not taken again (#36) */
  pr?: { number: number; url: string };
};

export type Wait = { candidate: Candidate; reason: string };
export type Queue = { take?: Candidate; waits: Wait[]; busy?: string };

/** labels that keep an issue from the Mac, with the reason printed */
export const SKIP: [label: string, reason: string][] = [
  ['taken:local', 'already running on the Mac'],
  ['taken:cloud', 'already running in the cloud'],
  ['where:cloud', 'where:cloud (the cloud takes it)'],
  ['where:owner', 'where:owner (needs you)'],
  ['needs-author', 'needs-author (a question waits for you)'],
  ['blocked', 'blocked'],
  ['parked', 'parked'],
  ['inspiration', 'inspiration (never built)'],
  ['experiment', 'experiment (never built)'],
];

const RANK: Record<string, number> = { P0: 0, P1: 1, P2: 2, P3: 3 };
const rank = (c: Candidate) => RANK[c.priority ?? ''] ?? 4;
export const ref = (c: Pick<Candidate, 'repo' | 'number'>) => `${c.repo}#${c.number}`;

/** `running`: the open issues carrying `taken:local` in every repo, candidates or not (`go` may have been removed) */
/** `local`: the repos this machine can run (`dispatch.repos`); when given, an issue of another repo waits */
export function queue(candidates: Candidate[], o: { owner: string; repos: string[]; slotsFree: boolean | (() => boolean); running: string[]; local?: string[] }): Queue {
  const free = typeof o.slotsFree === 'function' ? o.slotsFree : () => o.slotsFree as boolean;
  const order = (c: Candidate) => o.repos.findIndex((r) => r.toLowerCase() === c.repo.toLowerCase());
  const sorted = [...candidates].sort((a, b) => rank(a) - rank(b) || a.created.localeCompare(b.created) || order(a) - order(b) || a.number - b.number);
  const running = o.running[0];
  const waits: Wait[] = [];
  let take: Candidate | undefined;
  for (const c of sorted) {
    const skip = SKIP.find(([l]) => c.labels.includes(l));
    const by = ['ready-for-agent', 'go'].map((l) => [l, c.labelledBy[l]] as const).find(([, who]) => who !== o.owner);
    const byWhom = by && (by[1] ? `${by[0]} was added by ${by[1]}, not ${o.owner}` : `who added ${by[0]} is not in its last 100 label events, or it was removed`);
    const reason = c.pr ? `PR ${c.pr.url} is open for it (it waits for your merge)`
      : skip ? skip[1]
      : o.local && !o.local.includes(c.repo) ? `${c.repo} is not in dispatch.repos (no checkout or wb for it here)`
      : c.effort === 'milestone' ? 'Effort milestone (planned with GSD, one phase at a time)'
      : byWhom ? byWhom
      : running ? `the Mac runs ${running}`
      : take ? `after ${ref(take)}`
      : c.labels.includes('heavy') && !free() ? 'heavy: no free governor slot'
      : undefined;
    if (reason) waits.push({ candidate: c, reason });
    else take = c;
  }
  return { ...(take ? { take } : {}), waits, ...(running ? { busy: running } : {}) };
}

/** one line per candidate: the one taken, then each wait with its reason */
export function describeQueue(q: Queue): string[] {
  const p = (c: Candidate) => `${c.priority ?? 'no Priority'}, opened ${c.created.slice(0, 10)}${c.labels.includes('research') ? ', research' : ''}`;
  return [
    ...(q.take ? [`  take ${ref(q.take)} (${p(q.take)}): ${q.take.title}`] : []),
    ...q.waits.map((w) => `  waits ${ref(w.candidate)} (${p(w.candidate)}): ${w.reason}`),
  ];
}
