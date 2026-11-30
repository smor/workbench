import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import type { TestRun } from '../src/gate.ts';
import { landOnce } from '../src/land.ts';
import { repo as base } from './helpers.ts';

const PASS = (): TestRun => ({ ok: true, summary: '1 test file(s) vs main abc1234' });
const TESTED = 'Tested-Affected: pass, 1 test file(s) vs main abc1234';

function repo(raw: object = {}) {
  const r = base(raw);
  /** a lane branch with one job commit; `trailer`: its Tested-Affected line; `tree`: a Tested-Tree naming the tree */
  const lane = (name: string, id: string, trailer?: string, tree = false, jobTrailer = 'Workbench-Job') => {
    r.git('checkout', '-q', '-b', name, 'main');
    r.put(`src/${id}.ts`, `export default ${id};\n`);
    r.git('add', '-A');
    const t = tree ? `\nTested-Tree: ${r.git('write-tree')}` : '';
    r.git('commit', '-q', '-m', `${id} M\n\n${jobTrailer}: ${id}${trailer ? `\n${trailer}` : ''}${t}`);
    r.git('checkout', '-q', 'main');
  };
  return { ...r, lane };
}

describe('land: the test gate', () => {
  it('lands a branch whose job commit passed its gates; leaves an untested one on its branch', () => {
    const { git, lane, cfg } = repo();
    lane('lane-1', '24', TESTED);
    lane('lane-2', '138');
    const log: string[] = [];
    const r = landOnce(cfg(), { log: (s) => log.push(s), retest: PASS });
    assert.deepEqual(r.landed.map((x) => x.branch), ['lane-1']);
    assert.match(r.untested[0]!, /^[0-9a-f]{7} on lane-2$/);
    assert.ok(log.some((l) => /UNTESTED [0-9a-f]{7} on lane-2: no Tested-Affected trailer/.test(l)));
    assert.equal(git('log', '--format=%s', 'main'), '24 M\nbase');
  });
  it("507's older job trailer (Speedrun-Model) is a job commit too", () => {
    const { git, lane, cfg } = repo();
    lane('lane-1', '24', TESTED, true, 'Speedrun-Model');
    assert.deepEqual(landOnce(cfg(), { log: () => {}, retest: PASS }).landed.map((x) => x.branch), ['lane-1']);
    assert.equal(git('log', '-1', '--format=%s', 'main'), '24 M');
  });
  it('a failed or skipped run is not a pass; --untested lands it anyway', () => {
    const { git, lane, cfg } = repo();
    lane('lane-3', '40', 'Tested-Affected: skipped');
    assert.deepEqual(landOnce(cfg(), { log: () => {}, retest: PASS }).landed, []);
    assert.deepEqual(landOnce(cfg(), { log: () => {}, untested: true }).landed.map((x) => x.branch), ['lane-3']);
    assert.equal(git('log', '-1', '--format=%s', 'main'), '40 M');
  });
});

