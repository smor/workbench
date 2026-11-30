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
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { jobTrailerRe, TESTED, TESTED_TREE } from './commit.ts';
import type { Config } from './config.ts';
import { runGate, type TestRun } from './gate.ts';
import { ensureExcluded, fill, gitIn, lines, sh } from './git.ts';
import { excluded } from './lanes.ts';
import { linkOutside } from './links.ts';
import { github, type Forge } from './forge.ts';
import { slugOf } from './status.ts';

type Cfg = Pick<Config, 'root' | 'main' | 'gate' | 'commit' | 'lanes' | 'land'>;

export type Landed = { sha: string; subject: string; branch: string; retested?: string; key?: string };
/** why a branch didn't land this time (`branch` empty: nothing could land, e.g. main not checked out) */
export type Waiting = { branch: string; why: string };
/** the landing PR open now (land.via pr) */
export type Pull = { number: number; url: string };
export type Landing = { landed: Landed[]; conflicts: string[]; untested: string[]; failed: string[]; waiting: Waiting[]; pull?: Pull };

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
  /** the code host (default GitHub through gh); injected by tests */
  forge?: Forge;
};

/**
 * One landing round. With `land.via: "main"` the main checkout moves to the tested commits (and is pushed by hand).
 * With `"pr"` main never moves here: see landViaPull.
 */
export function landOnce(cfg: Cfg, o: LandOptions = {}): Landing {
  if (cfg.land.via === 'pr') return landViaPull(cfg, o);
  if (cfg.land.via === 'review') {
    const why = 'land.via is "review": each job reaches main through its own PR, which the owner merges (wb line next proposes it)';
    (o.log ?? console.log)(`land: ${why}`);
    return { landed: [], conflicts: [], untested: [], failed: [], waiting: [{ branch: '', why }] };
  }
  return pickAll(cfg, o).landing;
}

/** the commits of every ready branch, picked (and retested when needed) onto main, or onto `onto` (a landing PR's base) */
function pickAll(cfg: Cfg, o: LandOptions, onto?: string): { landing: Landing; tip?: string } {
  const log = o.log ?? console.log;
  const landed: Landed[] = [], waiting: Waiting[] = [], conflicts: string[] = [], untested: string[] = [], failed: string[] = [];
  const wait = (branch: string, why: string) => { waiting.push({ branch, why }); log(`land: ${branch ? `${branch}: ` : ''}${why}`); };
  const done = () => ({ landing: { landed, conflicts, untested, failed, waiting }, ...(cur ? { tip: cur } : {}) });
  const git = gitIn(cfg.root);
  const at = () => new Date().toLocaleTimeString();
  const isJob = jobTrailerRe(cfg);
  let cur = onto;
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
    const dirty = onto ? [] : lines(git('status', '--porcelain', '--untracked-files=no').stdout);
    if (dirty.length) { wait(branch, `${cfg.main} has local changes (${dirty.slice(0, 5).map((x) => x.slice(3)).join(', ')}${dirty.length > 5 ? ', …' : ''}); waiting`); break; }
    const tested = new RegExp(`^${TESTED_TREE}: ([0-9a-f]{40})$`, 'm').exec(msg)?.[1];
    const base = cur ?? git('rev-parse', 'HEAD').stdout.trim();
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
      const head = wt('rev-parse', 'HEAD').stdout.trim();
      if (cur) cur = head;
      else {
        if (git('rev-parse', 'HEAD').stdout.trim() !== base) { wait(branch, `${cfg.main} moved while it was being landed; waiting`); break; }
        const ff = git('merge', '--ff-only', '-q', head);
        if (ff.status !== 0) { wait(branch, `${cfg.main} could not fast-forward to the tested tree (${`${ff.stderr}${ff.stdout}`.trim().replace(/\s+/g, ' ').slice(0, 300)}); waiting`); break; }
      }
      for (const c of lines(git('log', '--reverse', '--format=%H', `${base}..${head}`).stdout)) {
        const line = git('log', '-1', '--format=%h %s', c).stdout.trim();
        landed.push({ sha: line.split(' ')[0]!, subject: line, branch, ...(retested ? { retested } : {}), ...keyOf(cfg, git('log', '-1', '--format=%B', c).stdout) });
        log(`${at()}  ${cur ? 'to land' : 'landed'} ${line}  (${branch})${retested ? ` · retested: ${retested}` : ''}`);
      }
    } finally {
      git('worktree', 'remove', '--force', dir);
      rmSync(dir, { recursive: true, force: true });
    }
  }
  return done();
}

/** a commit's job key, from its job trailer (`Workbench-Job` or an accepted older one) */
function keyOf(cfg: Pick<Config, 'commit'>, body: string): { key?: string } {
  const key = [cfg.commit.trailer, ...cfg.commit.accept].map((t) => new RegExp(`^${t}: (\\S+)$`, 'm').exec(body)?.[1]).find(Boolean);
  return key ? { key } : {};
}

