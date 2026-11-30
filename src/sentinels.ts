/**
 * `wb sentinels [--offline] [--pull] [--hook] | done <id>`: work waiting on another repo (an upstream), checked by plain
 * code instead of remembered. The cross-repo channel: a requester lists what it waits for, the provider's issue says
 * what was asked, and the requester's own check says when it is done.
 *
 * A waiting file (workbench.json `sentinels`, e.g. `sentinels/waiting.json`):
 *
 *   { "upstream": { "path": "~/dev/verb-nurbs-ts", "repo": "smor/verb-nurbs-ts",
 *                   "entry": "dist/index.js", "build": "npm ci --silent && npm run build --silent" },
 *     "tasks": [ { "id", "title", "watch": [{ "issue": "owner/repo#66" }, { "commits": "regex" }],
 *                  "probe": "x.mjs" | "check": "shell command", "probeWhen": "heads-up", "manual": "…",
 *                  "prompt": "what to do once it is ready", "done": "2026-11-26" } ] }
 *
 * (507's `kernel` is read as `upstream`.)
 *
 * - `watch`: the upstream's issues, and commit subjects on its main. An issue closed, a matching commit, or a commit
 *   naming a watched issue: heads-up.
 * - `probe`: `<waiting file's folder>/probes/<file>.mjs`, `export default (U, { root, upstream }) => false | "why"`,
 *   where U is the upstream's `entry` module, run in a child process (a crash or a 90 s hang: not ready), once per
 *   upstream build. `check`: a shell command run in the repo (`{upstream}` filled), ready when it exits 0: the
 *   *Acceptance* line of a cross-repo request, as smor/.github's request form asks for it.
 * - no probe or check: ready once every watched issue is closed and the local build is current with upstream's main.
 * - `manual`: only a person can tell; listed, never reported.
 *
 * Nothing runs by itself: `--hook` prints only what is ready or heads-up (for a session-start hook); the owner says go.
 *
 * Ported from 507's sentinels.ts; the kernel becomes any upstream, and the forge is an adapter.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fill, sh } from './git.ts';
import { github, type Forge, type IssueState } from './forge.ts';

export type Watch = { issue: string } | { commits: string };
export type Task = { id: string; title: string; watch: Watch[]; probe?: string; check?: string; probeWhen?: 'always' | 'heads-up'; manual?: string; prompt: string; done?: string };
export type Upstream = { path: string; repo: string; entry?: string; build?: string };
export type Waiting = { upstream: Upstream; tasks: Task[] };
export type Stage = 'waiting' | 'heads-up' | 'ready' | 'done' | 'manual';
export type Status = { task: Task; stage: Stage; why: string[] };
/** ahead: subjects of the commits not in the local build (not pulled, or pulled and not built) */
export type UpstreamState = { dir: string; head: string; built: boolean; behind: number; ahead: string[]; online: boolean };
type Cache = { build?: string; probes: Record<string, string | false>; issues: Record<string, IssueState>; seen?: string; landed?: Record<string, string[]> };

/** a waiting file, with 507's `kernel` read as `upstream` */
export function loadWaiting(file: string): Waiting {
  const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<Waiting> & { kernel?: Upstream };
  const upstream = raw.upstream ?? raw.kernel;
  if (!upstream?.path || !upstream.repo) throw new Error(`${file}: needs "upstream": { "path", "repo" }`);
  return { upstream, tasks: raw.tasks ?? [] };
}

const gitq = (dir: string, ...a: string[]) => {
  const r = spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8', timeout: 15_000 });
  return r.status === 0 ? r.stdout.trim() : undefined;
};

export function upstreamState(u: Upstream, online: boolean): UpstreamState {
  const dir = u.path.replace(/^~(?=\/)/, homedir());
  const fetched = online && gitq(dir, 'fetch', '-q', 'origin', 'main') !== undefined;
  const head = gitq(dir, 'rev-parse', 'HEAD') ?? '?';
  const headTime = Number(gitq(dir, 'log', '-1', '--format=%ct') ?? 0) * 1000;
  const entry = join(dir, u.entry ?? 'dist/index.js');
  const built = existsSync(entry) && statSync(entry).mtimeMs >= headTime;
  const subjects = (...a: string[]) => (gitq(dir, 'log', '--no-merges', '--format=%s', ...a) ?? '').split('\n').filter(Boolean);
  const unbuilt = existsSync(entry) && !built ? subjects(`--since=@${Math.floor(statSync(entry).mtimeMs / 1000)}`, 'HEAD') : !existsSync(entry) ? subjects('-20', 'HEAD') : [];
  return { dir, head, built, behind: Number(gitq(dir, 'rev-list', '--count', 'HEAD..origin/main') ?? 0), ahead: [...subjects('HEAD..origin/main'), ...unbuilt], online: fetched };
}

