/**
 * The line: jobs go one at a time from queued to landed on main, each on a lane, built by one agent, reviewed by a
 * fresh one, committed and landed by code. The queue is a file the owner can read and steer (`line.queue`): order,
 * skip, pause, and the answers to the questions a job parks on.
 *
 *   wb line [ls]                     the lanes, the questions waiting, the next jobs, the last ones landed
 *   wb line add <key…> [--kind k] [--title t] [--note n] [--top]
 *   wb line take <lane>              the next queued job onto that lane (reset to main): prints the job as JSON
 *   wb line built <key>              the builder reported its job done: until then a green check isn't sent to review
 *   wb line review <key> pass|blocking [--visual] [--note n]
 *   wb line next                     each lane's next step, from its check, its commits and the review: runs the
 *                                    commit and the landing itself, prints the agents to start (JSON lines)
 *   wb line park <key> --question q | answer <key> "…" | move <key> <pos> | skip <key> | stage <key> <stage>
 *   wb line pause | resume | lanes <n> | land
 *
 * The verdict contract: the repo's check writes `line.check` in the lane (default
 * `.cache/workbench/jobs/<key>/check.json`) with at least `{ ok, at }`, `quick: true` for a partial check, and `tree`:
 * the git tree of the lane's sources when it ran (`wb tree` prints it). `next` takes a check as current only when its
 * `tree` is the lane's tree now; a check without `tree` is taken as current.
 *
 * Ported from 507's line.ts and the `line` part of its main.ts (with #35's `line built`). What was 507's own (the
 * catalogue's titles, the "before" pictures, the ledger rows, which folders a model owns) is config or a hook.
 */
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { commitJob } from './commit.ts';
import type { Agents, Config } from './config.ts';
import { ensureExcluded, fill, gitIn, lines, sh } from './git.ts';
import { landOnce, type Waiting } from './land.ts';
import type { Forge } from './forge.ts';
import { excluded, laneBranch, lanePath, prepareLane } from './lanes.ts';
import { poll, propose, type PollResult } from './review.ts';

export type Stage = 'queued' | 'building' | 'reviewing' | 'fixing' | 'committed' | 'proposed' | 'landed' | 'parked' | 'skipped' | 'failed';
export const STAGES: Stage[] = ['queued', 'building', 'reviewing', 'fixing', 'committed', 'proposed', 'landed', 'parked', 'skipped', 'failed'];

/** a review: pass, or blocking findings; `visual`: a finding only a picture shows (the gates can't re-check it) */
export type Review = { verdict: 'pass' | 'blocking'; at: string; visual?: boolean; note?: string };

export type Job = {
  key: string;
  /** free text; picks the builder's model (agents.builder[kind], else default) */
  kind: string;
  title?: string;
  note?: string;
  stage: Stage;
  lane?: number;
  history: { stage: Stage; at: string; note?: string }[];
  question?: string;
  answer?: string;
  review?: Review;
  /** when the builder last reported it done: until then a green check isn't sent to review */
  built?: string;
  commit?: string;
  /** land.via "review": its PR, open while the owner reviews it */
  pull?: { number: number; url: string };
  /** set by older queues (507's `checking`, `verdict`, `notesOnly`): kept as they are */
  [more: string]: unknown;
};

export type Line = { lanes: number; paused: boolean; jobs: Job[] };

export type AgentCall = { role: 'builder' | 'reviewer' | 'second look'; model: string; context: 'fresh' | 'resume' };
export type NextStep = {
  key: string; lane: number; stage: Stage;
  /** build / fix: the builder works (fix: send it the findings); review / second-look: start that agent; commit and
   * land: code does them; wait: nothing to do yet */
  action: 'build' | 'fix' | 'review' | 'second-look' | 'commit' | 'land' | 'wait';
  agent?: AgentCall;
  why: string;
};

