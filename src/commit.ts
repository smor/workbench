/**
 * `wb commit <key> [--title …] [--body …] [--trailer 'K: v']… [--staged] [--onto main] [--no-rebase] [--dry]`:
 * a job's commit, made only once its gates pass on exactly the tree being committed.
 * (`wb commit <key> --retest`: re-test and re-stamp that commit after a rebase, `retestJob` below.)
 *
 * 1. Stages every change in the checkout (tracked and untracked, .gitignore and `commit.exclude` respected), or with
 *    `--staged` takes the index as the caller staged it.
 * 2. The message: the subject (`commit.subject`, `{key} {title}` by default), the body, then ONE trailer paragraph:
 *    the job's trailer (`Workbench-Job: <key>`), the run's trailers (`.cache/workbench/run.json` of the main checkout:
 *    `{"trailers": ["Co-Authored-By: …", "Agent-Run: …"]}`), and every `--trailer`.
 * 3. The gates, on exactly the staged tree: everything else (unstaged edits, untracked scratch) is set aside
 *    (`git stash --keep-index --include-untracked`) while `gate.typecheck` and `gate.affected` run against `onto`,
 *    then put back. Red refuses the commit (what it staged is unstaged). Green adds `Tested-Affected: pass, <summary>`
 *    and `Tested-Tree: <tree>`, which `land` requires.
 * 4. Commits, then rebases on `onto` (the tree is clean by then); a conflict aborts the rebase and is reported, the
 *    commit stays on its old base.
 *
 * A follow-up commit (a fix after review) needs no title: when HEAD is this job's commit, its subject is reused with
 * `: follow-up`.
 *
 * Ported from 507's commit.ts. What was 507's own (the speed-run clock, which folders a model owns, the movements
 * typecheck) is either config or stays in 507.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Config } from './config.ts';
import { runGate, type RunGate, type TestRun } from './gate.ts';
import { ensureExcluded, fill, gitIn, globRe, lines, type Git } from './git.ts';
import { mainOf } from './lanes.ts';

export const TESTED = 'Tested-Affected';
export const TESTED_TREE = 'Tested-Tree';

type Cfg = Pick<Config, 'main' | 'gate' | 'commit'>;

export type CommitOptions = {
  cfg: Cfg;
  /** the checkout to commit in (a lane) */
  dir: string;
  key: string;
  title?: string;
  body?: string;
  trailers?: string[];
  /** commit the index as it is (the caller staged it) */
  staged?: boolean;
  onto?: string;
  rebase?: boolean;
  dry?: boolean;
  /** the gates (default: workbench.json's, runGate); injected by tests */
  gate?: RunGate;
};

export type CommitResult = {
  ok: boolean;
  error?: string;
  sha?: string;
  message?: string;
  messageFile?: string;
  staged: string[];
  left: string[];
  /** 'rebased' | 'up to date' | the conflict */
  rebase?: string;
};

/** the trailer values of a commit message, by key */
export const trailerOf = (msg: string, key: string) => new RegExp(`^${key}: (.+)$`, 'm').exec(msg)?.[1]?.trim();

/** the job a commit belongs to: its job trailer, or an accepted older one */
export const jobOf = (cfg: Pick<Config, 'commit'>, msg: string) => [cfg.commit.trailer, ...cfg.commit.accept].map((k) => trailerOf(msg, k)).find(Boolean);

/** the regexp a landing uses to find job commits */
export const jobTrailerRe = (cfg: Pick<Config, 'commit'>) => new RegExp(`^(${[cfg.commit.trailer, ...cfg.commit.accept].map((k) => k.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&')).join('|')}):`, 'm');

/** the run's trailers, from the main checkout's .cache/workbench/run.json */
export function runTrailers(dir: string): string[] {
  try { return (JSON.parse(readFileSync(join(mainOf(dir), '.cache/workbench/run.json'), 'utf8')) as { trailers?: string[] }).trailers ?? []; } catch { return []; }
}

/**
 * Set aside everything not staged (tracked changes and untracked files; ignored ones stay), so the working tree is the
 * staged tree. Returns the function that puts it back (undefined when all went well, else what went wrong), or why it
 * couldn't be set aside.
 */
