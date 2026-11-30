import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createLane, laneBranch, lanePath, mainOf, prepareLane, removeLane } from '../src/lanes.ts';
import { repo } from './helpers.ts';

describe('lanes', () => {
  it('a lane is a worktree on its branch, marked with its main checkout, set up once, kept out of git', () => {
    const { root, git, cfg } = repo({ lanes: { setup: 'echo set > .cache/setup.txt' } });
    const p = createLane(cfg(), 1, () => {});
    assert.equal(p, join(root, '.claude/lanes/1'));
    assert.equal(git('-C', p, 'branch', '--show-current'), 'lane-1');
    assert.equal(mainOf(p), root);
    assert.equal(readFileSync(join(p, '.cache/setup.txt'), 'utf8'), 'set\n');
    assert.equal(createLane(cfg(), 1, () => { throw new Error('made twice'); }), p); // idempotent
    assert.equal(git('status', '--porcelain'), ''); // the lane and its marks are excluded
    assert.match(readFileSync(join(root, '.git/info/exclude'), 'utf8'), /^\/\.claude\/lanes\/$/m);
  });
  it('sparse: the excluded paths are not checked out, and not seen as deleted', () => {
    const { root, git, put, cfg } = repo({ lanes: { sparseExclude: ['/big/*'] } });
    put('big/figure.png', 'x'); git('add', '-A'); git('commit', '-q', '-m', 'figures');
    const p = createLane(cfg(), 2, () => {});
    assert.equal(existsSync(join(p, 'big/figure.png')), false);
    assert.ok(existsSync(join(p, 'docs/a.md')));
    assert.equal(git('-C', p, 'status', '--porcelain'), '');
  });
  it('prepare: back to main, untracked sources and the last job\'s outputs gone, ignored files kept', () => {
    const { root, git, put, cfg } = repo({ lanes: { resetPaths: ['dist'], cleanPaths: ['src'] } });
    put('.gitignore', 'node_modules/\ndist/\n'); git('add', '-A'); git('commit', '-q', '-m', 'ignore');
    const p = createLane(cfg(), 1, () => {});
    writeFileSync(join(p, 'docs/a.md'), 'edited\n');
    git('-C', p, 'commit', '-qam', 'job work');
    for (const f of ['src/new.ts', 'notes.txt', 'dist/out.js', 'node_modules/x/i.js', '.cache/workbench/jobs/24/check.json']) put(join('.claude/lanes/1', f), 'x');
    prepareLane(cfg(), 1);
    assert.equal(git('-C', p, 'rev-parse', 'HEAD'), git('rev-parse', 'main'));
    assert.equal(existsSync(join(p, 'src/new.ts')), false); // untracked in cleanPaths
    assert.ok(existsSync(join(p, 'notes.txt'))); // untracked outside cleanPaths
    assert.equal(existsSync(join(p, 'dist')), false); // resetPaths, ignored or not
    assert.ok(existsSync(join(p, 'node_modules/x/i.js'))); // ignored: kept
    assert.equal(existsSync(join(p, '.cache/workbench')), false);
  });
  it('remove: the branch goes when main has all of it, stays when it carries work', () => {
    const { root, git, cfg } = repo({ lanes: { branch: 'wb/lane-{n}' } });
    createLane(cfg(), 1, () => {});
    assert.equal(laneBranch(cfg(), 1), 'wb/lane-1');
    assert.deepEqual(removeLane(cfg(), 1), { branchKept: false });
    assert.equal(existsSync(lanePath(cfg(), 1)), false);
    const p = createLane(cfg(), 2, () => {});
    writeFileSync(join(p, 'docs/a.md'), 'work\n'); git('-C', p, 'commit', '-qam', 'work');
    assert.deepEqual(removeLane(cfg(), 2), { branchKept: true });
    assert.equal(git('branch', '--list', 'wb/lane-2'), 'wb/lane-2');
    assert.ok(root);
  });
});