/** the facts a step is decided from: the lane's last check (green? full? of today's sources?) and its commit */
export type JobFacts = { check?: { ok: boolean; quick?: boolean; at: string; current: boolean }; committed?: boolean };

const ACTIVE: Stage[] = ['building', 'reviewing', 'fixing', 'committed'];
const now = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

/** the builder's model for a kind */
export const builderModel = (a: Agents, kind: string) => a.builder[kind] ?? a.builder.default ?? 'opus';

/**
 * A job's next step (pure):
 * - no green, full, current check: the builder works (fixes, after blocking findings);
 * - green, but the builder hasn't reported built: wait (it may still be editing);
 * - green: a review if none came after this check; blocking findings with a visual one: a second look at those
 *   (the gates re-checked the rest); a pass: the commit (code);
 * - committed after the pass: the landing (code).
 */
export function nextStep(j: Job, f: JobFacts, a: Agents): NextStep {
  const base = { key: j.key, lane: j.lane! };
  const builder: AgentCall = { role: 'builder', model: builderModel(a, j.kind), context: 'resume' };
  const reviewer: AgentCall = { role: 'reviewer', model: a.reviewer.model, context: 'fresh' };
  if (j.stage === 'committed' || f.committed) return { ...base, stage: 'committed', action: 'land', why: 'reviewed and committed: line next lands it' };
  const c = f.check, r = j.review;
  if (!c || !c.ok || c.quick || !c.current) {
    const why = !c ? 'no check yet' : !c.current ? 'the sources changed since the last check' : c.quick ? 'only a quick check' : 'the last check is not green';
    return r?.verdict === 'blocking' ? { ...base, stage: 'fixing', action: 'fix', agent: builder, why: `blocking findings to fix (${why})` } : { ...base, stage: 'building', action: 'build', agent: builder, why };
  }
  if (!j.built) return { ...base, stage: j.stage, action: 'wait', why: `green, but the builder hasn't reported built (wb line built ${j.key})` };
  if (!r) return { ...base, stage: 'reviewing', action: 'review', agent: reviewer, why: 'green: the review' };
  if (r.at < c.at) {
    if (r.verdict === 'pass') return { ...base, stage: 'reviewing', action: 'review', agent: reviewer, why: 'the job changed after its pass: reviewed again' };
    if (r.visual) return { ...base, stage: 'reviewing', action: 'second-look', agent: { role: 'second look', model: a.secondLook.model, context: 'fresh' }, why: 'fixed and green: a second look at the visual findings only' };
    return { ...base, stage: 'committed', action: 'commit', why: 'fixed and green, no visual finding: the gates re-checked the findings' };
  }
  if (r.verdict === 'pass') return { ...base, stage: 'committed', action: 'commit', why: 'review passed on this check: committed by code' };
  return { ...base, stage: 'fixing', action: 'fix', agent: builder, why: 'blocking findings' };
}

/** the body a job is committed with: the job, the owner's answer after a park, the review */
export function commitBody(j: Job): string {
  const cut = (s: string, n = 1200) => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
  const out = [`A ${j.kind} job on the line${j.lane !== undefined ? ` (lane ${j.lane})` : ''}, ${j.key}.${j.note ? ` The job: ${cut(j.note)}` : ''}`];
  if (j.answer) out.push(`The owner's answer after a park: ${cut(j.answer)}`);
  const rounds = j.history.filter((h) => h.note?.startsWith('review:')).length;
  if (j.review) out.push(`Reviewed by a fresh agent: ${j.review.verdict}${rounds > 1 ? ` after ${rounds} rounds` : ''}.${j.review.note ? ` ${cut(j.review.note)}` : ''}`);
  return out.join('\n\n');
}

// ---- the queue file and its lock

export const queuePath = (cfg: Pick<Config, 'root' | 'line'>) => resolve(cfg.root, cfg.line.queue);

export function loadLine(cfg: Pick<Config, 'root' | 'line' | 'lanes'>): Line {
  const p = queuePath(cfg);
  return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) as Line : { lanes: cfg.lanes.max, paused: false, jobs: [] };
}

