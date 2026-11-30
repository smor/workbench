/**
 * One PR per job, reviewed and merged by the owner (`land.via: "review"`).
 *
 * A job that passed its gates and its review is *proposed*: its commits are picked onto the remote's main in a
 * scratch worktree (retested when main moved since its tests), pushed to its own branch (`land.reviewBranch`,
 * `model/<key>`), and one PR is opened for it with its pictures (pushed to `land.assets`, a side branch that never
 * reaches main), its ledger lines and the review. Nothing merges it but the owner.
 *
 * Each `poll` reads every open job PR (`.cache/workbench/reviews/<key>.json`):
 * - merged: the main checkout fast-forwards to the remote's main and the job is landed;
 * - closed unmerged: the job is dropped;
 * - the owner said something since the last push (a review, a line comment, a comment): the job goes back to the line
 *   with those words as its brief, its work on `parked/<key>` so the next take starts from the PR's branch; the next
 *   proposal pushes to the same branch, and the PR says what changed;
 * - the remote's main moved past the PR's base: the PR is rebased there and retested, then pushed again (green), or
 *   sent back to the line as a fix (a conflict, a red retest);
 * - else it waits for the owner.
 *
 * Shared code (paths no job owns, by `line.private`) is guarded: a job whose PR would change a shared file that
 * another open job PR changes waits until that one is merged or closed.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { jobTrailerRe, TESTED, TESTED_TREE } from './commit.ts';
import type { Config } from './config.ts';
import { github, type Feedback, type Forge } from './forge.ts';
import type { TestRun } from './gate.ts';
import { ensureExcluded, fill, gitIn, lines } from './git.ts';
import { retestIn } from './land.ts';
import { excluded } from './lanes.ts';
import { linkOutside } from './links.ts';
import { slugOf } from './status.ts';

type Cfg = Pick<Config, 'root' | 'main' | 'gate' | 'commit' | 'lanes' | 'land' | 'line'>;

/** marks workbench's own comments and bodies: never read back as the owner's review */
export const MARK = '<!-- workbench -->';

/** an open job PR, kept beside the queue */
export type ReviewRecord = {
  key: string; number: number; url: string; branch: string;
  /** the remote main it was built on, and the commit pushed */
  base: string; head: string;
  /** when it was last pushed: what the owner says after it is new */
  pushedAt: string;
  /** shared files it changes */
  shared: string[];
  /** feedback already sent back to the line */
  seen: string[];
  /** sent back to the line: not rebased while a worker fixes it */
  fixing?: boolean;
};

export const reviewsDir = (cfg: Pick<Config, 'root'>) => resolve(cfg.root, '.cache/workbench/reviews');
const recordFile = (cfg: Pick<Config, 'root'>, key: string) => join(reviewsDir(cfg), `${key}.json`);
export function readReview(cfg: Pick<Config, 'root'>, key: string): ReviewRecord | undefined {
  const f = recordFile(cfg, key);
  return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) as ReviewRecord : undefined;
}
export function openReviews(cfg: Pick<Config, 'root'>): ReviewRecord[] {
  const d = reviewsDir(cfg);
  if (!existsSync(d)) return [];
  return readdirSync(d).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(join(d, f), 'utf8')) as ReviewRecord);
}
const writeReview = (cfg: Pick<Config, 'root'>, r: ReviewRecord) => { mkdirSync(reviewsDir(cfg), { recursive: true }); writeFileSync(recordFile(cfg, r.key), `${JSON.stringify(r, null, 2)}\n`); };
const dropReview = (cfg: Pick<Config, 'root'>, key: string) => rmSync(recordFile(cfg, key), { force: true });

const now = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

type Ctx = { cfg: Cfg; repo: string; forge: Forge; log: (s: string) => void; retest: (dir: string, onto: string) => TestRun };

function context(cfg: Cfg, o: { forge?: Forge; log?: (s: string) => void; retest?: (dir: string, onto: string) => TestRun }): Ctx | string {
  const repo = slugOf(gitIn(cfg.root)('remote', 'get-url', cfg.land.remote).stdout);
  if (!repo) return `no remote ${cfg.land.remote} to open the job's PR on`;
  return { cfg, repo, forge: o.forge ?? github(), log: o.log ?? console.log, retest: o.retest ?? ((d, onto) => retestIn(cfg, d, onto)) };
}

/** the remote's main now (fetched) */
function remoteMain(cfg: Cfg): string | undefined {
  const git = gitIn(cfg.root);
  return git('fetch', '-q', cfg.land.remote, cfg.main).status === 0 ? git('rev-parse', 'FETCH_HEAD').stdout.trim() : undefined;
}

