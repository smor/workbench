import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { parse } from '../src/cli.ts';
import { BIN, tmp } from './helpers.ts';

const wb = (cwd: string, ...a: string[]) => spawnSync(process.execPath, [BIN, ...a], { cwd, encoding: 'utf8', env: { ...process.env, WB_SLOTS_DIR: tmp('wb-slots-') } });

describe('wb', () => {
  it('parses flags, values and the command after --', () => {
    assert.deepEqual(parse(['--heavy', '--label', 'x', '--', 'pnpm', '--silent'], ['label']), { flags: { heavy: true, label: 'x' }, pos: [], rest: ['pnpm', '--silent'], many: { label: ['x'] } });
    assert.deepEqual(parse(['24', '--trailer', 'A: 1', '--trailer', 'B: 2'], ['trailer']).many, { trailer: ['A: 1', 'B: 2'] });
    assert.deepEqual(parse(['nightly', '--at=04:00', '--print']), { flags: { at: '04:00', print: true }, pos: ['nightly'], rest: [], many: { at: ['04:00'] } });
  });
  it('run: the command\'s exit code is wb\'s', () => {
    const r = tmp();
    assert.equal(wb(r, 'run', '--', process.execPath, '-e', 'process.exit(7)').status, 7);
    assert.equal(wb(r, 'run', '--', 'no-such-command-here').status, 127);
  });
  it('schedule lists the jobs; a bad workbench.json is said, with the file', () => {
    const r = tmp();
    mkdirSync(join(r, '.git'));
    writeFileSync(join(r, 'workbench.json'), JSON.stringify({ name: 'x', night: [{ job: 'nightly', at: '03:30', run: 'pnpm test' }] }));
    assert.match(wb(r, 'schedule').stdout, /^nightly\s+every day at 03:30 {2}pnpm test/);
    assert.match(wb(r, 'schedule', 'other').stderr, /no night job "other"/);
    writeFileSync(join(r, 'workbench.json'), '{"night": [{"job": "n", "at": "25:00"}]}');
    const bad = wb(r, 'load');
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /workbench\.json:\n {2}night\[0\]: at is HH:MM/);
  });
});

describe('wb: one job end to end', () => {
  it('lane, commit in the lane (gates from workbench.json), land from main', async () => {
    const { repo } = await import('./helpers.ts');
    const { root, git } = repo({ gate: { affected: 'echo "wb-summary: all fine"' } });
    const lane = wb(root, 'lane', '1').stdout.trim();
    assert.equal(realpathSync(lane), realpathSync(join(root, '.claude/lanes/1'))); // macOS: /var is /private/var
    writeFileSync(join(lane, 'docs/a.md'), 'one\ntwo\n');
    const c = wb(lane, 'commit', '7', '--title', 'Second line', '--trailer', 'Task: smor/x#7', '--trailer', 'Model: opus');
    assert.equal(c.status, 0, c.stderr);
    assert.match(c.stdout, /^committed [0-9a-f]{7} · up to date/);
    const l = wb(root, 'land');
    assert.equal(l.status, 0, l.stderr);
    assert.match(l.stdout, /landed [0-9a-f]{7} 7 Second line {2}\(lane-1\)/);
    assert.equal(git('log', '-1', '--format=%(trailers:key=Task,valueonly)').trim(), 'smor/x#7');
    assert.match(git('log', '-1', '--format=%(trailers:key=Tested-Affected,valueonly)'), /^pass, all fine vs main [0-9a-f]{7}/);
  });
});
