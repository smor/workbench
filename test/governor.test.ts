import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { describe, it } from 'node:test';
import { guard, isHeavy, linuxFree } from '../src/governor.ts';
import { BIN, tmp } from './helpers.ts';

const cfg = (o: Partial<{ diskCleanGB: number; diskRefuseGB: number; memWaitPct: number; heavy: string[] }> = {}) => ({
  name: 't', root: tmp(), clean: [],
  governor: { slots: 1, dir: tmp('wb-slots-'), diskCleanGB: 15, diskRefuseGB: 8, memWaitPct: 15, heavy: [], ...o },
});

describe('the governor', () => {
  it('runs at most `slots` heavy jobs at once across processes; a holder\'s children run under its slot', async () => {
    const dir = tmp('wb-slots-');
    const env = { ...process.env, WB_SLOTS_DIR: dir, WB_SLOTS: '1', WB_DISK_REFUSE_GB: '0', WB_DISK_CLEAN_GB: '0', WB_MEM_WAIT_PCT: '0' } as NodeJS.ProcessEnv;
    delete env.WB_SLOT; delete env.SLOT_507;
    // each job: a child that sees the slot it runs under, then holds it 600 ms
    const job = (name: string) => `if (!process.env.WB_SLOT || !process.env.SLOT_507) process.exit(3); console.log(Date.now(), '${name} in'); setTimeout(() => console.log(Date.now(), '${name} out'), 600);`;
    const run = (name: string) => new Promise<string>((ok, ko) => {
      const c = spawn(process.execPath, [BIN, 'run', '--heavy', '--', process.execPath, '-e', job(name)], { env, cwd: tmp() });
      let out = '', err = '';
      c.stdout.on('data', (b) => { out += b; });
      c.stderr.on('data', (b) => { err += b; }); // the governor says it waits there
      c.on('exit', (s) => (s === 0 ? ok(out) : ko(new Error(`exit ${s}: ${out}${err}`))));
    });
    const lines = (await Promise.all([run('a'), run('b')])).join('').trim().split('\n').map((l) => l.split(' ')).sort((x, y) => Number(x[0]) - Number(y[0])).map((x) => x[2]);
    assert.deepEqual(lines, ['in', 'out', 'in', 'out']); // never both in
    assert.deepEqual(readdirSync(dir), []); // released
  });
  it('heavy commands are prefixes, word for word', () => {
    const c = cfg({ heavy: ['pnpm 507 check', 'node scripts/gate.cjs'] });
    assert.equal(isHeavy(c, ['pnpm', '507', 'check', '2', '--quick']), true);
    assert.equal(isHeavy(c, ['pnpm', '507', 'check']), true);
    assert.equal(isHeavy(c, ['pnpm', '507', 'checkout']), false);
    assert.equal(isHeavy(c, ['node', 'scripts/gate.cjs']), true);
    assert.equal(isHeavy(c, ['pnpm', '507', 'line', 'next']), false);
  });
  it('memory on Linux: MemAvailable over MemTotal', () => {
    assert.equal(linuxFree('MemTotal:       16000000 kB\nMemFree:         1000000 kB\nMemAvailable:    4000000 kB\n'), 25);
    assert.equal(linuxFree('nothing'), undefined);
  });
  it('the guards: refuse on a full disk, wait while memory is low', async () => {
    const GB = 2 ** 30;
    await assert.rejects(guard(cfg(), () => {}, { free: () => 5 * GB, mem: () => 90 }), /only 5\.0 GB free/);
    const seen: number[] = [], mem = [10, 12, 40];
    let slept = 0;
    await guard(cfg(), () => {}, { free: () => 100 * GB, mem: () => { const m = mem.shift(); seen.push(m!); return m; }, sleep: async () => { slept++; } });
    assert.deepEqual(seen, [10, 12, 40]);
    assert.equal(slept, 2);
    await guard(cfg(), () => {}, { free: () => 100 * GB, mem: () => undefined }); // unknown memory: no wait
  });
});
