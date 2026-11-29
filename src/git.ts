/** git and shell helpers shared by lanes, commit and land */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export type Out = { status: number | null; stdout: string; stderr: string };
export type Git = (...a: string[]) => Out;

/** git in `cwd`; never throws (the caller reads the status) */
export const gitIn = (cwd: string): Git => (...a) => {
  const r = spawnSync('git', a, { cwd, encoding: 'utf8', maxBuffer: 64 << 20 });
  return { status: r.status, stdout: (r.stdout ?? '').trimEnd(), stderr: (r.stderr ?? '').trim() };
};

/** git in `cwd`, its stdout; throws with git's own words on a non-zero exit */
export const gitOrThrow = (cwd: string) => (...a: string[]): string => {
  const r = gitIn(cwd)(...a);
  if (r.status !== 0) throw new Error(`git ${a.join(' ')} (in ${cwd}): ${r.stderr || r.stdout}`);
  return r.stdout.trim();
};

export const lines = (s: string) => s.split('\n').filter(Boolean);

/** `sh -c cmd` in cwd, its output kept (stdout then stderr) */
export function sh(cmd: string, cwd: string, env: NodeJS.ProcessEnv = process.env): { status: number | null; output: string } {
  const r = spawnSync('sh', ['-c', cmd], { cwd, encoding: 'utf8', env, maxBuffer: 256 << 20 });
  return { status: r.status, output: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

/** a command template with its `{name}` holes filled; an unknown hole is left as written */
export const fill = (t: string, v: Record<string, string>) => t.replace(/\{(\w+)\}/g, (m, k: string) => v[k] ?? m);

/**
 * the paths added to the repository's `info/exclude` (shared by its worktrees) when missing: lanes, scratch
 * worktrees and workbench's state are never committed by accident, whatever the repo's .gitignore says
 */
export function ensureExcluded(root: string, patterns: string[]): void {
  const common = gitIn(root)('rev-parse', '--git-common-dir');
  if (common.status !== 0) return;
  const file = join(resolve(root, common.stdout.trim()), 'info/exclude');
  const have = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const want = patterns.filter((p) => !have.split('\n').includes(p));
  if (!want.length) return;
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, `${have}${have && !have.endsWith('\n') ? '\n' : ''}# workbench\n${want.join('\n')}\n`);
}

/** a glob (`**`, `*`, `?`) as a RegExp over repo-relative paths; a pattern with no `/` matches a name at any depth */
export function globRe(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === '*' && glob[i + 1] === '*') { re += glob[i + 2] === '/' ? '(?:.*/)?' : '.*'; i += glob[i + 2] === '/' ? 2 : 1; }
    else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${glob.includes('/') ? '' : '(?:.*/)?'}${re.replace(/^\//, '')}(?:/.*)?$`);
}
