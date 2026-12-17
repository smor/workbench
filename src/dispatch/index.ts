/**
 * `wb dispatch [--dry]` (smor/workbench#12, phase 2): what the Mac takes next among the issues the owner labelled
 * `ready-for-agent` + `go`, and why each other one waits; with `--take`, takes the first (take.ts) and drives it to
 * a PR (drive.ts), or drives again the issue the Mac already runs when its job is still in the line.
 * Quiet when there is no candidate, so the 10-minute run says nothing.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig, type Config } from '../config.ts';
import * as L from '../line.ts';
import { holders } from '../governor.ts';
import { ReadError } from '../tower/host.ts';
import { githubDispatch, type DispatchHost } from './host.ts';
import { describeQueue, queue, ref, type Candidate, type Queue } from './queue.ts';
import { take, type Shell } from './take.ts';
import { drive, type AgentRun } from './drive.ts';

export * from './queue.ts';
export * from './take.ts';
export { drive, steered, prompts, verdictOf, checkCommand, prBranch, slug, claude, MAX_ROUNDS, CHECK_MS, PUSH_MS, type AgentRun, type DriveResult } from './drive.ts';
export { githubDispatch, labelledBy, parseCandidates, prFor, CANDIDATES_QUERY, type OpenPr } from './host.ts';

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
  return takeNext(cfg, o).code;
}

/** `wb dispatch --take` from the command line: take the first issue, then drive it to its PR (drive.ts) */
export async function dispatchAndDrive(cfg: Pick<Config, 'tower' | 'governor' | 'dispatch'>, o: DispatchOptions & { agent?: AgentRun } = {}): Promise<number> {
  const log = o.log ?? console.log;
  // one wb dispatch at a time on this machine (a run by hand while the scheduled one drives a job)
  const pidFile = join(cfg.governor.dir, 'dispatch.pid');
  const other = existsSync(pidFile) ? Number(readFileSync(pidFile, 'utf8')) : 0;
  if (other && other !== process.pid && alive(other)) { log(`wb dispatch: another run drives a job (pid ${other}): nothing done`); return 0; }
  mkdirSync(cfg.governor.dir, { recursive: true });
  writeFileSync(pidFile, String(process.pid));
  try {
    return await takeAndDrive(cfg, o, log);
  } finally {
    try { if (Number(readFileSync(pidFile, 'utf8')) === process.pid) rmSync(pidFile); } catch { /* gone */ }
  }
}

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };

