/**
 * `wb dispatch [--dry]` (smor/workbench#12, phase 2): what the Mac takes next among the issues the owner labelled
 * `ready-for-agent` + `go`, and why each other one waits; with `--take`, takes the first (take.ts). Building comes
 * in phase 8.
 * Quiet when there is no candidate, so the 10-minute run says nothing.
 */
import type { Config } from '../config.ts';
import { holders } from '../governor.ts';
import { ReadError } from '../tower/host.ts';
import { githubDispatch, type DispatchHost } from './host.ts';
import { describeQueue, queue, ref, type Candidate, type Queue } from './queue.ts';
import { take, type Shell } from './take.ts';

export * from './queue.ts';
export * from './take.ts';
export { githubDispatch, labelledBy, parseCandidates, CANDIDATES_QUERY } from './host.ts';

export type DispatchOptions = { dry?: boolean; take?: boolean; host?: DispatchHost; log?: (s: string) => void; slotsFree?: boolean; shell?: Shell; now?: Date; timeZone?: string };

export function readQueue(cfg: Pick<Config, 'tower' | 'governor' | 'dispatch'>, host: DispatchHost, slotsFree?: boolean): { q: Queue; n: number } {
  const t = cfg.tower!;
  const candidates: Candidate[] = [];
  const running: string[] = [];
  for (const repo of t.repos) {
    const r = host.read(repo);
    candidates.push(...r.candidates);
    running.push(...r.running.map((n) => `${repo}#${n}`));
  }
  // read only when a heavy issue is reached: holders() also clears stale slot files
  const free = slotsFree ?? (() => holders(cfg.governor.dir).length < cfg.governor.slots);
  return { q: queue(candidates, { owner: t.owner, repos: t.repos, slotsFree: free, running, ...(cfg.dispatch ? { local: Object.keys(cfg.dispatch.repos) } : {}) }), n: candidates.length };
}

export function dispatch(cfg: Pick<Config, 'tower' | 'governor' | 'dispatch'>, o: DispatchOptions = {}): number {
  const log = o.log ?? console.log;
  if (!cfg.tower) { (o.log ?? console.error)('wb dispatch: workbench.json has no tower section (its repos and owner)'); return 2; }
  let r: { q: Queue; n: number };
  try {
    r = readQueue(cfg, o.host ?? githubDispatch(), o.slotsFree);
  } catch (e) {
    if (!(e instanceof ReadError)) throw e;
    log(`wb dispatch: could not read GitHub, nothing taken: ${e.message}`);
    return 2;
  }
  if (!r.n) return 0;
  log(`Dispatch: ${r.n} candidate${r.n === 1 ? '' : 's'} in ${cfg.tower.repos.length} repos${r.q.busy ? `, the Mac runs ${r.q.busy}` : ''}${o.dry ? ' (dry run: nothing taken)' : ''}`);
  for (const l of describeQueue(r.q)) log(l);
  if (o.dry || !o.take || !r.q.take) return 0;
  if (!cfg.dispatch) { log('wb dispatch: workbench.json has no dispatch section (each repo\'s checkout and wb): nothing taken'); return 2; }
  const c = r.q.take;
  const t = take(c, { host: o.host ?? githubDispatch(), dispatch: cfg.dispatch, ...(o.shell ? { shell: o.shell } : {}), now: o.now ?? new Date(), timeZone: o.timeZone ?? 'Europe/Paris' });
  if (!t.ok) { log(`  FAILED to take ${ref(c)}: ${t.error}`); return 1; }
  log(`  took ${ref(c)}: taken:local, the job issue-${c.number} in its line, one comment`);
  return 0;
}