/** one probe against the upstream's entry, in a child process (a crash or a hang is "not ready") */
export function runProbe(root: string, probesDir: string, u: UpstreamState & { entry: string }, probe: string): string | false {
  const code = `const U = await import(${JSON.stringify(pathToFileURL(join(u.dir, u.entry)).href)});
const p = (await import(${JSON.stringify(pathToFileURL(join(probesDir, probe)).href)})).default;
let r; try { r = await p(U, { root: ${JSON.stringify(root)}, upstream: ${JSON.stringify(u.dir)}, kernel: ${JSON.stringify(u.dir)} }); } catch { r = false; }
process.stdout.write('\\n@@' + JSON.stringify(r ? String(r) : false));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 90_000 });
  const m = /\n@@(.*)$/.exec(r.stdout ?? '');
  return m ? (JSON.parse(m[1]!) as string | false) : false;
}

export type CheckOptions = { root: string; file: string; online?: boolean; pull?: boolean; forge?: Pick<Forge, 'issueStates'>; log?: (s: string) => void };

export function check(o: CheckOptions): { statuses: Status[]; upstream: UpstreamState } {
  const w = loadWaiting(o.file), log = o.log ?? console.log;
  const entry = w.upstream.entry ?? 'dist/index.js';
  let up = upstreamState(w.upstream, o.online ?? true);
  if (o.pull && (up.behind > 0 || !up.built)) {
    log(`${up.behind ? `pulling ${up.behind} commits and building` : 'building'} ${up.dir}…`);
    for (const cmd of ['git pull --ff-only -q', w.upstream.build ?? 'npm ci --silent && npm run build --silent']) {
      const r = sh(cmd, up.dir);
      if (r.status !== 0) throw new Error(`${cmd} failed in ${up.dir}:\n${r.output.trim().split('\n').slice(-10).join('\n')}`);
    }
    up = { ...upstreamState(w.upstream, false), online: up.online };
  }
  const cachePath = resolve(o.root, '.cache/workbench/sentinels', `${o.file.replace(/[^A-Za-z0-9]+/g, '_').slice(-80)}.json`);
  const cache: Cache = existsSync(cachePath) ? JSON.parse(readFileSync(cachePath, 'utf8')) : { probes: {}, issues: {} };
  const built = join(up.dir, entry);
  const build = `${up.head}:${existsSync(built) ? statSync(built).mtimeMs : 0}`;
  if (cache.build !== build) { cache.build = build; cache.probes = {}; }
  const since = cache.seen && cache.seen !== up.head ? (gitq(up.dir, 'log', '--no-merges', '--format=%s', `${cache.seen}..HEAD`) ?? '').split('\n').filter(Boolean) : [];
  cache.seen = up.head;
  cache.landed ??= {};
  const repos = [...new Set(w.tasks.flatMap((t) => t.watch.flatMap((x) => ('issue' in x ? [x.issue.split('#')[0]!] : []))))];
  const live = up.online && repos.length ? (o.forge ?? github()).issueStates(repos) : undefined;
  if (live) cache.issues = live;
  const issues = cache.issues;
  const probesDir = join(dirname(o.file), 'probes');

  const statuses = w.tasks.map((task): Status => {
    if (task.done) return { task, stage: 'done', why: [`done ${task.done}`] };
    if (task.manual) return { task, stage: 'manual', why: [task.manual] };
    const why: string[] = [];
    let headsUp = false;
    const landed = (cache.landed![task.id] ??= []);
    const land = (subject: string) => { if (!landed.includes(subject)) landed.push(subject); };
    const issueWatches = task.watch.filter((x): x is { issue: string } => 'issue' in x);
    for (const { issue } of issueWatches) {
      if (issues[issue] === 'CLOSED') { headsUp = true; why.push(`${issue.replace(/^.*#/, '#')} closed`); }
      const n = issue.replace(/^.*#/, '#');
      for (const s of since) if (new RegExp(`${n}\\b`).test(s)) land(s);
      const named = up.ahead.find((s) => new RegExp(`${n}\\b`).test(s));
      if (named) { headsUp = true; why.push(`on upstream's main, not in your build: "${named}"`); }
    }
    for (const x of task.watch) {
      if (!('commits' in x)) continue;
      for (const s of since) if (new RegExp(x.commits, 'i').test(s)) land(s);
      const hit = up.ahead.find((s) => new RegExp(x.commits, 'i').test(s));
      if (hit) { headsUp = true; why.push(`on upstream's main, not in your build: "${hit}"`); }
    }
    for (const s of landed) { headsUp = true; why.push(`landed in your build: "${s}"`); }
    if (task.probe || task.check) {
      if (task.probeWhen !== 'heads-up' || headsUp || task.id in cache.probes) {
        if (!(task.id in cache.probes)) {
          if (task.check) { const r = sh(fill(task.check, { upstream: up.dir }), o.root); cache.probes[task.id] = r.status === 0 ? `check passes: ${task.check}` : false; }
          else cache.probes[task.id] = up.built ? runProbe(o.root, probesDir, { ...up, entry }, task.probe!) : false;
        }
        const p = cache.probes[task.id];
        if (p) return { task, stage: 'ready', why: [`${task.check ? '' : 'probe: '}${p}`, ...why] };
      }
    } else if (issueWatches.length && issueWatches.every(({ issue }) => issues[issue] === 'CLOSED')) {
      if (up.behind === 0 && up.built) return { task, stage: 'ready', why: [...why, 'your upstream build is current'] };
      why.push('pull and build upstream to use it');
    }
    return { task, stage: headsUp ? 'heads-up' : 'waiting', why };
  });
  mkdirSync(dirname(cachePath), { recursive: true });
  writeFileSync(cachePath, JSON.stringify(cache, null, 1));
  return { statuses, upstream: up };
}