// ---- landing through a pull request (land.via "pr")

/** the landing PR in flight, kept beside the queue so the next round finds it */
export type LandingRecord = Pull & { branch: string; base: string; head: string; commits: { subject: string; branch: string; key?: string; retested?: string }[] };
export const recordPath = (cfg: Pick<Config, 'root'>) => resolve(cfg.root, '.cache/workbench/landing.json');
export const readRecord = (cfg: Pick<Config, 'root'>): LandingRecord | undefined => existsSync(recordPath(cfg)) ? JSON.parse(readFileSync(recordPath(cfg), 'utf8')) as LandingRecord : undefined;
const writeRecord = (cfg: Pick<Config, 'root'>, r: LandingRecord | undefined) => {
  if (!r) { rmSync(recordPath(cfg), { force: true }); return; }
  mkdirSync(dirname(recordPath(cfg)), { recursive: true });
  writeFileSync(recordPath(cfg), `${JSON.stringify(r, null, 2)}\n`);
};

/**
 * Landing through a pull request, for a main that takes nothing without one. Main is never pushed and the main
 * checkout never moves ahead of the remote:
 *
 * 1. A landing PR in flight (`.cache/workbench/landing.json`) is looked at first. Merged: the main checkout
 *    fast-forwards to the remote's main and its jobs are landed. Still open: merged now when the host allows (its
 *    required checks passed); if the remote's main moved under it, it is closed and the round starts over on the new
 *    main (a rebase there would make trees nobody tested). Otherwise the round waits for it: one landing PR at a time.
 * 2. A new round: every ready branch is picked onto the remote's main in one scratch worktree (retested when its
 *    tested tree isn't what it makes there), pushed to `land.branch`, and one PR is opened, merged at once when the
 *    host allows, else set to auto-merge with `land.merge`. Its jobs land when a later round sees it merged.
 */
