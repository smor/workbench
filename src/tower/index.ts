/**
 * `wb tower [--dry]`: GitHub project 3 ("Tour de contrôle") follows the issues of the repos in workbench.json's
 * `tower` (smor/workbench#12, phase 1, built in the steps of .planning/ROADMAP.md). It reads a snapshot (the project and every open issue
 * and pull request), runs the rules over it, prints one line per change, and applies them unless `--dry`.
 *
 * Exit codes: 0 when every change was made (or --dry); 1 when a write failed (the others were still made); 2 when a
 * read failed, before any write, so a half-read snapshot never drives writes.
 */
import type { Config } from '../config.ts';
import { githubTower, ReadError, type TowerHost } from './host.ts';
import { apply, describe, type Rule, type Snapshot } from './plan.ts';
import { follow } from './rules/follow.ts';
import { nights } from './rules/nights.ts';
import { red } from './rules/red.ts';
import { status } from './rules/status.ts';
import { readHistory } from './history.ts';

export { describe, apply } from './plan.ts';
export type { Change, Rule, Snapshot } from './plan.ts';
export * from './host.ts';
export { follow, nextStep, NEXT_STEP, type NextStep } from './rules/follow.ts';
export { nights, nightBody, MARK, BODY_START, BODY_END } from './rules/nights.ts';
export { readHistory } from './history.ts';
export { status, projectStatus, jobState } from './rules/status.ts';
export { red, redTitle, redNames, nightMarker, FLOOD } from './rules/red.ts';

/** the rules, in the order their changes are applied (each phase of .planning/ROADMAP.md adds one) */
export const rules = (t: NonNullable<Config['tower']>): Rule[] => [follow(t.owner), nights, red, status];

export function snapshot(host: TowerHost, tower: NonNullable<Config['tower']>, now: Date, timeZone: string): Snapshot {
  const project = host.project(tower.project.owner, tower.project.number);
  const open = tower.repos.flatMap((r) => host.openItems(r));
  const repos = new Map([...new Set(tower.nights.map((n) => n.repo))].map((r) => [r, host.nightRepo(r)]));
  const nights = tower.nights.map((n) => ({ repo: n.repo, job: n.job, historyPath: n.history, history: readHistory(n.history), at: repos.get(n.repo)! }));
  return { project, open, nights, now, timeZone };
}

export type TowerOptions = { dry?: boolean; now?: Date; timeZone?: string; host?: TowerHost; log?: (s: string) => void; rules?: Rule[] };

export function tower(cfg: Pick<Config, 'tower'>, o: TowerOptions = {}): number {
  const log = o.log ?? console.log;
  if (!cfg.tower) { log('wb tower: workbench.json has no tower section'); return 2; }
  const host = o.host ?? githubTower();
  let s: Snapshot;
  try {
    s = snapshot(host, cfg.tower, o.now ?? new Date(), o.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
  } catch (e) {
    if (!(e instanceof ReadError)) throw e;
    log(`wb tower: could not read GitHub, nothing changed: ${e.message}`);
    return 2;
  }
  const changes = (o.rules ?? rules(cfg.tower)).flatMap((r) => r(s));
  log(`${s.project.title}: ${s.project.items.length} items, ${s.open.length} open in ${cfg.tower.repos.length} repos, ${changes.length} change${changes.length === 1 ? '' : 's'}${o.dry ? ' (dry run: nothing written)' : ''}`);
  for (const c of changes) log(`  ${describe(c)}`);
  if (o.dry || !changes.length) return 0;
  const r = apply(host, s.project, changes, [...s.open, ...s.nights.flatMap((n) => n.at.issues.map((i) => ({ content: `${n.repo}#${i.number}`, contentId: i.nodeId })))]);
  for (const f of r.failed) log(`  FAILED ${describe(f.change)}: ${f.error}`);
  log(`${r.done} done${r.failed.length ? `, ${r.failed.length} failed` : ''}`);
  return r.failed.length ? 1 : 0;
}