export function setAside(git: Git): (() => string | undefined) | string {
  const extra = lines(git('status', '--porcelain', '--untracked-files=all').stdout).filter((l) => !/^[MADRC] /.test(l));
  if (!extra.length) return () => undefined;
  const r = git('stash', 'push', '-q', '--keep-index', '--include-untracked', '-m', 'wb commit: work set aside while the gates run');
  if (r.status !== 0) return `could not set aside the unstaged work to test the staged tree alone: ${r.stderr || r.stdout}`;
  return () => {
    const p = git('stash', 'pop', '-q');
    return p.status === 0 ? undefined : `the unstaged work set aside is in \`git stash list\` (pop failed: ${p.stderr || p.stdout}): run git stash pop`;
  };
}

/** the gates on the working tree as it is staged (the rest set aside meanwhile) */
function gated(git: Git, dir: string, onto: string, gate: RunGate): { tests?: TestRun; error?: string } {
  const aside = setAside(git);
  if (typeof aside === 'string') return { error: aside };
  let error: string | undefined, tests: TestRun | undefined;
  try {
    tests = gate(dir, onto);
    if (!tests.ok) error = `gates fail (${tests.summary}):\n${(tests.output ?? '').trim().split('\n').slice(-30).join('\n')}`;
  } finally {
    const back = aside();
    if (back) error = `${error ? `${error}\n` : ''}${back}`;
  }
  return { ...(tests ? { tests } : {}), ...(error ? { error } : {}) };
}

function rebaseOn(git: Git, onto: string): { ok: boolean; rebase: string } {
  const before = git('rev-parse', 'HEAD').stdout.trim();
  if (git('rebase', onto).status === 0) return { ok: true, rebase: git('rev-parse', 'HEAD').stdout.trim() === before ? 'up to date' : 'rebased' };
  const conflicts = lines(git('diff', '--name-only', '--diff-filter=U').stdout);
  git('rebase', '--abort');
  return { ok: false, rebase: `CONFLICT with ${onto}${conflicts.length ? ` in ${conflicts.join(', ')}` : ''}: rebase aborted; the commit stays on its old base (resolve with git rebase ${onto})` };
}

export function commitJob(o: CommitOptions): CommitResult {
  const { cfg, dir, key } = o;
  const git = gitIn(dir);
  const fail = (error: string, more: Partial<CommitResult> = {}): CommitResult => ({ ok: false, error, staged: [], left: [], ...more });
  if (!/^[A-Za-z0-9._~-]+$/.test(key)) return fail(`key "${key}": letters, digits, . _ ~ - only`);
  const onto = o.onto ?? cfg.main;
  const gate = o.gate ?? ((d: string, b: string) => runGate(cfg, d, b, mainOf(d)));
  ensureExcluded(dir, ['/.cache/workbench/', '/.cache/lane.json']); // workbench's own state is never staged

  // the title: given, or a follow-up of this job's last commit
  const head = git('log', '-1', '--format=%B').stdout;
  const title = o.title ?? (jobOf(cfg, head) === key ? `${git('log', '-1', '--format=%s').stdout.trim().replace(fill(cfg.commit.subject, { key, title: '' }).trim(), '').trim()}: follow-up` : undefined);
  if (!title) return fail('no title: --title "…"');

  // what to stage
  const changed = [...new Set([...lines(git('diff', '--name-only', 'HEAD').stdout), ...lines(git('ls-files', '--others', '--exclude-standard').stdout)])].sort();
  const never = cfg.commit.exclude.map(globRe);
  let staged: string[], left: string[];
  if (o.staged) {
    staged = lines(git('diff', '--cached', '--name-only').stdout);
    left = changed.filter((f) => !staged.includes(f));
  } else {
    staged = changed.filter((f) => !never.some((re) => re.test(f)));
    left = changed.filter((f) => !staged.includes(f));
  }
  if (!staged.length) return fail(`nothing to commit for ${key}${left.length ? ` (only excluded files changed: ${left.slice(0, 5).join(', ')})` : ''}`, { left });

  // the message: subject, body, one trailer paragraph
  const trailers = [`${cfg.commit.trailer}: ${key}`, ...runTrailers(dir), ...(o.trailers ?? [])].filter((t, i, a) => a.indexOf(t) === i);
  const messageOf = (t: string[]) => [fill(cfg.commit.subject, { key, title }), ...(o.body ? [o.body.trim()] : []), t.join('\n')].join('\n\n') + '\n';
  let message = messageOf(trailers);
  const messageFile = join(dir, '.cache/workbench/commit', `${key}.txt`);
  mkdirSync(dirname(messageFile), { recursive: true });
  writeFileSync(messageFile, message);
  if (o.dry) return { ok: true, message, messageFile, staged, left };

  // stage, then test exactly what is staged
  if (!o.staged) {
    const add = git('add', '-A', '--', ...staged);
    if (add.status !== 0) return fail(`git add: ${add.stderr}`, { staged, left });
  }
  const unstage = () => { if (!o.staged) git('reset', '-q', '--', ...staged); };
  const tree = git('write-tree').stdout.trim();
  const g = gated(git, dir, onto, gate);
  if (g.error || !g.tests) { unstage(); return fail(g.error ?? 'no test run', { staged, left, message, messageFile }); }
  message = messageOf([...trailers, `${TESTED}: pass, ${g.tests.summary}`, `${TESTED_TREE}: ${tree}`]);
  writeFileSync(messageFile, message);
  if (git('write-tree').stdout.trim() !== tree) { unstage(); return fail('the staged files changed while the gates ran: commit again', { staged, left, message, messageFile }); }
  const ci = git('commit', '-q', '--no-verify', '-F', messageFile);
  if (ci.status !== 0) return fail(`git commit: ${ci.stderr || ci.stdout}`, { staged, left, message, messageFile });
  const sha = git('rev-parse', '--short', 'HEAD').stdout.trim();
  if (o.rebase === false) return { ok: true, sha, message, messageFile, staged, left };
  const rb = rebaseOn(git, onto);
  if (!rb.ok) return { ok: false, error: rb.rebase, sha, message, messageFile, staged, left, rebase: rb.rebase };
  return { ok: true, sha: git('rev-parse', '--short', 'HEAD').stdout.trim(), message, messageFile, staged, left, rebase: rb.rebase };
}

