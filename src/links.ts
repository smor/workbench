/**
 * Packages linked outside the repo (`"x": "link:../../../verb-nurbs-ts"` in a workspace package.json) resolve
 * relative to the checkout. A worktree elsewhere (a lane, land's scratch, the nightly) gets a symlink at the same
 * relative place, pointing where the main checkout's link points, so its install and its tests find them.
 *
 * Ported from 507's nightly.ts (#27).
 */
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, symlinkSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { gitOrThrow, lines } from './git.ts';

/** the `link:` dependencies of the repo's package.json files that point outside it: [package dir, spec] */
export function outsideLinks(root: string): { dir: string; spec: string }[] {
  const dirs = lines(gitOrThrow(root)('ls-files', '--', 'package.json', '*/package.json')).filter((f) => !f.includes('node_modules')).map((f) => dirname(f));
  const out: { dir: string; spec: string }[] = [];
  for (const d of dirs) {
    let pkg: Record<string, Record<string, string> | undefined>;
    try { pkg = JSON.parse(readFileSync(join(root, d, 'package.json'), 'utf8')); } catch { continue; }
    for (const deps of [pkg.dependencies, pkg.devDependencies, pkg.optionalDependencies]) {
      for (const v of Object.values(deps ?? {})) {
        if (typeof v !== 'string' || !v.startsWith('link:')) continue;
        const spec = v.slice(5);
        if (relative(root, resolve(root, d, spec)).startsWith('..')) out.push({ dir: d, spec });
      }
    }
  }
  return out;
}

const isLink = (p: string) => { try { return lstatSync(p).isSymbolicLink(); } catch { return false; } };

/** in the worktree `wt`, each outside link resolves where it does from the main checkout `root`; returns links made */
export function linkOutside(root: string, wt: string): string[] {
  const made: string[] = [];
  for (const { dir, spec } of outsideLinks(root)) {
    const target = resolve(root, dir, spec);
    const at = resolve(wt, dir, spec);
    if (at === target || !existsSync(target)) continue;
    if (existsSync(at) || isLink(at)) {
      if (isLink(at) && resolve(dirname(at), readlinkSync(at)) !== target) throw new Error(`${at} links elsewhere than ${target}`);
      continue;
    }
    mkdirSync(dirname(at), { recursive: true });
    symlinkSync(target, at);
    made.push(at);
  }
  return made;
}
