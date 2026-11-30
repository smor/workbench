import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { Forge, PullState } from '../src/forge.ts';
import type { TestRun } from '../src/gate.ts';
import { landOnce, readRecord, recordPath } from '../src/land.ts';
import { repo as base, tmp } from './helpers.ts';

const PASS = (): TestRun => ({ ok: true, summary: '1 test file(s) vs main abc1234' });
const TESTED = 'Tested-Affected: pass, 1 test file(s) vs main abc1234';

const run = (cwd: string, env: Record<string, string> = {}) => (...a: string[]) => {
  const r = spawnSync('git', a, { cwd, encoding: 'utf8', env: { ...process.env, ...env } });
  if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

/** a repo whose origin is a bare repo at …/smor/t.git, a host that merges like GitHub's rebase, and lanes */
function setup() {
  const r = base({ land: { via: 'pr' } });
  const host = tmp('wb-host-');
  const bare = join(host, 'smor/t.git');
  mkdirSync(bare, { recursive: true });
  run(bare)('init', '-q', '--bare', '-b', 'main');
  r.git('remote', 'add', 'origin', bare);
  r.git('push', '-q', 'origin', 'main');
  const lane = (name: string, id: string) => {
    r.git('checkout', '-q', '-b', name, 'main');
    r.put(`src/${id}.ts`, `export default ${id};\n`);
    r.git('add', '-A');
    r.git('commit', '-q', '-m', `${id} M\n\nWorkbench-Job: ${id}\n${TESTED}\nTested-Tree: ${r.git('write-tree')}`);
    r.git('checkout', '-q', 'main');
  };
  /** another clone, to move the host's main as someone else would (or to merge as the host does) */
  const other = tmp('wb-other-');
  run(host)('clone', '-q', bare, other);
  const og = run(other, { GIT_COMMITTER_DATE: '2001-01-01T00:00:00Z', GIT_AUTHOR_NAME: 'O', GIT_AUTHOR_EMAIL: 'o@example.com', GIT_COMMITTER_NAME: 'O', GIT_COMMITTER_EMAIL: 'o@example.com' });
  const pulls: { head: string; base: string; title: string; body: string; state: 'open' | 'closed'; merged: boolean; comment?: string }[] = [];
  const host$ = { checks: false, autoAsked: 0 };
  const forge: Forge = {
    issueStates: () => ({}),
    openPull: (repo, p) => { assert.equal(repo, 'smor/t'); pulls.push({ ...p, state: 'open', merged: false }); return { number: pulls.length, url: `https://x/pull/${pulls.length}` }; },
    pull: (_r, n): PullState => { const p = pulls[n - 1]!; return { state: p.state, merged: p.merged, head: '', url: '', behind: false }; },
    merge: (_r, n) => {
      if (!host$.checks) return { ok: false, why: 'Required status check "trailers" is expected.' };
      const p = pulls[n - 1]!;
      // a rebase merge: the same changes, new commits
      og('fetch', '-q', 'origin'); og('checkout', '-q', 'main'); og('reset', '-q', '--hard', 'origin/main');
      og('cherry-pick', `origin/main..origin/${p.head}`); og('push', '-q', 'origin', 'main');
      p.state = 'closed'; p.merged = true;
      return { ok: true };
    },
    autoMerge: () => { host$.autoAsked++; return true; },
    findPull: () => undefined,
    updatePull: () => true,
    comment: () => true,
    feedback: () => [],
    close: (_r, n, branch, comment) => { const p = pulls[n - 1]!; p.state = 'closed'; p.comment = comment; og('push', '-q', 'origin', '--delete', branch); },
  };
  const remoteMain = () => run(bare)('rev-parse', 'main');
  return { ...r, lane, bare, og, pulls, host: host$, forge, remoteMain };
}

describe('land through a pull request (land.via "pr")', () => {
  it('opens one landing PR, never moves main; once it merges, main fast-forwards and the jobs land', () => {
    const s = setup();
    s.lane('lane-1', '24'); s.lane('lane-2', '25');
    const before = s.git('rev-parse', 'main');
    const r = landOnce(s.cfg(), { log: () => {}, retest: PASS, forge: s.forge });
    assert.deepEqual(r.landed, []);
    assert.equal(r.pull?.number, 1);
    assert.equal(s.git('rev-parse', 'main'), before, 'main does not move');
    assert.equal(s.remoteMain(), before, 'nothing pushed to main');
    assert.equal(s.pulls.length, 1);
    assert.match(s.pulls[0]!.title, /^Land 2 jobs: 24, 25$/);
    assert.match(s.pulls[0]!.head, /^land\/\d{8}-\d{6}Z$/);
    assert.equal(s.host.autoAsked, 1);
    assert.equal(readRecord(s.cfg())?.number, 1);

    // checks still pending: the next round waits on it and opens nothing new
    const w = landOnce(s.cfg(), { log: () => {}, retest: PASS, forge: s.forge });
    assert.match(w.waiting[0]!.why, /landing PR #1 open \(Required status check/);
    assert.equal(s.pulls.length, 1);

    // the checks pass: merged as a rebase (new commits), main follows, both jobs land with their keys
    s.host.checks = true;
    const m = landOnce(s.cfg(), { log: () => {}, retest: PASS, forge: s.forge });
    assert.deepEqual(m.landed.map((x) => [x.key, x.branch]), [['24', 'lane-1'], ['25', 'lane-2']]);
    assert.equal(s.git('rev-parse', 'main'), s.remoteMain());
    assert.deepEqual(m.landed.map((x) => x.sha), s.git('log', '--reverse', '--format=%h', `${before}..main`).split('\n'));
    assert.ok(!existsSync(recordPath(s.cfg())));
    assert.equal(s.pulls.length, 1, 'nothing left to land: no new PR');
  });

  it('a repo with no required checks: opened and merged in the same round', () => {
    const s = setup();
    s.host.checks = true;
    s.lane('lane-1', '24');
    const r = landOnce(s.cfg(), { log: () => {}, retest: PASS, forge: s.forge });
    assert.deepEqual(r.landed.map((x) => x.key), ['24']);
    assert.equal(s.pulls[0]!.title, '24 M', 'one job: its own subject');
    assert.equal(s.git('log', '-1', '--format=%s', 'main'), '24 M');
    assert.equal(s.host.autoAsked, 0);
  });

  it('main moved under the open PR: closed, landed again (retested) on the new main', () => {
    const s = setup();
    s.lane('lane-1', '24');
    landOnce(s.cfg(), { log: () => {}, retest: PASS, forge: s.forge });
    s.og('fetch', '-q', 'origin'); s.og('checkout', '-q', 'main'); s.og('reset', '-q', '--hard', 'origin/main');
    spawnSync('sh', ['-c', 'echo two > docs/b.md'], { cwd: s.og('rev-parse', '--show-toplevel') });
    s.og('add', '-A'); s.og('commit', '-q', '-m', 'someone else'); s.og('push', '-q', 'origin', 'main');
    let retests = 0;
    const r = landOnce(s.cfg(), { log: () => {}, retest: () => { retests++; return PASS(); }, forge: s.forge });
    assert.equal(s.pulls[0]!.state, 'closed');
    assert.match(s.pulls[0]!.comment!, /main moved/);
    assert.equal(r.pull?.number, 2);
    assert.equal(retests, 1, 'its tested tree is not what it makes on the new main');
    assert.equal(s.git('log', '-1', '--format=%s', 'main'), 'someone else', 'main followed the host, nothing more');
  });

  it('commits on main that the remote lacks wait: they reach main through a PR too', () => {
    const s = setup();
    s.lane('lane-1', '24');
    s.git('commit', '-q', '--allow-empty', '-m', 'local only');
    const r = landOnce(s.cfg(), { log: () => {}, retest: PASS, forge: s.forge });
    assert.match(r.waiting[0]!.why, /main has commits that origin\/main lacks/);
    assert.equal(s.pulls.length, 0);
  });
});
