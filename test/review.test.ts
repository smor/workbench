import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { Feedback, Forge, PullState } from '../src/forge.ts';
import type { TestRun } from '../src/gate.ts';
import { addJobs, applyReviews, loadLine, next, saveLine, type Line } from '../src/line.ts';
import { checkout, MARK, openReviews, poll, propose, readReview } from '../src/review.ts';
import { repo as base, tmp } from './helpers.ts';

const PASS = (): TestRun => ({ ok: true, summary: '1 test file(s) vs main abc1234' });
const TESTED = 'Tested-Affected: pass, 1 test file(s) vs main abc1234';
const run = (cwd: string) => (...a: string[]) => {
  const r = spawnSync('git', a, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

/** a repo with origin at …/smor/t.git, lanes, and a host that keeps PRs, comments and reviews */
function setup() {
  const r = base({ land: { via: 'review' }, line: { private: ['^models/'] } });
  const bare = join(tmp('wb-host-'), 'smor/t.git');
  mkdirSync(bare, { recursive: true });
  run(bare)('init', '-q', '--bare', '-b', 'main');
  r.git('remote', 'add', 'origin', bare);
  r.git('push', '-q', 'origin', 'main');
  /** a lane with one tested job commit changing `files` */
  const lane = (name: string, key: string, files: Record<string, string>) => {
    r.git('checkout', '-q', '-B', name, 'main');
    for (const [f, s] of Object.entries(files)) r.put(f, s);
    r.git('add', '-A');
    r.git('commit', '-q', '-m', `${key} M\n\nWorkbench-Job: ${key}\n${TESTED}\nTested-Tree: ${r.git('write-tree')}`);
    r.git('checkout', '-q', 'main');
  };
  const other = tmp('wb-other-');
  run(other)('clone', '-q', bare, '.');
  run(other)('config', 'user.email', 'o@example.com'); run(other)('config', 'user.name', 'O');
  const og = run(other);
  type P = { head: string; title: string; body: string; state: 'open' | 'closed'; merged: boolean; comments: string[]; feedback: Feedback[] };
  const pulls: P[] = [];
  const forge: Forge = {
    issueStates: () => ({}),
    openPull: (_r, p) => { pulls.push({ head: p.head, title: p.title, body: p.body, state: 'open', merged: false, comments: [], feedback: [] }); return { number: pulls.length, url: `https://x/pull/${pulls.length}` }; },
    pull: (_r, n): PullState => ({ state: pulls[n - 1]!.state, merged: pulls[n - 1]!.merged, head: '', url: '', behind: false, author: 'owner' }),
    merge: () => ({ ok: false, why: 'not in this test' }),
    autoMerge: () => false,
    close: () => {},
    findPull: () => undefined,
    updatePull: (_r, n, p) => { pulls[n - 1]!.body = p.body; if (p.title) pulls[n - 1]!.title = p.title; return true; },
    comment: (_r, n, body) => { pulls[n - 1]!.comments.push(body); return true; },
    feedback: (_r, n, since) => pulls[n - 1]!.feedback.filter((f) => f.at > since),
  };
  /** the owner merges PR n as a rebase does: the same change, new commits */
  const merge = (n: number) => {
    og('fetch', '-q', 'origin'); og('checkout', '-q', '-B', 'main', 'origin/main');
    og('cherry-pick', `origin/main..origin/${pulls[n - 1]!.head}`); og('push', '-q', 'origin', 'main');
    pulls[n - 1]!.state = 'closed'; pulls[n - 1]!.merged = true;
  };
  const say = (n: number, f: Partial<Feedback>) => pulls[n - 1]!.feedback.push({ id: `c${Math.random()}`, kind: 'comment', author: 'owner', at: new Date(Date.now() + 5000).toISOString(), body: '', url: '', ...f });
  const remoteMain = () => run(bare)('rev-parse', 'main');
  return { ...r, lane, og, pulls, forge, merge, say, bare, remoteMain };
}

describe('one PR per job (land.via "review")', () => {
  it('proposes the job as its own PR with its picture on the side branch; main and origin/main do not move', () => {
    const s = setup();
    s.lane('lane-1', '24', { 'models/24/index.ts': 'export default 24;\n' });
    const pic = join(s.root, 'sheet.png'); writeFileSync(pic, 'PNG');
    const before = s.git('rev-parse', 'main');
    const r = propose(s.cfg(), { key: '24', title: '24 Rack', body: 'The job.', from: 'lane-1', pictures: [pic] }, { log: () => {}, retest: PASS, forge: s.forge });
    assert.ok(r.ok);
    assert.equal(s.pulls[0]!.head, 'model/24');
    assert.match(s.pulls[0]!.body, /!\[\d{8}T\d{6}Z-sheet\.png\]\(https:\/\/github\.com\/smor\/t\/blob\/review-assets\/24\/.*sheet\.png\?raw=true\)/);
    assert.match(s.pulls[0]!.body, /Nothing merges this but you/);
    assert.equal(s.git('rev-parse', 'main'), before);
    assert.equal(s.remoteMain(), before);
    assert.equal(run(s.bare)('log', '-1', '--format=%s', 'model/24'), '24 M');
    assert.match(run(s.bare)('ls-tree', '-r', '--name-only', 'review-assets'), /^24\/.*sheet\.png$/);
    assert.equal(readReview(s.cfg(), '24')?.number, 1);
  });

  it("the owner's words go back to the line; others' and workbench's own are not read; the fix updates the same PR", () => {
    const s = setup();
    s.lane('lane-1', '24', { 'models/24/index.ts': 'export default 24;\n' });
    const o = { log: () => {}, retest: PASS, forge: s.forge };
    propose(s.cfg(), { key: '24', title: '24 Rack', body: 'b', from: 'lane-1' }, o);
    assert.deepEqual(poll(s.cfg(), o).map((x) => x.state), ['waiting']);
    s.say(1, { author: 'someone', body: 'merge me please' });
    s.say(1, { body: `${MARK}\nRebased` });
    assert.deepEqual(poll(s.cfg(), o).map((x) => x.state), ['waiting']);
    s.say(1, { kind: 'line', path: 'models/24/index.ts', line: 1, body: 'the rack teeth are too thin' });
    s.say(1, { kind: 'review', state: 'CHANGES_REQUESTED', body: '' });
    const [fb] = poll(s.cfg(), o);
    assert.equal(fb!.state, 'feedback');
    assert.ok(fb!.state === 'feedback' && /on models\/24\/index\.ts:1: the rack teeth are too thin/.test(fb!.brief) && /review \(changes requested\)/.test(fb!.brief));
    assert.equal(s.git('log', '-1', '--format=%s', 'parked/24'), '24 M', "the PR's work, for the next take");
    assert.deepEqual(poll(s.cfg(), o).map((x) => x.state), ['waiting'], 'said once');

    // the job queued again with the brief, then fixed on its lane and proposed again: the same PR
    const l: Line = { lanes: 2, paused: false, jobs: [] };
    addJobs(l, ['24']); l.jobs[0]!.stage = 'proposed';
    applyReviews(l, [fb!]);
    assert.equal(l.jobs[0]!.stage, 'queued');
    assert.match(l.jobs[0]!.note!, /The owner's review of PR #1[\s\S]*teeth are too thin/);
    s.git('checkout', '-q', 'lane-1'); s.put('models/24/index.ts', 'export default 24; // thicker\n'); s.git('add', '-A');
    s.git('commit', '-q', '-m', `24 thicker teeth\n\nWorkbench-Job: 24\n${TESTED}\nTested-Tree: ${s.git('write-tree')}`); s.git('checkout', '-q', 'main');
    const again = propose(s.cfg(), { key: '24', title: '24 Rack', body: 'b', from: 'lane-1' }, o);
    assert.ok(again.ok && again.updated && again.pull.number === 1);
    assert.equal(s.pulls.length, 1);
    assert.match(s.pulls[0]!.comments.at(-1)!, /Updated after your review[\s\S]*24 thicker teeth/);
    assert.equal(readReview(s.cfg(), '24')?.fixing, undefined);
  });

  it('merged by the owner: the job lands, main follows; closed: dropped', () => {
    const s = setup();
    s.lane('lane-1', '24', { 'models/24/index.ts': 'export default 24;\n' });
    s.lane('lane-2', '25', { 'models/25/index.ts': 'export default 25;\n' });
    const o = { log: () => {}, retest: PASS, forge: s.forge };
    propose(s.cfg(), { key: '24', title: 't', body: 'b', from: 'lane-1' }, o);
    propose(s.cfg(), { key: '25', title: 't', body: 'b', from: 'lane-2' }, o);
    s.merge(1);
    s.pulls[1]!.state = 'closed';
    const r = poll(s.cfg(), o);
    assert.deepEqual(r.map((x) => [x.key, x.state]), [['24', 'merged'], ['25', 'closed']]);
    assert.equal(s.git('rev-parse', 'main'), s.remoteMain());
    assert.equal(s.git('log', '-1', '--format=%s', 'main'), '24 M');
    assert.ok(r[0]!.state === 'merged' && r[0]!.sha === s.git('rev-parse', '--short', 'main'));
    assert.deepEqual(openReviews(s.cfg()), []);
  });

  it('main moved: an open PR is rebased and retested, or sent back when it no longer applies', () => {
    const s = setup();
    s.lane('lane-1', '24', { 'models/24/index.ts': 'export default 24;\n' });
    s.lane('lane-2', '25', { 'docs/a.md': 'twenty-five\n' });
    const o = { log: () => {}, retest: PASS, forge: s.forge };
    propose(s.cfg(), { key: '24', title: 't', body: 'b', from: 'lane-1' }, o);
    propose(s.cfg(), { key: '25', title: 't', body: 'b', from: 'lane-2' }, o);
    s.og('fetch', '-q', 'origin'); s.og('checkout', '-q', '-B', 'main', 'origin/main');
    writeFileSync(join(s.og('rev-parse', '--show-toplevel'), 'docs/a.md'), 'changed by hand\n');
    s.og('commit', '-qam', 'hand edit'); s.og('push', '-q', 'origin', 'main');
    let retests = 0;
    const r = poll(s.cfg(), { ...o, retest: () => { retests++; return PASS(); } });
    assert.deepEqual(r.map((x) => [x.key, x.state]), [['24', 'rebased'], ['25', 'broken']]);
    assert.equal(retests, 1);
    assert.equal(run(s.bare)('merge-base', 'main', 'model/24'), s.remoteMain(), 'model/24 sits on the new main');
    assert.ok(r[1]!.state === 'broken' && /CONFLICT .* \(docs\/a\.md\)/.test(r[1]!.why));
    assert.match(s.pulls[1]!.comments.at(-1)!, /no longer goes on it/);
  });

  it('two jobs changing the same shared file: the second waits for the first PR', () => {
    const s = setup();
    s.lane('lane-1', '24', { 'models/24/index.ts': '24\n', 'src/gear.ts': 'a\n' });
    s.lane('lane-2', '25', { 'models/25/index.ts': '25\n', 'src/gear.ts': 'b\n' });
    s.lane('lane-3', '26', { 'models/26/index.ts': '26\n' });
    const o = { log: () => {}, retest: PASS, forge: s.forge };
    assert.ok(propose(s.cfg(), { key: '24', title: 't', body: 'b', from: 'lane-1' }, o).ok);
    assert.match(s.pulls[0]!.body, /Changes shared code:\*\* `src\/gear\.ts`/);
    const w = propose(s.cfg(), { key: '25', title: 't', body: 'b', from: 'lane-2' }, o);
    assert.ok(!w.ok && w.waitsFor === '24' && /both change src\/gear\.ts/.test(w.why));
    assert.ok(propose(s.cfg(), { key: '26', title: 't', body: 'b', from: 'lane-3' }, o).ok, 'its own folder only: no wait');
    assert.ok(!existsSync(join(s.root, '.cache/workbench/reviews/25.json')));
  });

  it('wb line next: a committed job becomes a PR and frees its lane; once merged it is landed (onLanded runs)', async () => {
    const s = setup();
    s.lane('lane-1', '24', { 'models/24/index.ts': 'export default 24;\n' });
    const cfg = { ...s.cfg(), line: { ...s.cfg().line, onLanded: 'echo {keys} > landed.txt' } };
    const l = loadLine(cfg); addJobs(l, ['24'], { title: 'Rack' }); l.jobs[0]!.stage = 'committed'; l.jobs[0]!.lane = 1; saveLine(cfg, l);
    const o = { log: () => {}, retest: PASS, forge: s.forge, facts: () => ({ committed: true }) };
    const first = await next(cfg, o);
    assert.deepEqual(first.steps.map((x) => [x.key, x.stage, x.action]), [['24', 'proposed', 'wait']]);
    assert.match(first.steps[0]!.why, /PR #1 opened for your review/);
    assert.equal(s.pulls[0]!.title, '24 Rack');
    let j = loadLine(cfg).jobs[0]!;
    assert.equal(j.stage, 'proposed'); assert.equal(j.lane, undefined, 'the lane is free for the next job');
    s.merge(1);
    const second = await next(cfg, o);
    assert.deepEqual(second.reviews.map((x) => [x.key, x.state]), [['24', 'merged']]);
    j = loadLine(cfg).jobs[0]!;
    assert.equal(j.stage, 'landed');
    assert.equal(spawnSync('cat', ['landed.txt'], { cwd: s.root, encoding: 'utf8' }).stdout.trim(), '24');
  });

  it('wb review <key>: the PR checked out in its own worktree, refreshed on the next call', () => {
    const s = setup();
    s.lane('lane-1', '24', { 'models/24/index.ts': 'export default 24;\n' });
    const o = { log: () => {}, retest: PASS, forge: s.forge };
    propose(s.cfg(), { key: '24', title: 't', body: 'b', from: 'lane-1' }, o);
    const dir = checkout(s.cfg(), '24');
    assert.equal(dir, join(s.root, '.claude/review/24'));
    assert.equal(run(dir)('log', '-1', '--format=%s'), '24 M');
    assert.equal(s.git('status', '--porcelain'), '', 'kept out of git');
    assert.equal(checkout(s.cfg(), '24'), dir);
    assert.throws(() => checkout(s.cfg(), '99'), /no model\/99 on origin/);
  });
});