/** paths changed between two commits that no job owns (line.private) */
export function sharedOf(cfg: Pick<Config, 'root' | 'line'>, from: string, to: string): string[] {
  const own = cfg.line.private.map((r) => new RegExp(r));
  return lines(gitIn(cfg.root)('diff', '--name-only', `${from}...${to}`).stdout).filter((f) => !f.startsWith('.cache/') && !own.some((re) => re.test(f)));
}

export type Picked = { ok: true; head: string; retested?: string } | { ok: false; why: string; conflict?: boolean };

/**
 * A job's commits from `from` (its lane branch, or its PR branch), up to its last job commit, picked onto `base` in a
 * scratch worktree; retested there when the tree they make isn't their `Tested-Tree`. Nothing else moves.
 */
export function pickOnto(c: Ctx, from: string, base: string, o: { untested?: boolean } = {}): Picked {
  const { cfg } = c, git = gitIn(cfg.root), isJob = jobTrailerRe(cfg);
  const pending = lines(git('cherry', base, from).stdout).filter((l) => l.startsWith('+ ')).map((l) => l.slice(2));
  const body = (x: string) => git('log', '-1', '--format=%B', x).stdout;
  let last = -1;
  pending.forEach((x, i) => { if (isJob.test(body(x))) last = i; });
  if (last < 0) return { ok: false, why: pending.length ? `none of its ${pending.length} commit(s) is a job commit (no ${cfg.commit.trailer} trailer)` : `nothing on ${from} that ${cfg.main} lacks` };
  const tip = pending[last]!, msg = body(tip);
  if (!o.untested && !new RegExp(`^${TESTED}: pass\\b`, 'm').test(msg)) return { ok: false, why: `UNTESTED ${tip.slice(0, 7)}: no ${TESTED} trailer` };
  const tested = new RegExp(`^${TESTED_TREE}: ([0-9a-f]{40})$`, 'm').exec(msg)?.[1];
  ensureExcluded(cfg.root, excluded(cfg));
  const scratch = resolve(cfg.root, cfg.land.scratch);
  mkdirSync(scratch, { recursive: true });
  const dir = mkdtempSync(resolve(scratch, 'wt-'));
  const wt = gitIn(dir);
  try {
    const add = git('worktree', 'add', '-q', '--detach', dir, base);
    if (add.status !== 0) return { ok: false, why: `no scratch worktree (${add.stderr.split('\n').at(-1)})` };
    try { linkOutside(cfg.root, dir); } catch (e) { c.log(`review: ${(e as Error).message}`); }
    for (const x of pending.slice(0, last + 1)) {
      if (wt('cherry-pick', '--allow-empty', x).status === 0) continue;
      const files = lines(wt('diff', '--name-only', '--diff-filter=U').stdout);
      wt('cherry-pick', '--abort');
      return { ok: false, conflict: true, why: `CONFLICT ${x.slice(0, 7)} doesn't apply on ${cfg.main} ${base.slice(0, 7)}${files.length ? ` (${files.join(', ')})` : ''}` };
    }
    let retested: string | undefined;
    if (!o.untested && wt('rev-parse', 'HEAD^{tree}').stdout.trim() !== tested) {
      c.log(`review: retesting ${from} on ${cfg.main} ${base.slice(0, 7)}…`);
      const t = c.retest(dir, base);
      if (!t.ok) return { ok: false, why: `RETEST FAILED on ${cfg.main} ${base.slice(0, 7)} (${t.summary})${t.output ? `: ${t.output.trim().split('\n').slice(-8).join(' | ').slice(0, 600)}` : ''}` };
      retested = t.summary;
    }
    return { ok: true, head: wt('rev-parse', 'HEAD').stdout.trim(), ...(retested ? { retested } : {}) };
  } finally {
    git('worktree', 'remove', '--force', dir);
    rmSync(dir, { recursive: true, force: true });
  }
}