/** written whole, then renamed into place: a reader never sees half a queue */
export function saveLine(cfg: Pick<Config, 'root' | 'line'>, l: Line): void {
  const p = queuePath(cfg);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(`${p}.${process.pid}.tmp`, JSON.stringify(l, null, 1));
  renameSync(`${p}.${process.pid}.tmp`, p);
}

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };
const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Run `fn` holding the queue's lock (`<queue>.lock`, created exclusively, holding the owner's pid; a lock whose pid is
 * gone is stale and taken over): two `line` commands at once never lose each other's change.
 */
export async function withLineLock<T>(cfg: Pick<Config, 'root' | 'line'>, fn: () => T | Promise<T>, o: { waitMs?: number } = {}): Promise<T> {
  const lock = `${queuePath(cfg).replace(/\.json$/, '')}.lock`;
  mkdirSync(dirname(lock), { recursive: true });
  const until = Date.now() + (o.waitMs ?? 60_000);
  for (;;) {
    try {
      const fd = openSync(lock, 'wx');
      writeFileSync(fd, String(process.pid));
      closeSync(fd);
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      let pid = NaN;
      try { pid = Number(readFileSync(lock, 'utf8').trim() || NaN); } catch { continue; }
      if (Number.isFinite(pid) && !alive(pid)) { rmSync(lock, { force: true }); continue; }
      if (Date.now() > until) throw new Error(`the line's queue is locked by pid ${pid} (${lock}): wait for it, or remove the lock if that process is gone`);
      sleep(100);
    }
  }
  try { return await fn(); } finally { rmSync(lock, { force: true }); }
}

// ---- changes to the queue

export function setStage(j: Job, stage: Stage, note?: string): void {
  j.stage = stage;
  // the builder has work again: its next report marks it built again
  if (stage === 'building' || stage === 'fixing' || stage === 'queued') delete j.built;
  j.history.push({ stage, at: now(), ...(note ? { note } : {}) });
}

/** add jobs; a key already queued or active is left where it is */
export function addJobs(l: Line, keys: string[], o: { kind?: string; title?: string; note?: string; top?: boolean } = {}): Job[] {
  const added: Job[] = [];
  for (const key of keys) {
    if (!/^[A-Za-z0-9._-]+$/.test(key)) throw new Error(`key "${key}": letters, digits, . _ - only`);
    if (l.jobs.some((j) => j.key === key && !['landed', 'skipped', 'failed'].includes(j.stage)) || added.some((j) => j.key === key)) continue;
    added.push({ key, kind: o.kind ?? 'job', stage: 'queued', history: [{ stage: 'queued', at: now() }], ...(o.title ? { title: o.title } : {}), ...(o.note ? { note: o.note } : {}) });
  }
  if (o.top) l.jobs.unshift(...added); else l.jobs.push(...added);
  return added;
}

/** the job by key (the latest, when it ran more than once) */
export function jobOf(l: Line, key: string | undefined): Job {
  const j = [...l.jobs].reverse().find((x) => x.key === key);
  if (!j) throw new Error(`no job ${key ?? '(none given)'} on the line`);
  return j;
}

export function answer(l: Line, j: Job, text: string): void {
  j.answer = text;
  setStage(j, 'queued', `answer: ${text}`);
  l.jobs.splice(l.jobs.indexOf(j), 1);
  l.jobs.unshift(j);
}

/** move a job to position `pos` (1 = next) among the queued ones */
export function move(l: Line, j: Job, pos: number): void {
  l.jobs.splice(l.jobs.indexOf(j), 1);
  const at = l.jobs.filter((x) => x.stage === 'queued')[Math.max(0, pos - 1)];
  l.jobs.splice(at ? l.jobs.indexOf(at) : l.jobs.length, 0, j);
}

