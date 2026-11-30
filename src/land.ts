/**
 * `wb land [--branches 'lane-*'] [--untested]`: land jobs' commits from their branches on main.
 *
 * Agents in their lanes never write to main, so the main checkout lands their work: for each branch, the commits whose
 * change is not on main yet (`git cherry`), oldest first, up to the branch's last job commit (one carrying the job
 * trailer, `Workbench-Job` or an accepted older one: a half-done job stays behind), are applied on main. Nothing is
 * forced and main is never rewritten; a commit that does not apply is left on its branch, and so are the ones after it.
 *
 * The test gate: the branch's last job commit must carry `Tested-Affected: pass …` (written by `wb commit` once the
 * gates are green on exactly the tree committed). Without it nothing of the branch lands; `--untested` lands it anyway
 * (the owner's call).
 *
 * What lands is what was tested: the commits are cherry-picked in a scratch worktree at main first (`land.scratch`,
 * kept out of git). When the tree they make there is the commit's `Tested-Tree` (main has not moved since), main
 * fast-forwards to it. Otherwise the gates run again there, on the combined tree (after `lanes.setup`, with the
 * packages linked outside the repo linked beside it), and main moves only when they are green.
 *
 * Ported from 507's land.ts.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { jobTrailerRe, TESTED, TESTED_TREE } from './commit.ts';
import type { Config } from './config.ts';
import { runGate, type TestRun } from './gate.ts';
import { ensureExcluded, gitIn, lines, sh } from './git.ts';
import { excluded } from './lanes.ts';
import { linkOutside } from './links.ts';

type Cfg = Pick<Config, 'root' | 'main' | 'gate' | 'commit' | 'lanes' | 'land'>;

export type Landed = { sha: string; subject: string; branch: string; retested?: string };
/** why a branch didn't land this time (`branch` empty: nothing could land, e.g. main not checked out) */
export type Waiting = { branch: string; why: string };
export type Landing = { landed: Landed[]; conflicts: string[]; untested: string[]; failed: string[]; waiting: Waiting[] };

/** the gates in a scratch worktree: set up (offline install…), then run against the main it was made from */
export function retestIn(cfg: Cfg, dir: string, onto: string): TestRun {
  if (cfg.lanes.setup) {
    const s = sh(cfg.lanes.setup, dir);
    if (s.status !== 0) return { ok: false, summary: 'setup failed', output: s.output };
  }
  return runGate(cfg, dir, onto, cfg.root);
}

export type LandOptions = {
  /** branches to look at (default: every lane branch) */
  pattern?: string;
  /** branches not to land now (the line: lanes whose job is still being built or reviewed) */
  skip?: string[];
  untested?: boolean;
  log?: (s: string) => void;
  /** the gates on the combined tree (default retestIn); injected by tests */
  retest?: (dir: string, onto: string) => TestRun;
};

