import assert from 'node:assert/strict';
import { existsSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { clean } from '../src/clean.ts';
import type { CleanRule } from '../src/config.ts';
import { tmp } from './helpers.ts';

describe('clean', () => {
  it("507's sweep as rules: old Chrome profiles and snapshots go; recent ones, and folders without a profile, stay", () => {
    const base = tmp('wb-clean-'), t = join(base, 'tmp'), root = join(base, 'repo');
    mkdirSync(root, { recursive: true });
    const old = (p: string, hours: number) => { const s = (Date.now() - hours * 3600_000) / 1000; utimesSync(p, s, s); };
    const dir = (p: string, hours: number, file?: string) => { mkdirSync(p, { recursive: true }); if (file) writeFileSync(join(p, file), 'x'); old(p, hours); return p; };
    const leaked = dir(join(t, '507-chrome-123'), 2);
    const running = dir(join(t, '507-chrome-456'), 0);
    const e2e = dir(join(t, 'hand-abc'), 2, 'Local State');
    const notChrome = dir(join(t, 'hand-notes'), 2);
    mkdirSync(join(t, '507-snapshots'));
    const oldPng = join(t, '507-snapshots', 'old.png'), newPng = join(t, '507-snapshots', 'new.png');
    writeFileSync(oldPng, 'x'); old(oldPng, 48);
    writeFileSync(newPng, 'x');
    const rules: CleanRule[] = [
      { glob: `${t}/507-chrome-*`, why: 'Chrome profile (snapshot)' },
      { glob: `${t}/hand-*`, holding: 'Local State', why: 'Chrome profile (viewer e2e)' },
      { glob: `${t}/507-snapshots/*`, olderThan: '1d', why: 'old snapshot' },
      { glob: `${t}/507-chrome-*` }, // a second rule on the same paths lists them once
    ];
    const dry = clean({ root, rules, dry: true });
    assert.deepEqual(dry.map((s) => s.path).sort(), [leaked, e2e, oldPng].sort());
    assert.equal(dry.find((s) => s.path === e2e)?.why, 'Chrome profile (viewer e2e)');
    assert.ok(existsSync(leaked)); // dry removes nothing
    clean({ root, rules });
    for (const p of [leaked, e2e, oldPng]) assert.equal(existsSync(p), false, p);
    for (const p of [running, notChrome, newPng]) assert.ok(existsSync(p), p);
  });
  it('a path relative to the repo, without a wildcard', () => {
    const root = tmp('wb-clean-');
    const p = join(root, '.cache/speedrun');
    mkdirSync(p, { recursive: true });
    const s = (Date.now() - 3600_000) / 1000; utimesSync(p, s, s);
    assert.deepEqual(clean({ root, rules: [{ glob: '.cache/speedrun' }, { glob: '.cache/none' }] }).map((x) => x.path), [p]);
    assert.equal(existsSync(p), false);
  });
});