export function markDone(file: string, id: string, date = new Date().toISOString().slice(0, 10)): void {
  const raw = JSON.parse(readFileSync(file, 'utf8')) as { tasks: Task[] };
  const t = raw.tasks.find((x) => x.id === id);
  if (!t) throw new Error(`no waiting task ${id} (${raw.tasks.map((x) => x.id).join(', ')})`);
  t.done = date;
  writeFileSync(file, JSON.stringify(raw, null, 2) + '\n');
}

const LABEL: Record<Stage, string> = { ready: 'READY   ', 'heads-up': 'HEADS-UP', waiting: 'waiting ', manual: 'manual  ', done: 'done    ' };

export function report(r: { statuses: Status[]; upstream: UpstreamState }, o: { hook?: boolean; name?: string } = {}): string {
  const { statuses, upstream: up } = r;
  const shown = o.hook ? statuses.filter((s) => s.stage === 'ready' || s.stage === 'heads-up') : statuses.filter((s) => s.stage !== 'done');
  const out: string[] = [];
  for (const s of shown) {
    out.push(`${LABEL[s.stage]} ${s.task.id}: ${s.task.title}`);
    for (const w of s.why) out.push(`           ${w}`);
    if (o.hook && s.stage === 'ready') out.push(`           task: ${s.task.prompt}`);
  }
  const list = (a: string[]) => `${a.slice(0, 8).join('; ')}${a.length > 8 ? '; …' : ''}`;
  const k = up.behind
    ? `upstream: your build (${up.dir}) is ${up.behind} commits behind its main${up.ahead.length ? `: ${list(up.ahead)}` : ''}${up.built ? '' : '; its build is older than HEAD'} (\`wb sentinels --pull\` pulls and builds)`
    : up.built ? '' : `upstream: ${up.dir} is pulled but not built (${up.ahead.length} commits: ${list(up.ahead)}): build it there, or \`wb sentinels --pull\``;
  const offline = up.online ? [] : ['(offline: issue states from the last check)'];
  if (o.hook) {
    if (!out.length && !k) return '';
    return [`Sentinels${o.name ? ` for ${o.name}` : ''} (wb sentinels): tell the owner what is ready and ask before running any of it; mark a landed one with \`wb sentinels done <id>\`.`, ...out, ...(k ? [k] : []), ...offline].join('\n');
  }
  return [...out, ...(k ? ['', k] : []), ...offline].join('\n');
}