export function review(j: Job, verdict: string, o: { visual?: boolean; note?: string } = {}): void {
  if (verdict !== 'pass' && verdict !== 'blocking') throw new Error('line review <key> pass|blocking [--visual] [--note …]');
  j.review = { verdict, at: new Date().toISOString(), ...(o.visual ? { visual: true } : {}), ...(o.note ? { note: o.note } : {}) };
  setStage(j, verdict === 'pass' ? 'reviewing' : 'fixing', `review: ${verdict}${o.visual ? ' (visual)' : ''}${o.note ? ` — ${o.note}` : ''}`);
}

export function setLanes(l: Line, n: number): void {
  if (!Number.isInteger(n) || n < 1) throw new Error(`line lanes <n>: a whole number ≥ 1 (got ${n})`);
  const beyond = l.jobs.filter((j) => j.lane !== undefined && j.lane > n);
  if (beyond.length) throw new Error(`lanes above ${n} still hold jobs: ${beyond.map((j) => `${j.key} on lane ${j.lane} (${j.stage})`).join(', ')}`);
  l.lanes = n;
}

// ---- lanes: saving a job's work, taking a job

type LineCfg = Pick<Config, 'root' | 'main' | 'lanes' | 'land' | 'line' | 'gate' | 'commit' | 'agents'>;

export const parkedBranch = (key: string) => `parked/${key}`;

/**
 * Save what a lane holds for a job before the lane is reset: its uncommitted work as a `wip` commit and its commits not
 * on main, on `parked/<key>`. Returns the branch, or undefined when the lane holds nothing of its own. Throws (and so
 * refuses the reset) when the work can't be saved.
 */
export function saveLaneWork(cfg: LineCfg, n: number, key: string, log: (s: string) => void = console.log): string | undefined {
  const p = lanePath(cfg, n);
  if (!existsSync(join(p, '.git'))) return undefined;
  const git = gitIn(p);
  git('rebase', '--abort'); git('cherry-pick', '--abort');
  ensureExcluded(cfg.root, excluded(cfg));
  if (git('status', '--porcelain', '--untracked-files=all', '--', ...cfg.lanes.cleanPaths).stdout.trim() || git('diff', '--name-only', 'HEAD').stdout.trim()) {
    git('add', '-A', '--', ...cfg.lanes.cleanPaths.filter((w) => existsSync(join(p, w))));
    git('add', '-u');
    const c = git('commit', '-q', '--no-verify', '-m', `wip ${key}: uncommitted work saved by line take (not reviewed)`);
    if (c.status !== 0) throw new Error(`lane ${n}: could not save ${key}'s uncommitted work (${c.stderr || c.stdout}): refusing to reset the lane`);
  }
  if (Number(git('rev-list', '--count', `${cfg.main}..HEAD`).stdout.trim() || 0) === 0) return undefined;
  const b = parkedBranch(key);
  const r = git('branch', '-f', b, 'HEAD');
  if (r.status !== 0) throw new Error(`lane ${n}: could not save ${key}'s work on ${b} (${r.stderr}): refusing to reset the lane`);
  log(`lane ${n}: ${key}'s work saved on ${b}`);
  return b;
}

/** a job's saved work back on its (reset) lane: its commits, the trailing wip commit as uncommitted changes again */
export function restoreLaneWork(cfg: LineCfg, n: number, key: string): string | undefined {
  const git = gitIn(lanePath(cfg, n)), b = parkedBranch(key);
  if (git('rev-parse', '--verify', '--quiet', `refs/heads/${b}`).status !== 0) return undefined;
  if (Number(git('rev-list', '--count', `${cfg.main}..${b}`).stdout.trim() || 0) === 0) return undefined;
  if (git('cherry-pick', `${cfg.main}..${b}`).status !== 0) {
    git('cherry-pick', '--abort');
    git('reset', '-q', '--hard', cfg.main);
    return `${b} does not apply on ${cfg.main}: restore it by hand (git cherry-pick ${cfg.main}..${b})`;
  }
  if (/^wip /.test(git('log', '-1', '--format=%s').stdout)) { git('reset', '-q', '--soft', 'HEAD~1'); git('reset', '-q'); }
  return `restored from ${b}`;
}