export function landOnce(cfg: Cfg, o: LandOptions = {}): Landing {
  const log = o.log ?? console.log;
  const landed: Landed[] = [], waiting: Waiting[] = [], conflicts: string[] = [], untested: string[] = [], failed: string[] = [];
  const wait = (branch: string, why: string) => { waiting.push({ branch, why }); log(`land: ${branch ? `${branch}: ` : ''}${why}`); };
  const done = () => ({ landed, conflicts, untested, failed, waiting });
  const git = gitIn(cfg.root);
  const at = () => new Date().toLocaleTimeString();
  const isJob = jobTrailerRe(cfg);
  if (git('symbolic-ref', '--short', 'HEAD').stdout.trim() !== cfg.main) { wait('', `${cfg.main} is not checked out here`); return done(); }
  const pattern = o.pattern ?? cfg.lanes.branch.replace('{n}', '*');
  for (const branch of lines(git('for-each-ref', '--format=%(refname:short)', `refs/heads/${pattern}`).stdout)) {
    if (o.skip?.includes(branch)) { wait(branch, "skipped (its job isn't committed yet: still building or in review)"); continue; }
    const pending = lines(git('cherry', cfg.main, branch).stdout).filter((l) => l.startsWith('+ ')).map((l) => l.slice(2));
    const body = (c: string) => git('log', '-1', '--format=%B', c).stdout;
    let last = -1;
    pending.forEach((c, i) => { if (isJob.test(body(c))) last = i; });
    // nothing to land: said to whoever asks (line next's why), not logged (a landed lane would say it on every landing)
    if (last < 0) { waiting.push({ branch, why: pending.length ? `${pending.length} commit(s) not on ${cfg.main}, none of them a job commit (no ${cfg.commit.trailer} trailer): nothing to land` : `nothing on it that ${cfg.main} lacks (git cherry): nothing to land` }); continue; }
    const tip = pending[last]!, short = tip.slice(0, 7), msg = body(tip);
    if (!o.untested && !new RegExp(`^${TESTED}: pass\\b`, 'm').test(msg)) {
      untested.push(`${short} on ${branch}`);
      waiting.push({ branch, why: `UNTESTED ${short}: no ${TESTED} trailer` });
      log(`${at()}  UNTESTED ${short} on ${branch}: no ${TESTED} trailer, left on its branch (commit with wb commit, which runs the gates; or land --untested)`);
      continue;
    }
    const dirty = lines(git('status', '--porcelain', '--untracked-files=no').stdout);
    if (dirty.length) { wait(branch, `${cfg.main} has local changes (${dirty.slice(0, 5).map((x) => x.slice(3)).join(', ')}${dirty.length > 5 ? ', …' : ''}); waiting`); break; }
    const tested = new RegExp(`^${TESTED_TREE}: ([0-9a-f]{40})$`, 'm').exec(msg)?.[1];
    const base = git('rev-parse', 'HEAD').stdout.trim();
    // the commits, picked in a scratch worktree at main: main itself moves only to a tested tree. It sits in the
    // checkout (kept out of git), not $TMPDIR, so the packages linked outside the repo resolve beside it
    ensureExcluded(cfg.root, excluded(cfg));
    const scratch = resolve(cfg.root, cfg.land.scratch);
    mkdirSync(scratch, { recursive: true });
    const dir = mkdtempSync(resolve(scratch, 'wt-'));
    const wt = gitIn(dir);
    try {
      const add = git('worktree', 'add', '-q', '--detach', dir, base);
      if (add.status !== 0) { wait(branch, `no scratch worktree (${add.stderr.split('\n').at(-1)}); waiting`); break; }
      try { linkOutside(cfg.root, dir); } catch (e) { log(`land: ${(e as Error).message}`); }
      let picked = true;
      for (const c of pending.slice(0, last + 1)) {
        if (wt('cherry-pick', '--allow-empty', c).status === 0) continue;
        wt('cherry-pick', '--abort');
        conflicts.push(`${c.slice(0, 7)} on ${branch}`);
        waiting.push({ branch, why: `CONFLICT ${c.slice(0, 7)}: it doesn't apply on ${cfg.main} (in the lane: git rebase ${cfg.main}, resolve, then wb commit <key> --retest)` });
        log(`${at()}  CONFLICT ${c.slice(0, 7)} on ${branch}: left on its branch (in the lane: git rebase ${cfg.main}, resolve, then wb commit <key> --retest)`);
        picked = false;
        break;
      }
      if (!picked) continue;
      const tree = wt('rev-parse', 'HEAD^{tree}').stdout.trim();
      let retested: string | undefined;
      if (!o.untested && tree !== tested) {
        log(`${at()}  retesting ${branch} on ${cfg.main} ${base.slice(0, 7)} (${tested ? `${cfg.main} moved since its tests` : `no ${TESTED_TREE} trailer`})…`);
        const t = (o.retest ?? ((d, onto) => retestIn(cfg, d, onto)))(dir, base);
        if (!t.ok) {
          failed.push(`${short} on ${branch}`);
          waiting.push({ branch, why: `RETEST FAILED ${short}: its gates fail on ${cfg.main} + the branch (${t.summary}); fix it in the lane (git commit --amend), then wb commit <key> --retest` });
          log(`${at()}  RETEST FAILED ${short} on ${branch}: the gates fail on ${cfg.main} + the branch (${t.summary}); left on its branch${t.output ? `\n${t.output.trim().split('\n').slice(-15).join('\n')}` : ''}`);
          continue;
        }
        retested = t.summary;
      }
      if (git('rev-parse', 'HEAD').stdout.trim() !== base) { wait(branch, `${cfg.main} moved while it was being landed; waiting`); break; }
      const ff = git('merge', '--ff-only', '-q', wt('rev-parse', 'HEAD').stdout.trim());
      if (ff.status !== 0) { wait(branch, `${cfg.main} could not fast-forward to the tested tree (${`${ff.stderr}${ff.stdout}`.trim().replace(/\s+/g, ' ').slice(0, 300)}); waiting`); break; }
      for (const line of lines(git('log', '--reverse', '--format=%h %s', `${base}..HEAD`).stdout)) {
        landed.push({ sha: line.split(' ')[0]!, subject: line, branch, ...(retested ? { retested } : {}) });
        log(`${at()}  landed ${line}  (${branch})${retested ? ` · retested: ${retested}` : ''}`);
      }
    } finally {
      git('worktree', 'remove', '--force', dir);
      rmSync(dir, { recursive: true, force: true });
    }
  }
  return done();
}
