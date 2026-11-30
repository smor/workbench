import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { parse } from '../src/cli.ts';
import { BIN, tmp } from './helpers.ts';

const wb = (cwd: string, ...a: string[]) => spawnSync(process.execPath, [BIN, ...a], { cwd, encoding: 'utf8', env: { ...process.env, WB_SLOTS_DIR: tmp('wb-slots-') } });

describe('wb', () => {
  it('parses flags, values and the command after --', () => {
    assert.deepEqual(parse(['--heavy', '--label', 'x', '--', 'pnpm', '--silent'], ['label']), { flags: { heavy: true, label: 'x' }, pos: [], rest: ['pnpm', '--silent'] });
    assert.deepEqual(parse(['nightly', '--at=04:00', '--print']), { flags: { at: '04:00', print: true }, pos: ['nightly'], rest: [] });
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
    assert.match(wb(r, 'schedule').stdout, /^nightly\s+03:30 {2}pnpm test/);
    assert.match(wb(r, 'schedule', 'other').stderr, /no night job "other"/);
    writeFileSync(join(r, 'workbench.json'), '{"night": [{"job": "n", "at": "25:00"}]}');
    const bad = wb(r, 'load');
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /workbench\.json:\n {2}night\[0\]: at is HH:MM/);
  });
});
