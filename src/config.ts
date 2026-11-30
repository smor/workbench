/**
 * `workbench.json`: everything a repo tells workbench about itself (README.md). Found by walking up from the
 * working directory to the git root; a repo without one gets the defaults, so `wb load` and `wb run` work anywhere.
 *
 * Paths in the file are relative to the repo root. `$TMPDIR` and `~` are expanded where a path names a place outside
 * the repo (clean globs). Commands are run with `sh -c` in the repo root; `{key}` and `{onto}` are filled in by the
 * caller.
 */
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
};

type Raw = Partial<Omit<Config, 'root' | 'file' | 'governor' | 'notify'>> & {
  governor?: Partial<Config['governor']>;
  notify?: Partial<Config['notify']>;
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

const TOP = new Set(['$schema', '$comment', 'name', 'main', 'governor', 'clean', 'night', 'notify', 'lanes', 'gate', 'agents', 'sentinels', 'trailers']);
const GOV = new Set(['slots', 'dir', 'diskCleanGB', 'diskRefuseGB', 'memWaitPct', 'heavy']);
const AT = /^([01]?\d|2[0-3]):[0-5]\d$/;

/** what is wrong with a raw config (unknown keys are errors: a typo would otherwise be silently ignored) */
export function problems(raw: unknown): string[] {
  const out: string[] = [];
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return ['workbench.json: not an object'];
  const r = raw as Record<string, unknown>;
  for (const k of Object.keys(r)) if (!TOP.has(k)) out.push(`unknown key "${k}"`);
  if (r.name !== undefined && (typeof r.name !== 'string' || !/^[a-z0-9][a-z0-9._-]*$/i.test(r.name))) out.push('name: letters, digits, . _ - only');
  if (r.main !== undefined && typeof r.main !== 'string') out.push('main: a branch name');
  if (r.governor !== undefined) {
    if (typeof r.governor !== 'object' || r.governor === null) out.push('governor: an object');
    else for (const [k, v] of Object.entries(r.governor)) {
      if (!GOV.has(k)) out.push(`governor: unknown key "${k}"`);
      else if (k === 'heavy' ? !Array.isArray(v) || v.some((x) => typeof x !== 'string') : k === 'dir' ? typeof v !== 'string' : typeof v !== 'number' || v < 0) out.push(`governor.${k}: wrong type`);
    }
  }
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
      if (!x || typeof x.at !== 'string' || !AT.test(x.at)) out.push(`night[${i}]: at is HH:MM`);
      if (x?.run !== undefined && typeof x.run !== 'string') out.push(`night[${i}].run: a command`);
      if (x?.log !== undefined && typeof x.log !== 'string') out.push(`night[${i}].log: a path`);
      for (const k of Object.keys(x ?? {})) if (!['job', 'at', 'run', 'log'].includes(k)) out.push(`night[${i}]: unknown key "${k}"`);
    });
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
  };
}
