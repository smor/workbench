import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { env, expand, loadConfig, ms, problems } from '../src/config.ts';
import { tmp } from './helpers.ts';

describe('workbench.json', () => {
  it('defaults without a file: the repo root found from a subfolder, its folder name as name', () => {
    const r = tmp('wb-repo-');
    mkdirSync(join(r, '.git')); mkdirSync(join(r, 'a/b'), { recursive: true });
    const c = loadConfig(join(r, 'a/b'));
    assert.equal(c.root, r);
    assert.equal(c.file, undefined);
    assert.equal(c.main, 'main');
    assert.equal(c.governor.slots, 3);
    assert.equal(c.governor.dir, join(homedir(), '.cache/workbench/slots'));
  });
  it('the file over the defaults; the environment (WB_*, then the 507 names) over the file', () => {
    const r = tmp('wb-repo-');
    mkdirSync(join(r, '.git'));
    writeFileSync(join(r, 'workbench.json'), JSON.stringify({ name: '507', governor: { slots: 2, heavy: ['pnpm 507 check'] }, night: [{ job: 'nightly', at: '03:30' }] }));
    const saved = { ...process.env };
    try {
      delete process.env.WB_SLOTS; delete process.env.SLOTS_507;
      assert.equal(loadConfig(r).governor.slots, 2);
      process.env.SLOTS_507 = '4';
      assert.equal(loadConfig(r).governor.slots, 4);
      process.env.WB_SLOTS = '1';
      assert.equal(loadConfig(r).governor.slots, 1);
      assert.equal(env('SLOTS', 'SLOTS_507'), '1');
    } finally { process.env = saved; }
    const c = loadConfig(r);
    assert.equal(c.name, '507');
    assert.deepEqual(c.governor.heavy, ['pnpm 507 check']);
    assert.equal(c.file, join(r, 'workbench.json'));
  });
  it('a typo is an error, not a silent default', () => {
    assert.deepEqual(problems({ nmae: 'x' }), ['unknown key "nmae"']);
    assert.deepEqual(problems({ governor: { slot: 2 } }), ['governor: unknown key "slot"']);
    assert.deepEqual(problems({ governor: { heavy: 'x' }, lanes: { max: '2' } }), ['governor.heavy: a list of strings', 'lanes.max: a number']);
    assert.deepEqual(problems({ commit: { subject: '{title}' }, lanes: { branch: 'lane' } }), ['commit.subject: must hold {key}', 'lanes.branch: must hold {n}']);
    assert.deepEqual(problems({ night: [{ job: 'nightly', at: '3h30' }] }), ['night[0]: at is HH:MM (every day), *:MM (every hour) or */N (every N minutes, 1 to 59)']);
    assert.deepEqual(problems({ night: [{ job: 'tower', at: '*:00' }] }), []);
    assert.deepEqual(problems({ clean: [{ glob: '$TMPDIR/*/x' }] }), ['clean[0]: * only in the last part of the path']);
    assert.deepEqual(problems({ clean: [{ glob: '$TMPDIR/x-*', olderThan: 'a day' }] }), ['clean[0].olderThan: like 10m, 2h, 1d']);
    assert.deepEqual(problems({ name: '507', lanes: {}, gate: {}, agents: {}, sentinels: 'x', clean: [], night: [] }), []);
    const r = tmp('wb-repo-');
    mkdirSync(join(r, '.git'));
    writeFileSync(join(r, 'workbench.json'), '{"nmae": "x"}');
    assert.throws(() => loadConfig(r), /unknown key "nmae"/);
  });
  it('durations and paths', () => {
    assert.equal(ms('10m'), 600_000);
    assert.equal(ms('1d'), 86_400_000);
    assert.equal(ms('soon'), undefined);
    assert.equal(expand('$TMPDIR/507-chrome-*', '/r'), join(tmpdir(), '507-chrome-*'));
    assert.equal(expand('~/x', '/r'), join(homedir(), 'x'));
    assert.equal(expand('dist', '/r'), '/r/dist');
  });
  it('dispatch: each repo of tower.repos with its checkout and wb; unknown keys and strays refused', () => {
    const tower = { repos: ['smor/a'], project: { owner: 'smor', number: 3 }, owner: 'smor' };
    assert.deepEqual(problems({ tower, dispatch: { machine: 'le Mac', repos: { 'smor/a': { dir: '~/dev/a', wb: 'node bin/wb.ts' } } } }), []);
    assert.deepEqual(problems({ tower, dispatch: { machine: '', repos: { 'smor/b': { dir: '', wb: 'x', odd: 1 } }, extra: 1 } }), [
      'dispatch: unknown key "extra"', 'dispatch.machine: a name for this machine', 'dispatch.repos: "smor/b" is not in tower.repos',
      'dispatch.repos["smor/b"]: unknown key "odd"', 'dispatch.repos["smor/b"].dir: its checkout',
    ]);
  });
});
