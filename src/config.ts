/**
 * `workbench.json`: everything a repo tells workbench about itself (README.md). Found by walking up from the
 * working directory to the git root; a repo without one gets the defaults, so `wb load` and `wb run` work anywhere.
 *
 * Paths in the file are relative to the repo root. `$TMPDIR` and `~` are expanded where a path names a place outside
 * the repo (clean globs). Commands are run with `sh -c` in the repo root; `{key}` and `{onto}` are filled in by the
 * caller.
 */
import { KINDS } from './cost.ts';
import { existsSync, readFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

/** a sweep rule for `clean`: what matches `glob` (one `*` segment at most, in the last part) and is older than `olderThan` */
export type CleanRule = {
  glob: string;
  /** `10m`, `1d`, `2h`: anything touched more recently may belong to a running job (default 10m) */
  olderThan?: string;
  /** only a directory holding this file (a Chrome profile: `Local State`) */
  holding?: string;
  why?: string;
};

/**
 * a scheduled job: `run` in the repo root at `at` (HH:MM) every day (no `run`: `wb <job>`), its output appended to
 * `log` (default `.cache/workbench/night/<job>.log`)
 */
export type NightJob = { job: string; at: string; run?: string; log?: string };

/** the repo's own commands, run with `sh -c`; `{onto}`, `{key}`, `{main}` (the main checkout) are filled in */
export type Gate = {
  /** writes the job's verdict (`.cache/workbench/jobs/<key>/check.json`): run by builders, read by `line next` */
  check?: string;
  /** run before a commit and a landing, on exactly the tree committed */
  typecheck?: string;
  /** the tests a change against `{onto}` can reach; green is the `Tested-Affected` trailer */
  affected?: string;
  /** every test (the nightly) */
  suite?: string;
};

/** which model does what on the line; model names are free text (the agent tool's: opus, sonnet, haiku, or a local one) */
export type Agents = {
  /** the builder's model by job kind; `default` for a kind not listed */
  builder: Record<string, string>;
  reviewer: { model: string; context: 'fresh' };
  /** after blocking findings that include a visual one, fixed and green again: a second look at those only */
  secondLook: { model: string };
};

/** a file kept when a job lands (its lane is reset after): `from` in the lane, `to` in the main checkout; `{key}` filled */
export type Keep = { from: string; to: string };

export type Config = {
  /** short name, used in labels (`local.<name>.<job>`), slot labels and notifications */
  name: string;
  /** the branch jobs land on */
  main: string;
  root: string;
  /** the file the config came from; undefined when defaults are used */
  file?: string;
  governor: {
    slots: number;
    /** where the slot files live: one directory per machine, shared by every repo */
    dir: string;
    diskCleanGB: number;
    diskRefuseGB: number;
    memWaitPct: number;
    /** command prefixes that take a slot under `wb run` (`"pnpm 507 check"`, `"node scripts/gate.cjs"`) */
    heavy: string[];
  };
  clean: CleanRule[];
  night: NightJob[];
  notify: { ntfy?: string };
  lanes: {
    /** where lanes live, relative to the repo */
    dir: string;
    /** a lane's branch, `{n}` its number */
    branch: string;
    max: number;
    /** paths a lane never checks out (`/catalog/originals/*`): read from the main checkout instead */
    sparseExclude: string[];
    /** run in a new lane, and in land's scratch worktree before a retest (`pnpm install --offline --frozen-lockfile`) */
    setup?: string;
    /** untracked files under these paths are removed when a lane is reset (default: the whole tree; ignored files stay) */
    cleanPaths: string[];
    /** removed when a lane is reset, ignored or not: the last job's outputs */
    resetPaths: string[];
  };
  gate: Gate;
  commit: {
    /** the trailer naming a job's commit */
    trailer: string;
    /** older trailers that name a job's commit too (507's `Speedrun-Model`) */
    accept: string[];
    /** the subject: `{key}` and `{title}` */
    subject: string;
    /** globs never staged by `wb commit` (scratch: `tmp/**`, `*.local.*`) */
    exclude: string[];
  };
  land: {
    /** where landings make their scratch worktrees, relative to the repo */
    scratch: string;
    /** how a landing reaches main: `main` moves the main checkout (pushed by hand), `pr` opens a landing PR and never
     * moves main until the host merged it (for a main that takes nothing without a PR) */
    via: 'main' | 'pr';
    /** the remote the landing PR goes to */
    remote: string;
    /** the landing PR's branch: `{stamp}` filled */
    branch: string;
    /** how the host merges the landing PR: `rebase` keeps the tested trees and a linear history */
    merge: 'rebase' | 'merge' | 'squash';
  };
  line: {
    /** the queue, relative to the main checkout (its lock sits beside it) */
    queue: string;
    /** where a job's verdict is, relative to its lane: `{key}` filled */
    check: string;
    /** regexps over repo paths that belong to one job (a model's own folder): other paths are shared code */
    private: string[];
    /** files kept from the lane when its job lands */
    keep: Keep[];
    /** run in the lane after a job is taken (`{key}` filled): pictures of the start, a brief… */
    onTake?: string;
    /** run in the main checkout after jobs land (`{keys}`: the keys, space-separated) */
    onLanded?: string;
    /** the builder's prompt, relative to the main checkout (printed by take and next) */
    prompt?: string;
  };
  agents: Agents;
  nightly: {
    /** where the suite's reports go, relative to the main checkout */
    reports: string;
    /** the full worktree the suite runs in, relative to the main checkout */
    worktree: string;
  };
  /** waiting files (sentinels.ts), relative to the repo */
  sentinels: string[];
  /** what agent jobs cost (cost.ts, #41): the kinds of work, each with the regexps of the paths that belong to it (the
   * first kind that matches a changed file counts it; a file no kind matches is `code`) */
  cost: { kinds: Record<string, string[]> };
  /** `wb tower`: the project that follows these repos' issues (tower/); undefined when the repo has no tower section */
  tower?: Tower;
  /** where `wb dispatch` finds each tower repo on this machine, and how to run that repo's own wb */
  dispatch?: Dispatch;
};

/** `wb dispatch`'s machine name (in its comment) and, per repo, its checkout (`~` expanded) and its wb command */
export type Dispatch = { machine: string; repos: Record<string, { dir: string; wb: string }> };

/** a night job `wb tower` reports on: its repo, its name, the history file it appends one JSON line to per night */
export type TowerNight = { repo: string; job: string; history: string };

export type Tower = {
  /** `owner/name` of every repo whose issues and PRs the project follows */
  repos: string[];
  /** the GitHub project (v2), by its owner's login and its number */
  project: { owner: string; number: number };
  /** the login whose review requests and labels count (the owner of the repos) */
  owner: string;
  /** night jobs, their history paths expanded (`~`) */
  nights: TowerNight[];
};

type Raw = Partial<Pick<Config, 'name' | 'main' | 'clean' | 'night' | 'gate'>> & {
  line?: Partial<Config['line']>;
  nightly?: Partial<Config['nightly']>;
  sentinels?: string | string[];
  tower?: Omit<Tower, 'nights'> & { nights?: TowerNight[] };
  dispatch?: Dispatch;
  agents?: { builder?: Record<string, string>; reviewer?: Partial<Agents['reviewer']>; secondLook?: Partial<Agents['secondLook']> };
  governor?: Partial<Config['governor']>;
  notify?: Partial<Config['notify']>;
  lanes?: Partial<Config['lanes']>;
  commit?: Partial<Config['commit']>;
  land?: Partial<Config['land']>;
  cost?: Partial<Config['cost']>;
};

/** an environment variable by its workbench name, then its 507 name (read during the move from 507) */
export function env(name: string, legacy?: string): string | undefined {
  const v = process.env[`WB_${name}`];
  if (v !== undefined && v !== '') return v;
  const l = legacy ? process.env[legacy] : undefined;
  return l !== undefined && l !== '' ? l : undefined;
}

const num = (v: string | undefined, d: number) => (v !== undefined && Number.isFinite(Number(v)) ? Number(v) : d);

/** `~/x`, `$TMPDIR/x`, `$HOME/x` → absolute; a relative path is the repo's */
export function expand(p: string, root: string): string {
  const t = p.replace(/^~(?=\/|$)/, homedir()).replace(/\$\{?TMPDIR\}?/g, tmpdir().replace(/\/$/, '')).replace(/\$\{?HOME\}?/g, homedir());
  return resolve(root, t);
}

/** the repo root above `cwd` (the nearest `.git`, a file in a worktree or a directory), else cwd */
export function repoRoot(cwd: string): string {
  for (let d = resolve(cwd); ; d = dirname(d)) {
    if (existsSync(join(d, '.git'))) return d;
    if (dirname(d) === d) return resolve(cwd);
  }
}

/** the nearest workbench.json from cwd up to the repo root */
export function findConfig(cwd: string): string | undefined {
  const top = repoRoot(cwd);
  for (let d = resolve(cwd); ; d = dirname(d)) {
    const f = join(d, 'workbench.json');
    if (existsSync(f)) return f;
    if (d === top || dirname(d) === d) return undefined;
  }
}

const TOP = new Set(['$schema', '$comment', 'name', 'main', 'governor', 'clean', 'night', 'notify', 'lanes', 'gate', 'commit', 'land', 'line', 'agents', 'sentinels', 'tower', 'dispatch', 'cost']);
type Kind = 'string' | 'number' | 'strings' | 'keeps' | 'models' | 'object';
/** the objects of workbench.json whose keys are known: each key's kind */
const OBJECTS: Record<string, Record<string, Kind>> = {
  governor: { slots: 'number', dir: 'string', diskCleanGB: 'number', diskRefuseGB: 'number', memWaitPct: 'number', heavy: 'strings' },
  notify: { ntfy: 'string' },
  lanes: { dir: 'string', branch: 'string', max: 'number', sparseExclude: 'strings', setup: 'string', cleanPaths: 'strings', resetPaths: 'strings' },
  gate: { check: 'string', typecheck: 'string', affected: 'string', suite: 'string' },
  commit: { trailer: 'string', accept: 'strings', subject: 'string', exclude: 'strings' },
  land: { scratch: 'string', via: 'string', remote: 'string', branch: 'string', merge: 'string' },
  line: { queue: 'string', check: 'string', private: 'strings', keep: 'keeps', onTake: 'string', onLanded: 'string', prompt: 'string' },
  agents: { builder: 'models', reviewer: 'object', secondLook: 'object' },
  nightly: { reports: 'string', worktree: 'string' },
  cost: { kinds: 'object' },
};
const isKind = (v: unknown, k: Kind): boolean => {
  switch (k) {
    case 'strings': return Array.isArray(v) && v.every((x) => typeof x === 'string');
    case 'number': return typeof v === 'number' && v >= 0;
    case 'string': return typeof v === 'string';
    case 'keeps': return Array.isArray(v) && v.every((x) => typeof x?.from === 'string' && typeof x?.to === 'string');
    case 'models': return typeof v === 'object' && v !== null && Object.values(v).every((x) => typeof x === 'string');
    case 'object': return typeof v === 'object' && v !== null && !Array.isArray(v);
  }
};
const AT = /^(([01]?\d|2[0-3]|\*):[0-5]\d|\*\/(0?[1-9]|[1-5]\d))$/;

/** what is wrong with a raw config (unknown keys are errors: a typo would otherwise be silently ignored) */
export function problems(raw: unknown): string[] {
  const out: string[] = [];
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return ['workbench.json: not an object'];
  const r = raw as Record<string, unknown>;
  for (const k of Object.keys(r)) if (!TOP.has(k)) out.push(`unknown key "${k}"`);
  if (r.name !== undefined && (typeof r.name !== 'string' || !/^[a-z0-9][a-z0-9._-]*$/i.test(r.name))) out.push('name: letters, digits, . _ - only');
  if (r.main !== undefined && typeof r.main !== 'string') out.push('main: a branch name');
  for (const [name, keys] of Object.entries(OBJECTS)) {
    const o = r[name];
    if (o === undefined) continue;
    if (typeof o !== 'object' || o === null || Array.isArray(o)) { out.push(`${name}: an object`); continue; }
    for (const [k, v] of Object.entries(o)) {
      const kind = keys[k];
      if (!kind) out.push(`${name}: unknown key "${k}"`);
      else if (!isKind(v, kind)) out.push(`${name}.${k}: ${{ strings: 'a list of strings', keeps: 'a list of {from, to}', models: 'job kind → model name', object: 'an object', number: 'a number', string: 'a string' }[kind]}`);
    }
  }
  if (r.sentinels !== undefined && typeof r.sentinels !== 'string' && !isKind(r.sentinels, 'strings')) out.push('sentinels: a path, or a list of paths');
  const sub = (r.commit as { subject?: unknown } | undefined)?.subject;
  if (typeof sub === 'string' && !sub.includes('{key}')) out.push('commit.subject: must hold {key}');
  for (const re of ((r.line as { private?: unknown } | undefined)?.private as string[] | undefined) ?? []) { try { new RegExp(re); } catch { out.push(`line.private: "${re}" is not a regexp`); } }
  const br = (r.lanes as { branch?: unknown } | undefined)?.branch;
  if (typeof br === 'string' && !br.includes('{n}')) out.push('lanes.branch: must hold {n}');
  const ld = r.land as { via?: unknown; merge?: unknown; branch?: unknown } | undefined;
  if (ld?.via !== undefined && !['main', 'pr'].includes(ld.via as string)) out.push('land.via: main or pr');
  if (ld?.merge !== undefined && !['rebase', 'merge', 'squash'].includes(ld.merge as string)) out.push('land.merge: rebase, merge or squash');
  if (typeof ld?.branch === 'string' && !ld.branch.includes('{stamp}')) out.push('land.branch: must hold {stamp}');
  if (r.clean !== undefined) {
    if (!Array.isArray(r.clean)) out.push('clean: a list of rules');
    else r.clean.forEach((c: unknown, i) => {
      const x = c as Partial<CleanRule> | null;
      if (!x || typeof x.glob !== 'string') out.push(`clean[${i}]: needs a glob`);
      else if (x.glob.split('/').slice(0, -1).some((s) => s.includes('*'))) out.push(`clean[${i}]: * only in the last part of the path`);
      if (x?.olderThan !== undefined && ms(x.olderThan) === undefined) out.push(`clean[${i}].olderThan: like 10m, 2h, 1d`);
    });
  }
  if (r.night !== undefined) {
    if (!Array.isArray(r.night)) out.push('night: a list of jobs');
    else r.night.forEach((n: unknown, i) => {
      const x = n as Partial<NightJob> | null;
      if (!x || typeof x.job !== 'string' || !/^[a-z0-9-]+$/.test(x.job)) out.push(`night[${i}]: needs a job name (a-z 0-9 -)`);
      if (!x || typeof x.at !== 'string' || !AT.test(x.at)) out.push(`night[${i}]: at is HH:MM (every day), *:MM (every hour) or */N (every N minutes, 1 to 59)`);
      if (x?.run !== undefined && typeof x.run !== 'string') out.push(`night[${i}].run: a command`);
      if (x?.log !== undefined && typeof x.log !== 'string') out.push(`night[${i}].log: a path`);
      for (const k of Object.keys(x ?? {})) if (!['job', 'at', 'run', 'log'].includes(k)) out.push(`night[${i}]: unknown key "${k}"`);
    });
  }
  for (const [k, v] of Object.entries(((r.cost as { kinds?: unknown } | undefined)?.kinds as Record<string, unknown> | undefined) ?? {})) {
    if (!isKind(v, 'strings')) { out.push(`cost.kinds.${k}: a list of regexps`); continue; }
    for (const re of v as string[]) { try { new RegExp(re); } catch { out.push(`cost.kinds.${k}: "${re}" is not a regexp`); } }
  }
  if (r.tower !== undefined) out.push(...towerProblems(r.tower));
  if (r.dispatch !== undefined) out.push(...dispatchProblems(r.dispatch, Array.isArray((r.tower as { repos?: unknown } | undefined)?.repos) ? (r.tower as { repos: unknown[] }).repos : []));
  return out;
}

const SLUG = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

function towerProblems(t: unknown): string[] {
  if (typeof t !== 'object' || t === null || Array.isArray(t)) return ['tower: an object'];
  const out: string[] = [];
  const x = t as Record<string, unknown>;
  for (const k of Object.keys(x)) if (!['repos', 'project', 'owner', 'nights'].includes(k)) out.push(`tower: unknown key "${k}"`);
  const repos = Array.isArray(x.repos) ? x.repos : [];
  if (!Array.isArray(x.repos) || !repos.length) out.push('tower.repos: a list of owner/name, at least one');
  for (const r of repos) if (typeof r !== 'string' || !SLUG.test(r)) out.push(`tower.repos: "${String(r)}" is not owner/name`);
  const seen = repos.map((r) => String(r).toLowerCase());
  if (new Set(seen).size !== seen.length) out.push('tower.repos: a repo is listed twice');
  const p = x.project as Record<string, unknown> | undefined;
  if (typeof p !== 'object' || p === null || Array.isArray(p)) out.push('tower.project: {owner, number}');
  else {
    for (const k of Object.keys(p)) if (!['owner', 'number'].includes(k)) out.push(`tower.project: unknown key "${k}"`);
    if (typeof p.owner !== 'string' || !p.owner) out.push('tower.project.owner: a login');
    if (typeof p.number !== 'number' || !Number.isInteger(p.number) || p.number < 1) out.push('tower.project.number: a project number');
  }
  if (typeof x.owner !== 'string' || !x.owner) out.push('tower.owner: a login');
  if (x.nights !== undefined) {
    if (!Array.isArray(x.nights)) out.push('tower.nights: a list of {repo, job, history}');
    else x.nights.forEach((n: unknown, i) => {
      const y = n as Record<string, unknown> | null;
      for (const k of Object.keys(y ?? {})) if (!['repo', 'job', 'history'].includes(k)) out.push(`tower.nights[${i}]: unknown key "${k}"`);
      if (typeof y?.repo !== 'string' || !repos.includes(y.repo)) out.push(`tower.nights[${i}].repo: one of tower.repos`);
      if (typeof y?.job !== 'string' || !/^[a-z0-9-]+$/.test(y.job)) out.push(`tower.nights[${i}].job: a job name (a-z 0-9 -)`);
      if (typeof y?.history !== 'string' || !y.history) out.push(`tower.nights[${i}].history: a path`);
    });
  }
  return out;
}

function dispatchProblems(d: unknown, repos: unknown[]): string[] {
  if (typeof d !== 'object' || d === null || Array.isArray(d)) return ['dispatch: an object'];
  const out: string[] = [];
  const x = d as Record<string, unknown>;
  for (const k of Object.keys(x)) if (!['machine', 'repos'].includes(k)) out.push(`dispatch: unknown key "${k}"`);
  if (typeof x.machine !== 'string' || !x.machine) out.push('dispatch.machine: a name for this machine');
  const r = x.repos as Record<string, unknown> | undefined;
  if (typeof r !== 'object' || r === null || Array.isArray(r)) return [...out, 'dispatch.repos: {"owner/name": {dir, wb}}'];
  for (const [repo, v] of Object.entries(r)) {
    if (!repos.includes(repo)) out.push(`dispatch.repos: "${repo}" is not in tower.repos`);
    if (typeof v !== 'object' || v === null || Array.isArray(v)) { out.push(`dispatch.repos["${repo}"]: {dir, wb}`); continue; }
    const y = v as Record<string, unknown> | null;
    for (const k of Object.keys(y ?? {})) if (!['dir', 'wb'].includes(k)) out.push(`dispatch.repos["${repo}"]: unknown key "${k}"`);
    if (typeof y?.dir !== 'string' || !y.dir) out.push(`dispatch.repos["${repo}"].dir: its checkout`);
    if (typeof y?.wb !== 'string' || !y.wb) out.push(`dispatch.repos["${repo}"].wb: the command that runs its wb`);
  }
  return out;
}

/** `10m` → ms; undefined when it doesn't parse */
export function ms(s: string): number | undefined {
  const m = /^(\d+(?:\.\d+)?)\s*(s|m|h|d)$/.exec(s.trim());
  if (!m) return undefined;
  return Number(m[1]) * { s: 1e3, m: 60e3, h: 3600e3, d: 86400e3 }[m[2] as 's' | 'm' | 'h' | 'd'];
}

/** the config for the repo around `cwd`: the file's values over the defaults, then the environment over both */
export function loadConfig(cwd = process.cwd()): Config {
  const file = findConfig(cwd);
  const root = file ? dirname(file) : repoRoot(cwd);
  let raw: Raw = {};
  if (file) {
    let parsed: unknown;
    try { parsed = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { throw new Error(`${file}: ${(e as Error).message}`); }
    const p = problems(parsed);
    if (p.length) throw new Error(`${file}:\n  ${p.join('\n  ')}`);
    raw = parsed as Raw;
  }
  const g = raw.governor ?? {};
  const ntfy = env('NTFY', 'NTFY_507') ?? raw.notify?.ntfy;
  return {
    name: raw.name ?? root.split('/').at(-1) ?? 'repo',
    main: raw.main ?? 'main',
    root,
    ...(file ? { file } : {}),
    governor: {
      slots: Math.max(1, num(env('SLOTS', 'SLOTS_507'), g.slots ?? 3)),
      dir: expand(env('SLOTS_DIR', 'SLOTS_DIR_507') ?? g.dir ?? '~/.cache/workbench/slots', root),
      diskCleanGB: num(env('DISK_CLEAN_GB', 'DISK_CLEAN_GB_507'), g.diskCleanGB ?? 15),
      diskRefuseGB: num(env('DISK_REFUSE_GB', 'DISK_REFUSE_GB_507'), g.diskRefuseGB ?? 8),
      memWaitPct: num(env('MEM_WAIT_PCT', 'MEM_WAIT_PCT_507'), g.memWaitPct ?? 15),
      heavy: g.heavy ?? [],
    },
    clean: raw.clean ?? [],
    night: raw.night ?? [],
    notify: ntfy ? { ntfy } : {},
    lanes: {
      dir: raw.lanes?.dir ?? '.claude/lanes',
      branch: raw.lanes?.branch ?? 'lane-{n}',
      max: raw.lanes?.max ?? 2,
      sparseExclude: raw.lanes?.sparseExclude ?? [],
      ...(raw.lanes?.setup ? { setup: raw.lanes.setup } : {}),
      cleanPaths: raw.lanes?.cleanPaths ?? ['.'],
      resetPaths: raw.lanes?.resetPaths ?? [],
    },
    gate: raw.gate ?? {},
    commit: {
      trailer: raw.commit?.trailer ?? 'Workbench-Job',
      accept: raw.commit?.accept ?? ['Speedrun-Model'],
      subject: raw.commit?.subject ?? '{key} {title}',
      exclude: raw.commit?.exclude ?? [],
    },
    land: { scratch: raw.land?.scratch ?? '.claude/land', via: raw.land?.via ?? 'main', remote: raw.land?.remote ?? 'origin', branch: raw.land?.branch ?? 'land/{stamp}', merge: raw.land?.merge ?? 'rebase' },
    line: {
      queue: raw.line?.queue ?? '.cache/workbench/queue.json',
      check: raw.line?.check ?? '.cache/workbench/jobs/{key}/check.json',
      private: raw.line?.private ?? [],
      keep: raw.line?.keep ?? [],
      ...(raw.line?.onTake ? { onTake: raw.line.onTake } : {}),
      ...(raw.line?.onLanded ? { onLanded: raw.line.onLanded } : {}),
      ...(raw.line?.prompt ? { prompt: raw.line.prompt } : {}),
    },
    agents: {
      builder: { default: 'opus', ...(raw.agents?.builder ?? {}) },
      reviewer: { model: raw.agents?.reviewer?.model ?? 'opus', context: 'fresh' },
      secondLook: { model: raw.agents?.secondLook?.model ?? 'sonnet' },
    },
    nightly: { reports: raw.nightly?.reports ?? '.cache/workbench/nightly', worktree: raw.nightly?.worktree ?? '.claude/nightly' },
    sentinels: typeof raw.sentinels === 'string' ? [raw.sentinels] : raw.sentinels ?? [],
    cost: { kinds: raw.cost?.kinds ?? KINDS },
    ...(raw.dispatch ? { dispatch: { ...raw.dispatch, repos: Object.fromEntries(Object.entries(raw.dispatch.repos).map(([k, v]) => [k, { ...v, dir: expand(v.dir, root) }])) } } : {}),
    ...(raw.tower ? { tower: { ...raw.tower, nights: (raw.tower.nights ?? []).map((n) => ({ ...n, history: expand(n.history, root) })) } } : {}),
  };
}
