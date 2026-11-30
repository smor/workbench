/**
 * `wb clean [--dry]`: give the disk back. Sweeps what the repo's tools leave behind, as its workbench.json lists it
 * (`clean`: globs, each with an age and optionally a file the match must hold). Anything touched more recently than
 * its rule's `olderThan` (default 10 minutes) is kept: it may belong to a running job.
 *
 * Ported from 507's clean.ts: its Chrome profiles and snapshots become rules in 507's workbench.json.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { expand, ms, type CleanRule } from './config.ts';

export type Swept = { path: string; bytes: number; why: string };

const DEFAULT_AGE = 10 * 60_000;

function sizeOf(p: string): number {
  const r = spawnSync('du', ['-sk', p], { encoding: 'utf8' });
  return r.status === 0 ? Number(r.stdout.split(/\s/)[0]) * 1024 : 0;
}

/** a last path part with `*` wildcards → a RegExp over names */
const pattern = (part: string) => new RegExp(`^${part.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);

/** the paths a rule matches now (not yet filtered by age) */
export function matches(rule: CleanRule, root: string): string[] {
  const full = expand(rule.glob, root);
  const dir = dirname(full), last = basename(full);
  if (!existsSync(dir)) return [];
  if (!last.includes('*')) return existsSync(full) ? [full] : [];
  const re = pattern(last);
  return readdirSync(dir).filter((n) => re.test(n)).map((n) => join(dir, n));
}

/** what `clean` would remove (and removes unless dry) */
export function clean(o: { root: string; rules: CleanRule[]; dry?: boolean; now?: number }): Swept[] {
  const now = o.now ?? Date.now();
  const out: Swept[] = [];
  for (const rule of o.rules) {
    const age = rule.olderThan ? ms(rule.olderThan) ?? DEFAULT_AGE : DEFAULT_AGE;
    for (const p of matches(rule, o.root)) {
      let st;
      try { st = statSync(p); } catch { continue; }
      if (now - st.mtimeMs <= age) continue;
      if (rule.holding && !existsSync(join(p, rule.holding))) continue;
      if (out.some((s) => s.path === p)) continue;
      out.push({ path: p, bytes: sizeOf(p), why: rule.why ?? rule.glob });
    }
  }
  if (!o.dry) for (const s of out) rmSync(s.path, { recursive: true, force: true });
  return out;
}

/** free space on the volume holding `path`, bytes */
export function freeBytes(path: string): number {
  const r = spawnSync('df', ['-k', path], { encoding: 'utf8' });
  const cols = r.stdout.trim().split('\n').at(-1)?.split(/\s+/) ?? [];
  return Number(cols[3] ?? 0) * 1024;
}

export const gb = (b: number) => `${(b / 2 ** 30).toFixed(1)} GB`;