/** paths a lane changed that are shared code (not one job's own, by line.private) */
export function sharedChanges(cfg: LineCfg, n: number): string[] {
  const git = gitIn(lanePath(cfg, n));
  const own = cfg.line.private.map((r) => new RegExp(r));
  const all = [...lines(git('diff', '--name-only', 'HEAD').stdout), ...lines(git('diff', '--name-only', `${cfg.main}...HEAD`).stdout)];
  return [...new Set(all)].filter((f) => !f.startsWith('.cache/') && !own.some((re) => re.test(f)));
}

/**
 * The next queued job onto lane n (1 … l.lanes): the lane's last holder's work saved, the lane reset to main, the
 * job's own saved work restored, and a note when another lane is editing shared code.
 */
export function take(cfg: LineCfg, l: Line, n: number, log: (s: string) => void = console.log): Job | undefined {
  if (!Number.isInteger(n) || n < 1 || n > l.lanes) throw new Error(`no lane ${n}: the line has lanes 1–${l.lanes} (line lanes <n> to change it)`);
  if (l.paused) return undefined;
  const busy = l.jobs.find((j) => j.lane === n && ACTIVE.includes(j.stage));
  if (busy) throw new Error(`lane ${n} is busy (${busy.key}, ${busy.stage})`);
  const j = l.jobs.find((x) => x.stage === 'queued');
  if (!j) return undefined;
  for (const o of l.jobs.filter((x) => x.lane === n)) {
    const b = saveLaneWork(cfg, n, o.key, log);
    if (b && o !== j) o.note = `${o.note ? `${o.note} · ` : ''}work saved on ${b} (lane ${n} taken by ${j.key})`;
    delete o.lane;
  }
  if (j.lane !== undefined && j.lane !== n) { saveLaneWork(cfg, j.lane, j.key, log); delete j.lane; }
  prepareLane(cfg, n, log);
  const restored = restoreLaneWork(cfg, n, j.key);
  if (restored) { j.note = `${j.note ? `${j.note} · ` : ''}${restored}`; log(`lane ${n}: ${j.key} ${restored}`); }
  j.lane = n;
  setStage(j, 'building');
  for (const o of l.jobs.filter((x) => x !== j && x.lane !== undefined && ACTIVE.includes(x.stage))) {
    const shared = sharedChanges(cfg, o.lane!);
    if (shared.length) j.note = `${j.note ? `${j.note} · ` : ''}lane ${o.lane} (${o.key}) is editing shared code: ${shared.join(', ')} — don't edit those files, or wait for it to land`;
  }
  return j;
}

// ---- landing

/** the lanes `land` must leave alone: every lane a job holds in a stage other than 'committed' */
export const unlandable = (cfg: Pick<Config, 'lanes'>, l: Line): string[] => l.jobs.filter((j) => j.lane !== undefined && j.stage !== 'committed').map((j) => laneBranch(cfg, j.lane!));

/** why a committed job's lane didn't land, from land's reasons */
export function waitWhy(cfg: Pick<Config, 'lanes'>, lane: number, waiting: Waiting[]): string {
  const w = waiting.filter((x) => x.branch === laneBranch(cfg, lane) || x.branch === '').map((x) => x.why);
  return `committed, not landed: ${w.length ? w.join('; ') : 'land found nothing to land for this job on its lane'}`;
}

