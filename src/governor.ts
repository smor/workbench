/**
 * The resource governor: heavy jobs take a machine-wide slot first, so parallel lanes and night jobs from every repo
 * on the machine never pile up enough test forks, compilers and browsers to swap it (507's crash of 2026-11-21: a
 * 16 GB Mac, a nearly full disk).
 *
 * - **Slots:** files `<dir>/slot-<i>` (default `~/.cache/workbench/slots`, one directory for every repo), created
 *   exclusively, holding the owner's pid, label and repo; a slot whose pid is gone is stale and taken over.
 * - **Children inherit:** the holder sets `WB_SLOT` (and `SLOT_507`, for 507's tools during the move) in its
 *   environment, so the commands it spawns run under its slot instead of waiting for another (which would deadlock
 *   with one slot).
 * - **Guards** before taking a slot: free disk under `diskCleanGB` → `clean` first; under `diskRefuseGB` → refuse.
 *   Free memory under `memWaitPct` → wait. Memory is read on macOS (kern.memorystatus_level) and Linux
 *   (/proc/meminfo, MemAvailable / MemTotal).
 *
 * Ported from 507's governor.ts.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { clean, freeBytes, gb } from './clean.ts';
import type { Config } from './config.ts';

export type Holder = { slot: string; pid: number; label: string; since: string; cwd: string; repo?: string };
type Gov = Pick<Config, 'governor' | 'clean' | 'root' | 'name'>;

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };

/** who holds what (stale slots are left out and removed) */
export function holders(dir: string): Holder[] {
  if (!existsSync(dir)) return [];
  const out: Holder[] = [];
  for (const n of readdirSync(dir).filter((x) => x.startsWith('slot-')).sort()) {
    const p = join(dir, n);
    try {
      const h = JSON.parse(readFileSync(p, 'utf8')) as Omit<Holder, 'slot'>;
      if (alive(h.pid)) out.push({ slot: n, ...h }); else rmSync(p, { force: true });
    } catch { rmSync(p, { force: true }); }
  }
  return out;
}

/** free memory in % of the total: macOS and Linux; undefined elsewhere */
export function memoryFree(platform = process.platform, meminfo = '/proc/meminfo'): number | undefined {
  if (platform === 'darwin') {
    const r = spawnSync('sysctl', ['-n', 'kern.memorystatus_level'], { encoding: 'utf8' });
    const v = Number(r.stdout.trim());
    return r.status === 0 && r.stdout.trim() !== '' && Number.isFinite(v) ? v : undefined;
  }
  if (platform === 'linux' && existsSync(meminfo)) return linuxFree(readFileSync(meminfo, 'utf8'));
  return undefined;
}

/** MemAvailable / MemTotal of a /proc/meminfo, in % (rounded) */
export function linuxFree(text: string): number | undefined {
  const kb = (k: string) => Number(new RegExp(`^${k}:\\s+(\\d+)`, 'm').exec(text)?.[1]);
  const total = kb('MemTotal'), avail = kb('MemAvailable');
  return total > 0 && Number.isFinite(avail) ? Math.round((avail / total) * 100) : undefined;
}

function tryTake(cfg: Gov, label: string): string | undefined {
  const dir = cfg.governor.dir;
  mkdirSync(dir, { recursive: true });
  holders(dir); // drops stale slots
  // written whole first, then hard-linked into place: link fails when the slot exists, and a reader never sees a
  // slot file before its content (an empty one would look stale and be taken over)
  const tmp = join(dir, `.${process.pid}-${Math.random().toString(36).slice(2)}`);
  writeFileSync(tmp, JSON.stringify({ pid: process.pid, label, since: new Date().toISOString(), cwd: process.cwd(), repo: cfg.name }));
  try {
    for (let i = 0; i < cfg.governor.slots; i++) {
      const p = join(dir, `slot-${i}`);
      try { linkSync(tmp, p); return p; } catch { /* taken */ }
    }
    return undefined;
  } finally {
    rmSync(tmp, { force: true });
  }
}

/** disk and memory guards; throws when the disk is too full to work */
export async function guard(cfg: Gov, log: (s: string) => void = console.error, o: { free?: (p: string) => number; mem?: () => number | undefined; sleep?: (ms: number) => Promise<void> } = {}): Promise<void> {
  const free = o.free ?? freeBytes, mem = o.mem ?? (() => memoryFree());
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const { diskCleanGB, diskRefuseGB, memWaitPct } = cfg.governor;
  if (free(cfg.root) < diskCleanGB * 2 ** 30 && cfg.clean.length) {
    const swept = clean({ root: cfg.root, rules: cfg.clean });
    log(`governor: low disk, cleaned ${swept.length} leftovers → ${gb(free(cfg.root))} free`);
  }
  const left = free(cfg.root);
  if (left < diskRefuseGB * 2 ** 30) throw new Error(`governor: only ${gb(left)} free on the disk (under ${diskRefuseGB} GB): free some space (wb clean, build outputs, other projects) before running heavy jobs`);
  let told = 0;
  for (let m = mem(); m !== undefined && m < memWaitPct; m = mem()) {
    if (Date.now() - told > 30_000) { log(`governor: memory ${m}% free (< ${memWaitPct}%), waiting…`); told = Date.now(); }
    await sleep(2000);
  }
}

/** whether this process already runs under a slot (its parent holds one) */
export const underSlot = () => !!(process.env.WB_SLOT || process.env.SLOT_507);

/**
 * Run `fn` holding a heavy slot (waiting for one), after the guards. Nested calls, and children of a holder, run at
 * once under the holder's slot.
 */
export async function withSlot<T>(cfg: Gov, label: string, fn: () => Promise<T>, log: (s: string) => void = console.error): Promise<T> {
  if (underSlot()) return fn();
  await guard(cfg, log);
  let p = tryTake(cfg, label), told = 0;
  while (!p) {
    if (Date.now() - told > 30_000) { log(`governor: ${cfg.governor.slots} heavy slot(s) busy (${holders(cfg.governor.dir).map((h) => `${h.repo ?? '?'}: ${h.label}`).join(', ')}), waiting…`); told = Date.now(); }
    await new Promise((r) => setTimeout(r, 1000));
    p = tryTake(cfg, label);
  }
  const release = () => rmSync(p, { force: true });
  process.once('exit', release);
  process.env.WB_SLOT = label;
  process.env.SLOT_507 = label;
  try {
    return await fn();
  } finally {
    delete process.env.WB_SLOT;
    delete process.env.SLOT_507;
    release();
    process.removeListener('exit', release);
  }
}

/**
 * whether `wb run <cmd…>` takes a slot without being told (`--heavy`): the command starts with one of
 * governor.heavy, word for word (`"pnpm 507 check"` matches `pnpm 507 check 2 --quick`, not `pnpm 507 checkout`)
 */
export function isHeavy(cfg: Pick<Config, 'governor'>, argv: string[]): boolean {
  const line = `${argv.join(' ')} `;
  return cfg.governor.heavy.some((h) => line.startsWith(`${h.trim()} `));
}