/** pictures on the assets side branch (never main): their URLs, for the PR's body */
export function pushAssets(c: Ctx, key: string, files: string[]): string[] {
  const { cfg } = c, files_ = files.filter((f) => existsSync(f));
  if (!files_.length) return [];
  const git = gitIn(cfg.root), ref = `refs/heads/${cfg.land.assets}`;
  const tip = git('fetch', '-q', cfg.land.remote, ref).status === 0 ? git('rev-parse', 'FETCH_HEAD').stdout.trim() : undefined;
  const idx = join(reviewsDir(cfg), `assets-index-${process.pid}`);
  mkdirSync(reviewsDir(cfg), { recursive: true });
  const env = { ...process.env, GIT_INDEX_FILE: idx };
  const g = (...a: string[]) => spawnSync('git', a, { cwd: cfg.root, encoding: 'utf8', env });
  const stamp = now().replace(/[-:]/g, '');
  try {
    if (tip) g('read-tree', tip); else g('read-tree', '--empty');
    const paths = files_.map((f) => {
      const blob = git('hash-object', '-w', f).stdout.trim();
      const p = `${key}/${stamp}-${basename(f)}`;
      g('update-index', '--add', '--cacheinfo', `100644,${blob},${p}`);
      return p;
    });
    const tree = g('write-tree').stdout.trim();
    const commit = git('commit-tree', tree, ...(tip ? ['-p', tip] : []), '-m', `pictures of ${key} for its PR`).stdout.trim();
    if (git('push', '-q', cfg.land.remote, `${commit}:${ref}`).status !== 0) { c.log(`review: the pictures of ${key} could not be pushed to ${cfg.land.assets}`); return []; }
    return paths.map((p) => `https://github.com/${c.repo}/blob/${cfg.land.assets}/${p}?raw=true`);
  } finally { rmSync(idx, { force: true }); }
}

export type Proposal = { key: string; title: string; body: string; from: string; pictures?: string[]; untested?: boolean };
export type Proposed = { ok: true; pull: { number: number; url: string }; updated: boolean; retested?: string } | { ok: false; why: string; conflict?: boolean; waitsFor?: string };

/**
 * Open (or update) a job's PR: picked onto the remote's main, pushed to its own branch, its pictures beside it. When
 * its PR is already open (a fix after the owner's review), the same branch is pushed and the PR says what changed.
 */
export function propose(cfg: Cfg, p: Proposal, o: { forge?: Forge; log?: (s: string) => void; retest?: (dir: string, onto: string) => TestRun } = {}): Proposed {
  const c = context(cfg, o);
  if (typeof c === 'string') return { ok: false, why: c };
  const base = remoteMain(cfg);
  if (!base) return { ok: false, why: `${cfg.land.remote}/${cfg.main} can't be fetched` };
  const picked = pickOnto(c, p.from, base, p.untested ? { untested: true } : {});
  if (!picked.ok) return { ok: false, why: picked.why, ...(picked.conflict ? { conflict: true } : {}) };
  const shared = sharedOf(cfg, base, picked.head);
  const clash = openReviews(cfg).filter((r) => r.key !== p.key).map((r) => ({ r, files: r.shared.filter((f) => shared.includes(f)) })).find((x) => x.files.length);
  if (clash) return { ok: false, waitsFor: clash.r.key, why: `waits for ${clash.r.key}'s PR #${clash.r.number} to be merged or closed: both change ${clash.files.join(', ')}` };
  const branch = fill(cfg.land.reviewBranch, { key: p.key });
  const git = gitIn(cfg.root);
  const push = git('push', '-q', '--force', cfg.land.remote, `${picked.head}:refs/heads/${branch}`);
  if (push.status !== 0) return { ok: false, why: `${branch} can't be pushed (${push.stderr.split('\n').at(-1)})` };
  const urls = pushAssets(c, p.key, p.pictures ?? []);
  const commits = lines(git('log', '--reverse', '--format=%h %s', `${base}..${picked.head}`).stdout);
  const body = [
    MARK,
    p.body.trim(), '',
    ...urls.map((u) => `![${basename(u.split('?')[0]!)}](${u})`), ...(urls.length ? [''] : []),
    ...(shared.length ? [`**Changes shared code:** ${shared.map((f) => `\`${f}\``).join(', ')}. Another job changing these files waits until this PR is merged or closed.`, ''] : []),
    '**Commits**', '', ...commits.map((x) => `- ${x}`), '',
    `Tested on \`${cfg.main}\` ${base.slice(0, 7)}${picked.retested ? ` (retested: ${picked.retested})` : ' (the tree its gates ran on)'}. Nothing merges this but you. Review it here: what you write (a review, a line comment, a comment) goes back to the line as the next fix, pushed to this same PR. To try it on your machine, check out \`${branch}\`.`,
  ].join('\n');
  const prev = readReview(cfg, p.key);
  const open = prev ? c.forge.pull(c.repo, prev.number) : undefined;
  let pull: { number: number; url: string };
  let updated = false;
  if (prev && open && open.state === 'open') {
    c.forge.updatePull(c.repo, prev.number, { title: p.title, body });
    c.forge.comment(c.repo, prev.number, `${MARK}\nUpdated after your review: ${picked.head.slice(0, 7)} on \`${cfg.main}\` ${base.slice(0, 7)}${picked.retested ? `, retested (${picked.retested})` : ''}.\n\n${commits.map((x) => `- ${x}`).join('\n')}${urls.length ? `\n\n${urls.map((u) => `![new picture](${u})`).join('\n')}` : ''}`);
    pull = { number: prev.number, url: prev.url };
    updated = true;
  } else {
    const found = c.forge.findPull(c.repo, branch);
    const made = found ?? c.forge.openPull(c.repo, { head: branch, base: cfg.main, title: p.title, body });
    if ('error' in made) return { ok: false, why: `the PR can't be opened (${made.error})` };
    if (found) c.forge.updatePull(c.repo, found.number, { title: p.title, body });
    pull = made;
  }
  writeReview(cfg, { key: p.key, number: pull.number, url: pull.url, branch, base, head: picked.head, pushedAt: now(), shared, seen: prev?.seen ?? [] });
  c.log(`review: ${p.key} ${updated ? 'updated' : 'proposed'} · PR #${pull.number} ${pull.url}`);
  return { ok: true, pull, updated, ...(picked.retested ? { retested: picked.retested } : {}) };
}