/** land what the lanes committed; mark those jobs landed and keep their `line.keep` files */
export function landLanes(cfg: LineCfg, l: Line, log: (s: string) => void = console.log, waiting?: Waiting[], forge?: Forge): Job[] {
  if (cfg.land.via === 'review') { proposeLanes(cfg, l, log, waiting, forge); return []; }
  const r = landOnce(cfg, { skip: unlandable(cfg, l), log, ...(forge ? { forge } : {}) });
  waiting?.push(...r.waiting);
  const git = gitIn(cfg.root);
  const done: Job[] = [];
  const trailers = [cfg.commit.trailer, ...cfg.commit.accept];
  for (const x of r.landed) {
    const body = git('log', '-1', '--format=%B', x.sha).stdout;
    const key = x.key ?? trailers.map((t) => new RegExp(`^${t}: (\\S+)$`, 'm').exec(body)?.[1]).find(Boolean);
    const j = key ? l.jobs.find((jj) => jj.key === key && jj.stage !== 'landed') : undefined;
    if (!j) continue;
    if (j.lane !== undefined) for (const k of cfg.line.keep) {
      const from = resolve(lanePath(cfg, j.lane), fill(k.from, { key: j.key })), to = resolve(cfg.root, fill(k.to, { key: j.key }));
      if (!existsSync(from)) continue;
      mkdirSync(dirname(to), { recursive: true });
      copyFileSync(from, to);
    }
    j.commit = x.sha; setStage(j, 'landed'); delete j.lane; done.push(j);
  }
  for (const c of r.conflicts) log(`not landed (in the lane: git rebase ${cfg.main}, resolve, then wb commit <key> --retest): ${c}`);
  for (const c of r.failed) log(`not landed (its gates fail on today's ${cfg.main}: fix it in the lane (git commit --amend), then wb commit <key> --retest): ${c}`);
  return done;
}

/** the line.keep files of a job, from its lane into the main checkout */
function keepFiles(cfg: LineCfg, j: Job): void {
  if (j.lane === undefined) return;
  for (const k of cfg.line.keep) {
    const from = resolve(lanePath(cfg, j.lane), fill(k.from, { key: j.key })), to = resolve(cfg.root, fill(k.to, { key: j.key }));
    if (!existsSync(from)) continue;
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(from, to);
  }
}

/** the PR body of a job: what it is, the owner's answer, the review */
export const pullBody = (j: Job) => commitBody(j);

/**
 * land.via "review": each committed job is proposed as its own PR (review.ts) and its lane freed; the owner reviews and
 * merges it. Its keep files are kept now (the lane goes to the next job).
 */
export function proposeLanes(cfg: LineCfg, l: Line, log: (s: string) => void = console.log, waiting?: Waiting[], forge?: Forge): Job[] {
  const out: Job[] = [];
  for (const j of l.jobs.filter((x) => x.lane !== undefined && x.stage === 'committed')) {
    const r = propose(cfg, {
      key: j.key, title: j.title ? `${j.key} ${j.title}` : `${j.kind} ${j.key}`, body: pullBody(j), from: laneBranch(cfg, j.lane!),
      pictures: cfg.line.pictures.map((p) => resolve(lanePath(cfg, j.lane!), fill(p, { key: j.key }))),
    }, { log, ...(forge ? { forge } : {}) });
    if (!r.ok) { waiting?.push({ branch: laneBranch(cfg, j.lane!), why: r.why }); continue; }
    keepFiles(cfg, j);
    j.pull = r.pull;
    setStage(j, 'proposed', `${r.updated ? 'updated' : 'opened'} PR #${r.pull.number}`);
    delete j.lane;
    out.push(j);
  }
  return out;
}