export type RetestResult = { ok: boolean; error?: string; sha?: string; message?: string; rebase?: string };

/**
 * `wb commit <key> --retest [--onto main]`: re-test and re-stamp a job's commit that `land` left on its branch (main
 * moved and the combined tree's tests failed, or it was tested before main moved). Rebased on `onto` first, then the
 * gates run on exactly HEAD's tree (untracked scratch set aside); green replaces only its `Tested-*` trailers
 * (`git commit --amend`): subject, body and every other trailer stay. Red changes nothing but the rebase.
 */
export function retestJob(o: { cfg: Cfg; dir: string; key: string; onto?: string; gate?: RunGate }): RetestResult {
  const { cfg, dir, key } = o;
  const git = gitIn(dir);
  const onto = o.onto ?? cfg.main;
  const gate = o.gate ?? ((d: string, b: string) => runGate(cfg, d, b, mainOf(d)));
  const job = jobOf(cfg, git('log', '-1', '--format=%B', 'HEAD').stdout);
  if (job !== key) return { ok: false, error: `HEAD is not ${key}'s commit (${job ? `it is ${job}'s` : `no ${cfg.commit.trailer} trailer`}): nothing to re-test` };
  if (git('status', '--porcelain', '--untracked-files=no').stdout.trim()) return { ok: false, error: 'uncommitted changes: commit them (wb commit) or set them aside before --retest' };
  const rb = rebaseOn(git, onto);
  if (!rb.ok) return { ok: false, error: `${rb.rebase.replace(/; the commit stays.*$/, '')}; resolve with git rebase ${onto}, then --retest again`, rebase: 'conflict' };
  const tree = git('rev-parse', 'HEAD^{tree}').stdout.trim();
  const g = gated(git, dir, onto, gate);
  if (g.error || !g.tests) return { ok: false, error: `${g.error ?? 'no test run'}\nthe commit is unchanged (${rb.rebase})`, rebase: rb.rebase };
  // the same message, its Tested-* trailers replaced (still the last lines of the one trailer paragraph)
  const kept = git('log', '-1', '--format=%B', 'HEAD').stdout.split('\n').filter((l) => !new RegExp(`^(${TESTED}|${TESTED_TREE}):`).test(l)).join('\n').replace(/\s+$/, '');
  const message = `${kept}\n${TESTED}: pass, ${g.tests.summary}\n${TESTED_TREE}: ${tree}\n`;
  const messageFile = join(dir, '.cache/workbench/commit', `retest-${key}.txt`);
  mkdirSync(dirname(messageFile), { recursive: true });
  writeFileSync(messageFile, message);
  const ci = git('commit', '-q', '--amend', '--no-verify', '-F', messageFile);
  if (ci.status !== 0) return { ok: false, error: `git commit --amend: ${ci.stderr || ci.stdout}`, rebase: rb.rebase };
  return { ok: true, sha: git('rev-parse', '--short', 'HEAD').stdout.trim(), message, rebase: rb.rebase };
}
