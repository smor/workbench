import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { commitJob, retestJob } from '../src/commit.ts';
import type { TestRun } from '../src/gate.ts';
import { repo as base } from './helpers.ts';

const PASS = (): TestRun => ({ ok: true, summary: '2 test file(s) vs main abc1234' });

/** a lane-like branch with a job's work in progress, and the run's trailers in .cache/workbench/run.json */
function repo(raw: object = {}, onMain?: { file: string; text: string }) {
  const r = base({ commit: { subject: '~{key} {title}', exclude: ['scripts-tmp*', '**/*.local.json'] }, ...raw });
  r.git('checkout', '-q', '-b', 'lane-1');
  if (onMain) {
    r.git('checkout', '-q', 'main');
    r.put(onMain.file, onMain.text);
    r.git('add', '-A');
    r.git('commit', '-q', '-m', 'landed meanwhile');
    r.git('checkout', '-q', 'lane-1');
  }
  r.put('src/gears.ts', 'export const a = 1;\n');
  r.put('test/gears.test.ts', '// test\n');
  r.put('scripts-tmp-24.ts', '// scratch\n');
  r.put('conf/x.local.json', '{}\n');
  r.put('.cache/workbench/run.json', JSON.stringify({ trailers: ['Co-Authored-By: Claude <noreply@anthropic.com>', 'Claude-Session: https://example.com/s'] }));
  return r;
}

describe('wb commit', () => {
  it('commits every change but the excluded scratch, with the job and run trailers in one paragraph, then the Tested-* ones', () => {
    const { root, git, cfg } = repo();
    const r = commitJob({ cfg: cfg(), dir: root, key: '24', title: 'Spur gears', body: 'The body.', gate: PASS });
    assert.equal(r.error, undefined);
    assert.deepEqual(r.staged, ['src/gears.ts', 'test/gears.test.ts']);
    assert.deepEqual(r.left, ['conf/x.local.json', 'scripts-tmp-24.ts']);
    assert.equal(git('log', '-1', '--format=%s'), '~24 Spur gears');
    assert.deepEqual(git('log', '-1', '--format=%(trailers:only,unfold)').split('\n'), [
      'Workbench-Job: 24', 'Co-Authored-By: Claude <noreply@anthropic.com>', 'Claude-Session: https://example.com/s',
      'Tested-Affected: pass, 2 test file(s) vs main abc1234', `Tested-Tree: ${git('rev-parse', 'HEAD^{tree}')}`,
    ]);
    assert.match(git('log', '-1', '--format=%B'), /^~24 Spur gears\n\nThe body\.\n\nWorkbench-Job: 24\n/);
    assert.equal(r.rebase, 'up to date');
  });
  it('the gates see exactly the staged tree: the rest is set aside while they run, then put back', () => {
    const { root, git, cfg } = repo();
    let seen: string[] = [];
    const r = commitJob({ cfg: cfg(), dir: root, key: '24', title: 'Spur gears', gate: () => { seen = git('status', '--porcelain', '--untracked-files=all').split('\n').filter(Boolean); return PASS(); } });
    assert.equal(r.ok, true);
    assert.ok(seen.length > 0 && seen.every((l) => /^A /.test(l)), seen.join('\n'));
    assert.ok(existsSync(join(root, 'scripts-tmp-24.ts')));
    assert.equal(git('stash', 'list'), '');
  });
  it('red gates: nothing committed, nothing left staged, the set-aside work back', () => {
    const { root, git, cfg } = repo();
    const head = git('rev-parse', 'HEAD');
    const r = commitJob({ cfg: cfg(), dir: root, key: '24', title: 'Spur gears', gate: () => ({ ok: false, summary: 'x', output: 'FAIL gears' }) });
    assert.equal(r.ok, false);
    assert.match(r.error!, /gates fail \(x\):\nFAIL gears/);
    assert.equal(git('rev-parse', 'HEAD'), head);
    assert.equal(git('diff', '--cached', '--name-only'), '');
    assert.ok(existsSync(join(root, 'scripts-tmp-24.ts')));
    assert.equal(git('stash', 'list'), '');
  });
  it('the default gate is workbench.json\'s: typecheck first, then the affected command with {onto}', () => {
    const { root, git, cfg } = repo({ gate: { typecheck: 'test -f src/gears.ts', affected: 'test "{onto}" = main && echo "Test Files  3 passed (3)"' } });
    const r = commitJob({ cfg: cfg(), dir: root, key: '24', title: 'Spur gears' });
    assert.equal(r.error, undefined);
    assert.match(git('log', '-1', '--format=%(trailers:key=Tested-Affected,valueonly)'), /^pass, 3 test file\(s\) vs main [0-9a-f]{7}$/);
    const { root: r2, cfg: c2 } = repo({ gate: { typecheck: 'exit 1', affected: 'true' } });
    assert.match(commitJob({ cfg: c2(), dir: r2, key: '24', title: 'x' }).error!, /typecheck failed/);
    const { root: r3, cfg: c3 } = repo();
    assert.match(commitJob({ cfg: c3(), dir: r3, key: '24', title: 'x' }).error!, /no gate\.affected/);
  });
  it('rebases on main; a conflict stops the rebase and says so, the commit stays', () => {
    const ok = repo({}, { file: 'docs/a.md', text: 'one\ntwo\n' });
    const r = commitJob({ cfg: ok.cfg(), dir: ok.root, key: '24', title: 'Spur gears', gate: PASS });
    assert.equal(r.rebase, 'rebased');
    assert.equal(ok.git('log', '--format=%s', 'main..HEAD'), '~24 Spur gears');
    const bad = repo({}, { file: 'src/gears.ts', text: 'export const a = 2;\n' });
    const c = commitJob({ cfg: bad.cfg(), dir: bad.root, key: '24', title: 'Spur gears', gate: PASS });
    assert.equal(c.ok, false);
    assert.match(c.error!, /CONFLICT with main in src\/gears\.ts/);
    assert.equal(bad.git('log', '-1', '--format=%s'), '~24 Spur gears');
  });
  it('--staged commits the index as the caller staged it; a follow-up reuses the title; --dry runs nothing', () => {
    const { root, git, put, cfg } = repo();
    git('add', 'src/gears.ts');
    const r = commitJob({ cfg: cfg(), dir: root, key: '24', title: 'Spur gears', staged: true, gate: PASS, rebase: false });
    assert.deepEqual(r.staged, ['src/gears.ts']);
    assert.ok(existsSync(join(root, 'test/gears.test.ts')));
    put('src/gears.ts', 'export const a = 3;\n');
    const f = commitJob({ cfg: cfg(), dir: root, key: '24', staged: false, gate: PASS, dry: true });
    assert.match(f.message!, /^~24 Spur gears: follow-up\n/);
    assert.equal(readFileSync(f.messageFile!, 'utf8'), f.message);
    assert.match(commitJob({ cfg: cfg(), dir: root, key: '25', gate: PASS }).error!, /no title/);
    assert.match(commitJob({ cfg: cfg(), dir: root, key: 'a b', title: 't', gate: PASS }).error!, /letters, digits/);
  });
});