export type PollResult =
  | { key: string; pull: number; state: 'merged'; sha: string }
  | { key: string; pull: number; state: 'closed' }
  | { key: string; pull: number; state: 'feedback'; feedback: Feedback[]; brief: string; branch: string }
  | { key: string; pull: number; state: 'rebased'; head: string; retested?: string }
  | { key: string; pull: number; state: 'broken'; why: string; branch: string }
  | { key: string; pull: number; state: 'waiting'; why: string };

/** the owner's words as a brief for the next fix */
export function briefOf(fb: Feedback[]): string {
  return fb.map((f) => {
    const where = f.kind === 'line' ? `on ${f.path}${f.line ? `:${f.line}` : ''}` : f.kind === 'review' ? `review (${(f.state ?? '').toLowerCase().replace('_', ' ')})` : 'comment';
    return `- ${where}: ${f.body.trim() || '(no text)'}`;
  }).join('\n');
}

/**
 * Every open job PR read once (see the top of this file). Results are for the caller (the line) to act on: landed,
 * dropped, back to the line with a brief, or waiting. A job sent back keeps its PR open; its record is marked
 * `fixing` until its next proposal.
 */
export function poll(cfg: Cfg, o: { forge?: Forge; log?: (s: string) => void; retest?: (dir: string, onto: string) => TestRun } = {}): PollResult[] {
  const recs = openReviews(cfg);
  if (!recs.length) return [];
  const c = context(cfg, o);
  if (typeof c === 'string') return recs.map((r) => ({ key: r.key, pull: r.number, state: 'waiting', why: c }));
  const git = gitIn(cfg.root);
  const out: PollResult[] = [];
  let main = remoteMain(cfg);
  for (const r of recs) {
    const p = c.forge.pull(c.repo, r.number);
    if (!p) { out.push({ key: r.key, pull: r.number, state: 'waiting', why: `PR #${r.number}: the host can't be reached` }); continue; }
    if (p.merged) {
      main = remoteMain(cfg) ?? main;
      const dirty = lines(git('status', '--porcelain', '--untracked-files=no').stdout);
      const onMain = git('symbolic-ref', '--short', 'HEAD').stdout.trim() === cfg.main;
      if (!main || !onMain || dirty.length || git('merge', '--ff-only', '-q', main).status !== 0) {
        out.push({ key: r.key, pull: r.number, state: 'waiting', why: `PR #${r.number} is merged; the main checkout can't fast-forward yet (${!onMain ? `${cfg.main} isn't checked out` : dirty.length ? 'local changes' : `it has commits ${cfg.land.remote}/${cfg.main} lacks`})` });
        continue;
      }
      // the job's commit on main: the last one carrying its key (a rebase or a merge keeps the trailer)
      const sha = git('log', '-1', '--format=%h', `--grep=^${cfg.commit.trailer}: ${r.key}$`, `--grep=^${cfg.commit.accept[0] ?? cfg.commit.trailer}: ${r.key}$`, main).stdout.trim() || main.slice(0, 7);
      dropReview(cfg, r.key);
      c.log(`review: ${r.key} merged (PR #${r.number}) · ${sha}`);
      out.push({ key: r.key, pull: r.number, state: 'merged', sha });
      continue;
    }
    if (p.state === 'closed') { dropReview(cfg, r.key); c.log(`review: ${r.key}'s PR #${r.number} was closed without merging`); out.push({ key: r.key, pull: r.number, state: 'closed' }); continue; }
    const owner = cfg.land.owner ?? p.author;
    const fb = c.forge.feedback(c.repo, r.number, r.pushedAt);
    if (!fb) { out.push({ key: r.key, pull: r.number, state: 'waiting', why: `PR #${r.number}: its comments can't be read` }); continue; }
    const fresh = fb.filter((f) => (!owner || f.author === owner) && !f.body.includes(MARK) && !r.seen.includes(f.id) && (f.body.trim() || f.state === 'CHANGES_REQUESTED'));
    if (fresh.length) {
      // its work for the next take: the PR's branch, as a parked job's
      git('fetch', '-q', c.cfg.land.remote, `+refs/heads/${r.branch}:refs/heads/parked/${r.key}`);
      writeReview(cfg, { ...r, seen: [...r.seen, ...fresh.map((f) => f.id)], fixing: true });
      c.log(`review: ${r.key}: ${fresh.length} new remark(s) on PR #${r.number}: back to the line`);
      out.push({ key: r.key, pull: r.number, state: 'feedback', feedback: fresh, brief: briefOf(fresh), branch: `parked/${r.key}` });
      continue;
    }
    if (!r.fixing && main && main !== r.base) {
      git('fetch', '-q', c.cfg.land.remote, `+refs/heads/${r.branch}:refs/heads/parked/${r.key}`);
      const picked = pickOnto(c, `parked/${r.key}`, main);
      if (picked.ok) {
        if (git('push', '-q', '--force', cfg.land.remote, `${picked.head}:refs/heads/${r.branch}`).status === 0) {
          c.forge.comment(c.repo, r.number, `${MARK}\nRebased on \`${cfg.main}\` ${main.slice(0, 7)}${picked.retested ? ` and retested (${picked.retested})` : ' (same tree as tested)'}.`);
          writeReview(cfg, { ...r, base: main, head: picked.head, pushedAt: now() });
          out.push({ key: r.key, pull: r.number, state: 'rebased', head: picked.head, ...(picked.retested ? { retested: picked.retested } : {}) });
          continue;
        }
      } else {
        writeReview(cfg, { ...r, fixing: true });
        c.forge.comment(c.repo, r.number, `${MARK}\n\`${cfg.main}\` moved and this no longer goes on it: ${picked.why}. Back to the line to fix.`);
        out.push({ key: r.key, pull: r.number, state: 'broken', why: picked.why, branch: `parked/${r.key}` });
        continue;
      }
    }
    out.push({ key: r.key, pull: r.number, state: 'waiting', why: r.fixing ? `PR #${r.number}: being fixed on the line` : `PR #${r.number} waits for your review · ${r.url}` });
  }
  return out;
}

/**
 * `wb review <key>`: a job's PR checked out in its own worktree (`.claude/review/<key>`, kept out of git), set up
 * (`lanes.setup`), for the owner to try it before merging. Returns its path.
 */
export function checkout(cfg: Cfg, key: string): string {
  const git = gitIn(cfg.root), branch = fill(cfg.land.reviewBranch, { key });
  if (git('fetch', '-q', cfg.land.remote, `refs/heads/${branch}`).status !== 0) throw new Error(`no ${branch} on ${cfg.land.remote}: is ${key} proposed?`);
  const head = git('rev-parse', 'FETCH_HEAD').stdout.trim();
  ensureExcluded(cfg.root, [...excluded(cfg), '/.claude/review/']);
  const dir = resolve(cfg.root, '.claude/review', key);
  if (existsSync(join(dir, '.git'))) {
    const wt = gitIn(dir);
    if (wt('status', '--porcelain', '--untracked-files=no').stdout.trim()) throw new Error(`${dir} has local changes: commit them on the job's lane, or discard them (git -C ${dir} checkout -- .)`);
    wt('checkout', '-q', '--detach', head);
  } else {
    mkdirSync(resolve(cfg.root, '.claude/review'), { recursive: true });
    const add = git('worktree', 'add', '-q', '--detach', dir, head);
    if (add.status !== 0) throw new Error(`no worktree at ${dir}: ${add.stderr}`);
    try { linkOutside(cfg.root, dir); } catch { /* nothing linked outside */ }
  }
  if (cfg.lanes.setup) {
    const r = spawnSync('sh', ['-c', cfg.lanes.setup], { cwd: dir, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`${cfg.lanes.setup} failed in ${dir}:\n${`${r.stdout}${r.stderr}`.trim().split('\n').slice(-10).join('\n')}`);
  }
  return dir;
}