/** what the owner did on the open job PRs, applied to the queue: landed, dropped, or back to the line with a brief */
export function applyReviews(l: Line, results: PollResult[]): Job[] {
  const landed: Job[] = [];
  for (const r of results) {
    const j = [...l.jobs].reverse().find((x) => x.key === r.key && x.stage === 'proposed');
    if (!j) continue;
    if (r.state === 'merged') { j.commit = r.sha; setStage(j, 'landed', `PR #${r.pull} merged`); delete j.pull; landed.push(j); }
    else if (r.state === 'closed') { setStage(j, 'skipped', `PR #${r.pull} closed without merging`); delete j.pull; }
    else if (r.state === 'feedback' || r.state === 'broken') {
      const brief = r.state === 'feedback' ? `The owner's review of PR #${r.pull} (fix it; the fix goes to the same PR):\n${r.brief}` : `PR #${r.pull} no longer goes on main: ${r.why}`;
      j.note = `${j.note ? `${j.note}\n\n` : ''}${brief}`;
      delete j.review;
      setStage(j, 'queued', r.state === 'feedback' ? `review on PR #${r.pull}` : `PR #${r.pull} broken by main`);
      l.jobs.splice(l.jobs.indexOf(j), 1);
      l.jobs.unshift(j);
    }
  }
  return landed;
}

// ---- line next

/** the tree a checkout's sources would commit as now (tracked and untracked, .gitignore respected), without staging */
export function worktreeTree(dir: string): string {
  const idx = join(dir, '.cache/workbench', `index-${process.pid}`);
  mkdirSync(dirname(idx), { recursive: true });
  const env = { ...process.env, GIT_INDEX_FILE: idx };
  try {
    const q = (cmd: string) => sh(cmd, dir, env);
    q('git read-tree HEAD && git add -A');
    return q('git write-tree').output.trim();
  } finally { rmSync(idx, { force: true }); }
}

type Check = { ok: boolean; quick?: boolean; at: string; tree?: string };

/** the facts of a job on its lane: its last check (and whether it is of the lane's sources as they are now) */
export function factsOf(cfg: LineCfg, j: Job): JobFacts {
  const lane = lanePath(cfg, j.lane!);
  const f = resolve(lane, fill(cfg.line.check, { key: j.key }));
  if (!existsSync(f)) return {};
  let c: Check;
  try { c = JSON.parse(readFileSync(f, 'utf8')) as Check; } catch { return {}; }
  const current = !c.tree || c.tree === worktreeTree(lane);
  return { check: { ok: !!c.ok, ...(c.quick ? { quick: true } : {}), at: c.at, current } };
}

/**
 * Each active job's next step. Code does the commit (`wb commit` in the lane, with the job's body) and the landing;
 * the stages are written under the queue's lock, the slow parts (the facts, the commit's gates) run outside it.
 */