describe('wb commit --retest', () => {
  function stale() {
    const r = base();
    r.git('checkout', '-q', '-b', 'lane-1');
    r.put('src/x.ts', 'x\n'); r.git('add', '-A');
    r.git('commit', '-q', '-m', `24 Spur gears\n\nThe body.\n\nSpeedrun-Model: 24\nSpeedrun-Minutes: 9.0\nTested-Affected: pass, 2 test file(s) vs main 0000000\nTested-Tree: ${'0'.repeat(40)}`);
    r.git('checkout', '-q', 'main'); r.put('docs/b.md', 'meanwhile\n'); r.git('add', '-A'); r.git('commit', '-q', '-m', 'meanwhile');
    r.git('checkout', '-q', 'lane-1');
    return r;
  }
  it('rebases on main, re-runs the gates on HEAD\'s tree, replaces only the Tested-* trailers (an older job trailer counts)', () => {
    const { root, git, cfg } = stale();
    const r = retestJob({ cfg: cfg(), dir: root, key: '24', gate: () => ({ ok: true, summary: '3 test file(s) vs main abc1234' }) });
    assert.equal(r.error, undefined);
    assert.equal(r.rebase, 'rebased');
    assert.equal(git('log', '-1', '--format=%B'), `24 Spur gears\n\nThe body.\n\nSpeedrun-Model: 24\nSpeedrun-Minutes: 9.0\nTested-Affected: pass, 3 test file(s) vs main abc1234\nTested-Tree: ${git('rev-parse', 'HEAD^{tree}')}`);
  });
  it('red gates, another job, or uncommitted changes: the commit is left as it was', () => {
    const { root, git, put, cfg } = stale();
    assert.match(retestJob({ cfg: cfg(), dir: root, key: '24', gate: () => ({ ok: false, summary: 'x', output: 'FAIL' }) }).error!, /the commit is unchanged \(rebased\)/);
    assert.match(git('log', '-1', '--format=%B'), /Tested-Affected: pass, 2 test file\(s\) vs main 0000000/);
    assert.match(retestJob({ cfg: cfg(), dir: root, key: '25', gate: PASS }).error!, /HEAD is not 25's commit \(it is 24's\)/);
    put('src/x.ts', 'edited\n');
    assert.match(retestJob({ cfg: cfg(), dir: root, key: '24', gate: PASS }).error!, /uncommitted changes/);
  });
});
