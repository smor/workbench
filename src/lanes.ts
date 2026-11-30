/**
 * Lanes: light, reused git worktrees where agents work, one job at a time.
 * - reused: created once, reset to main before each job (the last job's outputs removed with it);
 * - sparse when the repo says so (`lanes.sparseExclude`): big read-only assets are read from the main checkout;
 * - marked: `.cache/lane.json` says which lane it is and where the main checkout is, so tools run in a lane find the
 *   main checkout's caches and state;
 * - its branch (`lane-<n>`) carries the job's commits until `land` moves them onto main.
 *
 * Ported from 507's lanes.ts; what 507 hardcoded (the figures, its install, its source folders) is config.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Config } from './config.ts';
import { ensureExcluded, gitIn, gitOrThrow, sh } from './git.ts';
import { linkOutside } from './links.ts';

type Lanes = Pick<Config, 'root' | 'main' | 'lanes' | 'land'>;

export const lanePath = (cfg: Pick<Config, 'root' | 'lanes'>, n: number) => resolve(cfg.root, cfg.lanes.dir, String(n));
export const laneBranch = (cfg: Pick<Config, 'lanes'>, n: number) => cfg.lanes.branch.replace('{n}', String(n));
export const MARK = '.cache/lane.json';

/** the main checkout a lane belongs to (from its mark), or `dir` itself */
export function mainOf(dir: string): string {
  try { return (JSON.parse(readFileSync(join(dir, MARK), 'utf8')) as { main: string }).main; } catch { return dir; }
}

/** what workbench keeps out of commits in every repo it works in */
export const excluded = (cfg: Pick<Config, 'lanes' | 'land'> & Partial<Pick<Config, 'nightly'>>) => [cfg.lanes.dir, cfg.land.scratch, ...(cfg.nightly ? [cfg.nightly.worktree] : []), '.cache/workbench'].map((d) => `/${d.replace(/^\/|\/$/g, '')}/`).concat('/.cache/lane.json');

/** create lane n (idempotent): a worktree on its branch at main, sparse if asked, marked, linked, set up */
export function createLane(cfg: Lanes, n: number, log: (s: string) => void = console.log): string {
  const p = lanePath(cfg, n), br = laneBranch(cfg, n);
  if (existsSync(join(p, '.git'))) return p;
  ensureExcluded(cfg.root, excluded(cfg));
  mkdirSync(resolve(p, '..'), { recursive: true });
  const git = gitOrThrow(cfg.root);
  const exists = gitIn(cfg.root)('rev-parse', '--verify', '--quiet', `refs/heads/${br}`).status === 0;
  const sparse = cfg.lanes.sparseExclude.length > 0;
  git('worktree', 'add', ...(sparse ? ['--no-checkout'] : []), ...(exists ? [p, br] : ['-b', br, p, cfg.main]));
  if (sparse) {
    const lane = gitOrThrow(p);
    lane('sparse-checkout', 'set', '--no-cone', '/*', ...cfg.lanes.sparseExclude.map((x) => `!${x}`));
    lane('checkout', br);
    lane('sparse-checkout', 'reapply'); // marks the excluded files skip-worktree (checkout alone leaves them 'deleted')
  }
  mkdirSync(join(p, '.cache'), { recursive: true });
  writeFileSync(join(p, MARK), JSON.stringify({ lane: n, main: cfg.root }));
  linkOutside(cfg.root, p);
  if (cfg.lanes.setup) {
    log(`lane ${n}: ${cfg.lanes.setup}…`);
    const r = sh(cfg.lanes.setup, p);
    if (r.status !== 0) throw new Error(`lane ${n}: ${cfg.lanes.setup} failed:\n${r.output.trim().split('\n').slice(-15).join('\n')}`);
  }
  return p;
}

/** lane n back to main for its next job: branch reset, untracked sources removed, the last job's outputs removed */
export function prepareLane(cfg: Lanes, n: number, log?: (s: string) => void): string {
  const p = lanePath(cfg, n);
  if (!existsSync(join(p, '.git'))) createLane(cfg, n, log);
  const git = gitIn(p);
  git('rebase', '--abort');
  git('cherry-pick', '--abort');
  gitOrThrow(p)('reset', '-q', '--hard', cfg.main);
  gitOrThrow(p)('clean', '-fdq', '--', ...cfg.lanes.cleanPaths);
  for (const d of [...cfg.lanes.resetPaths, '.cache/workbench']) rmSync(resolve(p, d), { recursive: true, force: true });
  return p;
}

/** remove lane n; its branch stays when it carries commits not on main */
export function removeLane(cfg: Lanes, n: number): { branchKept: boolean } {
  const p = lanePath(cfg, n), br = laneBranch(cfg, n);
  if (existsSync(p)) gitOrThrow(cfg.root)('worktree', 'remove', '--force', p);
  const ahead = gitIn(cfg.root)('rev-list', '--count', `${cfg.main}..${br}`);
  if (ahead.status === 0 && ahead.stdout.trim() === '0') { gitIn(cfg.root)('branch', '-D', br); return { branchKept: false }; }
  return { branchKept: ahead.status === 0 };
}