export async function next(cfg: LineCfg, o: { log?: (s: string) => void; facts?: (j: Job) => JobFacts; forge?: Forge; retest?: (dir: string, onto: string) => import('./gate.ts').TestRun } = {}): Promise<{ steps: NextStep[]; landed: Job[]; reviews: PollResult[] }> {
  const log = o.log ?? (() => {});
  // the owner's side first: merged PRs land, their words send jobs back (outside the lock: it reads the host)
  const reviews = cfg.land.via === 'review' ? poll(cfg, { log, ...(o.forge ? { forge: o.forge } : {}), ...(o.retest ? { retest: o.retest } : {}) }) : [];
  let fromReviews: Job[] = [];
  if (reviews.length) await withLineLock(cfg, () => { const l = loadLine(cfg); fromReviews = applyReviews(l, reviews); saveLine(cfg, l); });
  const snapshot = loadLine(cfg);
  const steps: NextStep[] = [];
  const stages = new Map<string, { stage: Stage; note: string }>();
  for (const j of snapshot.jobs.filter((x) => x.lane !== undefined && ACTIVE.includes(x.stage))) {
    let s = nextStep(j, (o.facts ?? ((x) => factsOf(cfg, x)))(j), cfg.agents);
    if (s.action === 'commit') {
      const r = commitJob({ cfg, dir: lanePath(cfg, j.lane!), key: j.key, title: j.title ?? j.note?.slice(0, 60) ?? `${j.kind} ${j.key}`, body: commitBody(j), trailers: [`Line-Lane: ${j.lane}`] });
      s = r.ok
        ? { ...s, stage: 'committed', action: 'land', why: 'committed by line next after the review' }
        : { ...s, stage: 'fixing', action: 'fix', agent: { role: 'builder', model: builderModel(cfg.agents, j.kind), context: 'resume' }, why: `the commit's gates refused it: ${(r.error ?? '').replace(/\s+/g, ' ').slice(0, 400)}` };
    }
    if (s.stage !== j.stage) stages.set(j.key, { stage: s.stage, note: s.why });
    steps.push(s);
  }
  let landed: Job[] = [];
  await withLineLock(cfg, () => {
    const l = loadLine(cfg);
    for (const [key, st] of stages) { const j = l.jobs.find((x) => x.key === key && x.lane !== undefined); if (j && j.stage !== st.stage) setStage(j, st.stage, st.note); }
    if (steps.some((s) => s.action === 'land')) {
      const waiting: Waiting[] = [];
      landed = landLanes(cfg, l, log, waiting, o.forge);
      for (const s of steps) if (s.action === 'land') {
        const d = landed.find((j) => j.key === s.key);
        if (d) { s.stage = 'landed'; s.why = `landed ${d.commit}`; continue; }
        const pj = l.jobs.find((j) => j.key === s.key && j.stage === 'proposed');
        if (pj?.pull) { s.stage = 'proposed'; s.action = 'wait'; s.why = `PR #${pj.pull.number} opened for your review · ${pj.pull.url}`; continue; }
        s.action = 'wait';
        s.why = waitWhy(cfg, s.lane, waiting);
      }
    }
    saveLine(cfg, l);
  });
  landed = [...fromReviews, ...landed];
  if (landed.length && cfg.line.onLanded) {
    const r = sh(fill(cfg.line.onLanded, { keys: landed.map((j) => j.key).join(' ') }), cfg.root);
    if (r.status !== 0) log(`line.onLanded failed (the landing stands): ${r.output.trim().split('\n').slice(-5).join(' | ')}`);
  }
  return { steps, landed, reviews };
}

// ---- the summary

const mins = (j: Job) => {
  const a = j.history.find((h) => h.stage === 'building')?.at, b = j.history.at(-1)?.at;
  return a && b ? ((Date.parse(b) - Date.parse(a)) / 60000).toFixed(0) : '';
};

export function describe(cfg: Pick<Config, 'root' | 'lanes'>, l: Line): string {
  const by = (s: Stage) => l.jobs.filter((j) => j.stage === s);
  const q = by('queued'), parked = by('parked'), landed = by('landed'), proposed = by('proposed');
  const active = l.jobs.filter((j) => ACTIVE.includes(j.stage));
  const out = [`line: ${landed.length} landed · ${proposed.length ? `${proposed.length} PR(s) for your review · ` : ''}${active.length} in lanes · ${q.length} queued · ${parked.length} waiting for you${l.paused ? ' · PAUSED' : ''}`];
  for (let n = 1; n <= l.lanes; n++) {
    const j = active.find((x) => x.lane === n);
    out.push(`  lane ${n}: ${j ? `${j.key} ${j.stage}${j.built ? ', built' : ''} (${mins(j)} min)${j.note ? ` — ${j.note}` : ''}` : 'free'}${existsSync(lanePath(cfg, n)) ? '' : ' (not created)'}`);
  }
  for (const j of proposed) out.push(`  PR ${j.key}: #${j.pull?.number ?? '?'} ${j.pull?.url ?? ''}`);
  for (const j of parked) out.push(`  ? ${j.key}: ${j.question}${j.lane !== undefined ? ` (lane ${j.lane} kept)` : ''}`);
  if (q.length) out.push(`  next: ${q.slice(0, 12).map((j) => j.key).join(' ')}${q.length > 12 ? ` … +${q.length - 12}` : ''}`);
  for (const j of landed.slice(-5)) out.push(`  ✓ ${j.key} ${j.commit ?? ''} (${mins(j)} min)`);
  return out.join('\n');
}