function landViaPull(cfg: Cfg, o: LandOptions): Landing {
  const log = o.log ?? console.log;
  const empty = (): Landing => ({ landed: [], conflicts: [], untested: [], failed: [], waiting: [] });
  const wait = (why: string, extra: Partial<Landing> = {}): Landing => { log(`land: ${why}`); return { ...empty(), ...extra, waiting: [{ branch: '', why }] }; };
  const git = gitIn(cfg.root);
  const forge = o.forge ?? github();
  const { remote } = cfg.land, method = cfg.land.merge;
  if (git('symbolic-ref', '--short', 'HEAD').stdout.trim() !== cfg.main) return wait(`${cfg.main} is not checked out here`);
  const repo = slugOf(git('remote', 'get-url', remote).stdout);
  if (!repo) return wait(`no remote ${remote} to open a landing PR on`);
  const remoteMain = () => {
    const f = git('fetch', '-q', remote, cfg.main);
    return f.status === 0 ? git('rev-parse', 'FETCH_HEAD').stdout.trim() : undefined;
  };
  const dirty = () => lines(git('status', '--porcelain', '--untracked-files=no').stdout);

  // 1. the landing PR in flight
  const landed: Landed[] = [];
  let rec = readRecord(cfg);
  if (rec) {
    const p = forge.pull(repo, rec.number);
    if (!p) return wait(`landing PR #${rec.number} open; the host can't be reached to see whether it merged`, { pull: rec });
    let merged = p.merged;
    if (!merged && p.state === 'open') {
      const now = remoteMain();
      if (now && now !== rec.base) {
        forge.close(repo, rec.number, rec.branch, `${cfg.main} moved since this landing was tested; wb land makes a new one on the new ${cfg.main}.`);
        log(`land: ${cfg.main} moved under landing PR #${rec.number}: closed, landing again on the new ${cfg.main}`);
        writeRecord(cfg, rec = undefined);
      } else {
        const m = forge.merge(repo, rec.number, { method, sha: rec.head });
        if (!m.ok) return wait(`landing PR #${rec.number} open (${m.why}); it merges once its checks pass · ${rec.url}`, { pull: rec });
        merged = true;
      }
    } else if (!merged) {
      log(`land: landing PR #${rec.number} was closed without merging; landing again`);
      writeRecord(cfg, rec = undefined);
    }
    if (rec && merged) {
      if (dirty().length) return wait(`landing PR #${rec.number} merged; ${cfg.main} has local changes, so it fast-forwards on the next round`, { pull: rec });
      const tip = remoteMain();
      if (!tip) return wait(`landing PR #${rec.number} merged; ${remote}/${cfg.main} can't be fetched`, { pull: rec });
      const ff = git('merge', '--ff-only', '-q', tip);
      if (ff.status !== 0) return wait(`landing PR #${rec.number} merged, but ${cfg.main} can't fast-forward to ${remote}/${cfg.main} (${`${ff.stderr}${ff.stdout}`.trim().replace(/\s+/g, ' ').slice(0, 200)})`, { pull: rec });
      const shas = lines(git('log', '--reverse', '--format=%H', `${rec.base}..${tip}`).stdout);
      const subjectOf = (c: string) => git('log', '-1', '--format=%s', c).stdout.trim();
      for (const c of rec.commits) {
        const subject = c.subject.replace(/^\S+ /, '');
        const sha = shas.find((s) => subjectOf(s) === subject) ?? shas.at(-1) ?? tip; // squashed: the one commit
        const line = git('log', '-1', '--format=%h %s', sha).stdout.trim();
        landed.push({ sha: line.split(' ')[0]!, subject: line, branch: c.branch, ...(c.key ? { key: c.key } : {}), ...(c.retested ? { retested: c.retested } : {}) });
        log(`${new Date().toLocaleTimeString()}  landed ${line}  (${c.branch}, PR #${rec.number})`);
      }
      git('push', '-q', remote, '--delete', rec.branch); // the host may have deleted it already
      writeRecord(cfg, undefined);
    }
  }

  // 2. a new round on the remote's main
  const base = remoteMain();
  if (!base) return { ...wait(`${remote}/${cfg.main} can't be fetched`), landed };
  const local = git('rev-parse', 'HEAD').stdout.trim();
  if (local !== base) {
    if (git('merge-base', '--is-ancestor', local, base).status !== 0) return { ...wait(`${cfg.main} has commits that ${remote}/${cfg.main} lacks: they reach ${cfg.main} through a PR too (move them to a branch, then reset ${cfg.main} to ${remote}/${cfg.main})`), landed };
    if (dirty().length) return { ...wait(`${cfg.main} is behind ${remote}/${cfg.main} and has local changes; waiting`), landed };
    git('merge', '--ff-only', '-q', base);
  }
  const { landing, tip } = pickAll(cfg, o, base);
  if (!tip || tip === base || !landing.landed.length) return { ...landing, landed };
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z').replace('T', '-');
  const branch = fill(cfg.land.branch, { stamp });
  const push = git('push', '-q', remote, `${tip}:refs/heads/${branch}`);
  if (push.status !== 0) return { ...wait(`the landing branch ${branch} can't be pushed (${push.stderr.trim().split('\n').at(-1)})`), landed };
  const jobs = landing.landed;
  const keys = [...new Set(jobs.map((j) => j.key).filter(Boolean))];
  const title = jobs.length === 1 ? jobs[0]!.subject.replace(/^\S+ /, '') : `Land ${keys.length || jobs.length} job${(keys.length || jobs.length) > 1 ? 's' : ''}: ${keys.join(', ') || jobs.map((j) => j.sha).join(', ')}`;
  const body = [
    `Landing from \`wb land\`: these commits passed their gates (\`Tested-*\` trailers) on exactly the tree they make here, on \`${cfg.main}\` ${base.slice(0, 7)}.`, '',
    ...jobs.map((j) => `- ${j.subject} (${j.branch}${j.retested ? `, retested: ${j.retested}` : ''})`), '',
    `It merges with ${method} once its required checks pass. If \`${cfg.main}\` moves first, it is closed and landed again on the new \`${cfg.main}\`.`,
  ].join('\n');
  const pr = forge.openPull(repo, { head: branch, base: cfg.main, title, body });
  if ('error' in pr) { git('push', '-q', remote, '--delete', branch); return { ...landing, landed, waiting: [...landing.waiting, { branch: '', why: `the landing PR can't be opened (${pr.error})` }] }; }
  rec = { ...pr, branch, base, head: tip, commits: jobs.map((j) => ({ subject: j.subject, branch: j.branch, ...(j.key ? { key: j.key } : {}), ...(j.retested ? { retested: j.retested } : {}) })) };
  writeRecord(cfg, rec);
  log(`land: landing PR #${pr.number} opened · ${pr.url}`);
  // no required checks: the host merges it now, and the next round (or this one's caller) sees it merged
  if (forge.merge(repo, pr.number, { method, sha: tip }).ok) {
    const again = landViaPull(cfg, o);
    return { ...again, landed: [...landed, ...again.landed], conflicts: [...landing.conflicts, ...again.conflicts], untested: [...landing.untested, ...again.untested], failed: [...landing.failed, ...again.failed] };
  }
  if (!forge.autoMerge(repo, pr.number, method)) log(`land: auto-merge is off on ${repo}: landing PR #${pr.number} merges on the next round once its checks pass`);
  return { ...landing, landed, waiting: [...landing.waiting, { branch: '', why: `landing PR #${pr.number} opened; it merges once its checks pass · ${pr.url}` }], pull: pr };
}