describe('land: what lands is what was tested', () => {
  it('the tree tested is the tree that lands: no new run', () => {
    const { git, lane, cfg } = repo();
    lane('lane-1', '24', TESTED, true);
    let runs = 0;
    const r = landOnce(cfg(), { log: () => {}, retest: () => { runs++; return PASS(); } });
    assert.deepEqual(r.landed.map((x) => x.branch), ['lane-1']);
    assert.equal(r.landed[0]!.retested, undefined);
    assert.equal(runs, 0);
    assert.equal(git('worktree', 'list').split('\n').length, 1);
  });
  it('main moved since the tests: the combined tree is tested first; red leaves main where it was', () => {
    const { git, lane, put, cfg } = repo();
    lane('lane-1', '24', TESTED, true);
    put('docs/b.md', 'landed meanwhile\n');
    git('add', '-A'); git('commit', '-q', '-m', 'meanwhile');
    const before = git('rev-parse', 'main');
    const seen: string[] = [];
    const red = landOnce(cfg(), { log: () => {}, retest: (dir) => { seen.push(spawnSync('git', ['log', '--format=%s', '-2'], { cwd: dir, encoding: 'utf8' }).stdout.trim()); return { ok: false, summary: '1 test file(s) vs main', output: 'FAIL x' }; } });
    assert.deepEqual(seen, ['24 M\nmeanwhile']);
    assert.deepEqual(red.landed, []);
    assert.match(red.failed[0]!, / on lane-1$/);
    assert.equal(git('rev-parse', 'main'), before);
    const green = landOnce(cfg(), { log: () => {}, retest: PASS });
    assert.deepEqual(green.landed.map((x) => x.retested), ['1 test file(s) vs main abc1234']);
    assert.equal(git('log', '--format=%s', '-2', 'main'), '24 M\nmeanwhile');
  });
  it('the default retest runs the repo\'s gate command in the scratch worktree, which sits in the checkout and resolves outside links', () => {
    const name = `ext-${process.pid}-${Date.now()}`;
    // the gate: the combined tree, and the linked package beside the worktree, as from the main checkout
    const { root, git, lane, put, cfg } = repo({ gate: { affected: `test -f src/24.ts && test -f docs/b.md && test -f ../${name}/package.json && echo "wb-summary: combined ok"` } });
    const ext = join(dirname(root), name);
    mkdirSync(ext); writeFileSync(join(ext, 'package.json'), '{"name":"ext"}');
    put('packages/m/package.json', JSON.stringify({ name: 'm', dependencies: { ext: `link:../../../${ext.split('/').at(-1)}` } }));
    git('add', '-A'); git('commit', '-q', '-m', 'linked');
    lane('lane-1', '24', TESTED, true);
    put('docs/b.md', 'landed meanwhile\n');
    git('add', '-A'); git('commit', '-q', '-m', 'meanwhile');
    const r = landOnce(cfg(), { log: () => {} });
    assert.deepEqual(r.waiting, []);
    assert.match(r.landed[0]!.retested!, /^combined ok vs [0-9a-f]+ [0-9a-f]{7}$/);
    assert.equal(git('worktree', 'list').split('\n').length, 1);
    assert.match(readFileSync(join(root, '.git/info/exclude'), 'utf8'), /^\/\.claude\/land\/$/m);
  });
});

describe('land: why a branch waits', () => {
  it('says each reason: skipped, untested, nothing to land, main dirty', () => {
    const { git, lane, put, cfg } = repo();
    lane('lane-1', '24', TESTED, true);
    lane('lane-2', '138');
    lane('lane-3', '5', TESTED, true);
    const r = landOnce(cfg(), { log: () => {}, skip: ['lane-3'], retest: PASS });
    assert.deepEqual(r.landed.map((x) => x.branch), ['lane-1']);
    assert.equal(r.waiting.length, 2);
    assert.match(r.waiting[0]!.why, /^UNTESTED [0-9a-f]{7}: no Tested-Affected trailer$/);
    assert.match(r.waiting[1]!.why, /^skipped/);
    const log: string[] = [];
    assert.deepEqual(landOnce(cfg(), { pattern: 'lane-1', log: (s) => log.push(s), retest: PASS }).waiting, [{ branch: 'lane-1', why: 'nothing on it that main lacks (git cherry): nothing to land' }]);
    assert.deepEqual(log, []);
    put('docs/a.md', 'edited in main\n');
    assert.deepEqual(landOnce(cfg(), { pattern: 'lane-3', log: () => {}, retest: PASS }).waiting, [{ branch: 'lane-3', why: 'main has local changes (docs/a.md); waiting' }]);
    git('checkout', '-q', '--', 'docs/a.md');
  });
  it('an untracked file in main the landing would overwrite: main does not move, and the reason says why', () => {
    const { git, lane, put, cfg } = repo();
    lane('lane-1', '24', TESTED, true);
    put('src/24.ts', 'an untracked copy in main\n');
    const before = git('rev-parse', 'main');
    const r = landOnce(cfg(), { log: () => {}, retest: PASS });
    assert.deepEqual(r.landed, []);
    assert.match(r.waiting[0]!.why, /^main could not fast-forward to the tested tree \(.*src\/24\.ts.*\); waiting$/);
    assert.equal(git('rev-parse', 'main'), before);
  });
});