async function takeAndDrive(cfg: Pick<Config, 'tower' | 'governor' | 'dispatch'>, o: DispatchOptions & { agent?: AgentRun }, log: (s: string) => void): Promise<number> {
  const r = takeNext(cfg, o);
  if (!cfg.dispatch || !cfg.tower) return r.code;
  // an issue whose work reached a PR outside dispatch: its job waits for that PR, not for an answer, and the job the
  // Mac runs is not resumed into a second PR (#36)
  let busy = r.busy;
  if (!o.dry && r.q) for (const w of r.q.waits) {
    if (!w.candidate.pr) continue;
    try {
      if (await settled(w.candidate, cfg.dispatch, o.host ?? githubDispatch(), log) && busy === ref(w.candidate)) busy = undefined;
    } catch (e) { log(`  ${ref(w.candidate)}: parking its job on ${w.candidate.pr.url}: ${e instanceof Error ? e.message : String(e)}`); if (busy === ref(w.candidate)) return 1; }
  }
  const c = r.taken ?? (busy ? resumable(busy, cfg.dispatch) : undefined);
  if (!c) {
    if (busy && cfg.dispatch.repos[busy.replace(/#\d+$/, '')]) log(`  ${busy} carries taken:local but its job is not queued or active in its line: remove the label to free the Mac`);
    return r.code;
  }
  if (!r.taken) log(`  resuming ${ref(c)}: its job is still in the line`);
  const host = o.host ?? githubDispatch();
  const d = await drive(c, cfg.dispatch.repos[c.repo]!, { host, owner: cfg.tower.owner, log, ...(o.shell ? { shell: o.shell } : {}), ...(o.agent ? { agent: o.agent } : {}) });
  log(`  ${ref(c)}: ${d.state === 'pr' ? `PR ${d.url}` : d.state === 'research' ? 'findings posted' : d.state === 'failed' ? `failed: ${d.error}` : `${d.state}: ${d.why}`}`);
  return d.state === 'failed' ? 1 : 0;
}

/**
 * The issue the Mac runs (`taken:local`), when its job is still to drive: queued or active in its repo's line (a run
 * that found no free lane, or that stopped). Parked, landed or skipped: nothing to resume (phase 9 releases those).
 */
export function resumable(busy: string, dispatch: NonNullable<Config['dispatch']>): Candidate | undefined {
  const m = busy.match(/^(.+)#(\d+)$/);
  const where = m ? dispatch.repos[m[1]!] : undefined;
  if (!m || !where) return undefined;
  const repo = m[1]!, number = Number(m[2]);
  let job: L.Job | undefined;
  try { job = L.loadLine(loadConfig(where.dir)).jobs.find((j) => j.key === `issue-${number}`); } catch { return undefined; }
  if (!job || ['parked', 'landed', 'skipped'].includes(job.stage)) return undefined;
  return { repo, number, title: job.title ?? `issue ${number}`, labels: job.kind === 'research' ? ['research'] : [], created: '', labelledBy: {} };
}

/**
 * A job of this line (parked by a failure or a pause, or still queued or running) whose issue has an open PR opened
 * outside dispatch, by hand (#36): the job is parked on that PR, as when dispatch opens its own (its question names the PR, so `wb line ls` shows the PR and
 * drive.ts never runs it again), `needs-author` and `taken:local` are removed, and one comment names the PR.
 * Once only: a job already parked on a PR is left as it is.
 */
export async function settled(c: Candidate, dispatch: NonNullable<Config['dispatch']>, host: DispatchHost, log: (s: string) => void): Promise<boolean> {
  const where = dispatch.repos[c.repo];
  if (!where || !c.pr) return false;
  const key = `issue-${c.number}`, question = `PR ${c.pr.url} waits for the owner's merge`;
  let cfg: Config;
  try { cfg = loadConfig(where.dir); } catch { return false; }
  const job = (l: L.Line) => [...l.jobs].reverse().find((x) => x.key === key);
  const open = (x: L.Job | undefined): x is L.Job => !!x && !['landed', 'skipped'].includes(x.stage) && !(x.stage === 'parked' && x.question?.startsWith('PR '));
  if (!open(job(L.loadLine(cfg)))) return false;
  await L.withLineLock(cfg, () => { const m = L.loadLine(cfg); const x = job(m); if (open(x)) { x.question = question; L.setStage(x, 'parked', question); } L.saveLine(cfg, m); });
  log(`  ${ref(c)}: its job ${key} is parked on ${c.pr.url}, opened outside wb dispatch`);
  const writes: [string, () => void][] = [
    ...(['needs-author', 'taken:local'] as const).filter((l) => c.labels.includes(l)).map((l) => [`removing ${l}`, () => host.removeLabel(c.repo, c.number, l)] as [string, () => void]),
    ['the comment', () => host.comment(c.repo, c.number, `\`wb dispatch\` a trouvé la PR ${c.pr!.url} pour cette issue : le job \`${key}\` attend désormais son merge, plus de question en attente.`)],
  ];
  for (const [what, w] of writes) { try { w(); } catch (e) { log(`  ${ref(c)}: ${what}: ${e instanceof Error ? e.message : String(e)}`); } }
  return true;
}

function takeNext(cfg: Pick<Config, 'tower' | 'governor' | 'dispatch'>, o: DispatchOptions): { code: number; taken?: Candidate; busy?: string; q?: Queue } {
  const log = o.log ?? console.log;
  if (!cfg.tower) { (o.log ?? console.error)('wb dispatch: workbench.json has no tower section (its repos and owner)'); return { code: 2 }; }
  let r: { q: Queue; n: number };
  try {
    r = readQueue(cfg, o.host ?? githubDispatch(), o.slotsFree);
  } catch (e) {
    if (!(e instanceof ReadError)) throw e;
    log(`wb dispatch: could not read GitHub, nothing taken: ${e.message}`);
    return { code: 2 };
  }
  const busy = { ...(r.q.busy ? { busy: r.q.busy } : {}), q: r.q };
  if (!r.n) return { code: 0, ...busy };
  log(`Dispatch: ${r.n} candidate${r.n === 1 ? '' : 's'} in ${cfg.tower.repos.length} repos${r.q.busy ? `, the Mac runs ${r.q.busy}` : ''}${o.dry ? ' (dry run: nothing taken)' : ''}`);
  for (const l of describeQueue(r.q)) log(l);
  if (o.dry || !o.take || !r.q.take) return { code: 0, ...(o.take && !o.dry ? busy : {}) };
  if (!cfg.dispatch) { log('wb dispatch: workbench.json has no dispatch section (each repo\'s checkout and wb): nothing taken'); return { code: 2 }; }
  const c = r.q.take;
  const t = take(c, { host: o.host ?? githubDispatch(), dispatch: cfg.dispatch, ...(o.shell ? { shell: o.shell } : {}), now: o.now ?? new Date(), timeZone: o.timeZone ?? 'Europe/Paris' });
  if (!t.ok) { log(`  FAILED to take ${ref(c)}: ${t.error}`); return { code: 1 }; }
  log(`  took ${ref(c)}: taken:local, the job issue-${c.number} in its line, one comment`);
  return { code: 0, taken: c, q: r.q };
}
