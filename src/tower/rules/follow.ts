/**
 * The project follows the issues (smor/workbench#12, points 1 and 2): every open issue and pull request of the
 * tower's repos is an item of the project, and its "Prochain pas" says who moves next. The first rule that matches
 * wins, in #12's order:
 *
 * 1. Moi: `needs-author` or `where:owner`; a pull request that asks the owner for a review; an open pull request that
 *    is not a draft (agents open PRs as the owner, who can't be asked to review their own: the owner merges every
 *    one, so a ready PR waits for the owner; recommended 2026-12-15, the owner's answer pending); Status "In review".
 * 2. Agent: `ready-for-agent` (the owner's visa).
 * 3. Autre dépôt: `blocked` or `request`.
 * 4. Nuit: issue type Nightly, or label `nightly`.
 * 5. Rien.
 *
 * So `needs-author` + `ready-for-agent` is Moi, and `ready-for-agent` + `blocked` is Agent. Closed items keep their
 * value (the views filter `is:open`); items of other repos are left alone.
 */
import type { Item, Open } from '../host.ts';
import type { Change, Snapshot } from '../plan.ts';

export type NextStep = 'Moi' | 'Agent' | 'Autre dépôt' | 'Nuit' | 'Rien';

export const NEXT_STEP = 'Prochain pas';

export function nextStep(o: Open, item: Item | undefined, owner: string): NextStep {
  const has = (...l: string[]) => l.some((x) => o.labels.includes(x));
  if (has('needs-author', 'where:owner') || (o.kind === 'pull' && (o.reviewers.includes(owner) || !o.draft)) || item?.values.Status === 'In review') return 'Moi';
  if (has('ready-for-agent')) return 'Agent';
  if (has('blocked', 'request')) return 'Autre dépôt';
  if (o.type === 'Nightly' || has('nightly')) return 'Nuit';
  return 'Rien';
}

/** add what the project lacks, then set Prochain pas where it differs */
export const follow = (owner: string) => (s: Snapshot): Change[] => {
  const items = new Map(s.project.items.map((i) => [i.content, i]));
  const out: Change[] = [];
  for (const o of s.open) {
    const item = items.get(o.content);
    if (!item) out.push({ kind: 'add-item', content: o.content, contentId: o.contentId });
    const to = nextStep(o, item, owner);
    const from = item?.values[NEXT_STEP];
    if (from !== to) out.push({ kind: 'set-field', content: o.content, field: NEXT_STEP, ...(from !== undefined ? { from } : {}), to });
  }
  return out;
};
