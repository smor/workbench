import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { describeStatus, pinOf, slugOf, status } from '../src/status.ts';
import { BIN, tmp } from './helpers.ts';

const g = (cwd: string, ...a: string[]) => { const r = spawnSync('git', a, { cwd, encoding: 'utf8' }); if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`); return r.stdout.trim(); };

/** two repos with bare origins under <base>/github.com/smor/, cloned into <base>/dev/; 507 pins the kernel */
function machine() {
  const base = tmp('wb-status-');
  const origin = (name: string) => { const o = join(base, 'github.com/smor', `${name}.git`); mkdirSync(o, { recursive: true }); g(o, 'init', '-q', '--bare', '-b', 'main'); return o; };
  const clone = (name: string) => { const d = join(base, 'dev', name); g(base, 'clone', '-q', join(base, 'github.com/smor', `${name}.git`), d); g(d, 'config', 'user.email', 't@e'); g(d, 'config', 'user.name', 't'); return d; };
  const commit = (d: string, f: string, text: string, msg: string) => { mkdirSync(join(d, f, '..'), { recursive: true }); writeFileSync(join(d, f), text); g(d, 'add', '-A'); g(d, 'commit', '-qm', msg); };
  origin('verb-nurbs-ts'); origin('507');
  const k = clone('verb-nurbs-ts');
  commit(k, 'a.txt', '1', 'kernel 1'); g(k, 'push', '-q', '-u', 'origin', 'main');
  const pin = g(k, 'rev-parse', 'HEAD');
  commit(k, 'a.txt', '2', 'kernel 2'); commit(k, 'a.txt', '3', 'kernel 3'); g(k, 'push', '-q');
  g(join(base, 'github.com/smor/verb-nurbs-ts.git'), 'symbolic-ref', 'HEAD', 'refs/heads/main');
  g(k, 'remote', 'set-head', 'origin', 'main');
  const app = clone('507');
  commit(app, 'package.json', JSON.stringify({ name: '507', dependencies: { 'verb-nurbs-ts': `github:smor/verb-nurbs-ts#${pin}`, other: 'github:someone/else#v1.0.0' } }), 'pin the kernel');
  g(app, 'push', '-q', '-u', 'origin', 'main'); g(app, 'remote', 'set-head', 'origin', 'main');
  // the remotes look like GitHub's: the slug is read from the URL
  for (const [d, n] of [[k, 'verb-nurbs-ts'], [app, '507']] as const) g(d, 'remote', 'set-url', 'origin', join(base, 'github.com/smor', `${n}.git`));
  const manifest = join(base, 'repos.json');
  writeFileSync(manifest, JSON.stringify({ repos: [{ name: '507', path: app }, { name: 'verb-nurbs-ts', path: k }, { name: 'atelier', path: join(base, 'dev/atelier') }] }));
  return { base, k, app, pin, manifest, commit };
}

describe('wb status', () => {
  it('parses pins and remote slugs', () => {
    assert.deepEqual(pinOf('github:smor/verb-nurbs-ts#abc123'), { repo: 'smor/verb-nurbs-ts', ref: 'abc123' });
    assert.deepEqual(pinOf('git+https://github.com/smor/workbench.git#v0.1.0'), { repo: 'smor/workbench', ref: 'v0.1.0' });
    assert.deepEqual(pinOf('smor/x#semver:^1.0'), { repo: 'smor/x', ref: '^1.0' });
    assert.equal(pinOf('^1.2.3'), undefined);
    assert.equal(pinOf('link:../x'), undefined);
    assert.equal(slugOf('git@github.com:smor/507.git'), 'smor/507');
    assert.equal(slugOf('https://github.com/smor/verb-nurbs-ts'), 'smor/verb-nurbs-ts');
  });
  it('clean repos: only the pin drift and the missing clone', () => {
    const m = machine();
    const [app, k, at] = status({ manifest: m.manifest, online: false });
    assert.deepEqual(app!.problems, [`pin verb-nurbs-ts#${m.pin.slice(0, 12)} is 2 commit(s) behind smor/verb-nurbs-ts's main`]);
    assert.deepEqual(app!.pins.map((p) => [p.dep, p.known, p.behind]), [['verb-nurbs-ts', true, 2], ['other', false, undefined]]);
    assert.deepEqual(k!.problems, []);
    assert.deepEqual(at!.problems, [`not cloned at ${join(m.base, 'dev/atelier')}`]);
  });
  it('the 2026-11-29 case: a landing not pushed, a dirty kernel read live', () => {
    const m = machine();
    m.commit(m.app, 'docs/x.md', 'x', 'landed on main');
    writeFileSync(join(m.app, 'package.json'), JSON.stringify({ name: '507', dependencies: { 'verb-nurbs-ts': 'link:../verb-nurbs-ts' } }));
    writeFileSync(join(m.k, 'a.txt'), 'edited');
    writeFileSync(join(m.k, 'new.txt'), 'new');
    const [app, k] = status({ manifest: m.manifest, online: false });
    assert.deepEqual(app!.problems, ['1 uncommitted change(s)', '1 commit(s) on main not pushed', 'reads ../verb-nurbs-ts live (link:), not pinned']);
    assert.deepEqual([k!.dirty, k!.untracked], [1, 1]);
    const hook = describeStatus(status({ manifest: m.manifest, online: false }), { hook: true });
    assert.match(hook, /^Repos needing attention \(wb status\)/);
    assert.match(hook, /\n507: 1 uncommitted change\(s\); 1 commit\(s\) on main not pushed; reads \.\.\/verb-nurbs-ts live/);
    assert.match(hook, /\nverb-nurbs-ts: 1 uncommitted change\(s\)/);
  });
  it('through the CLI: --strict fails on a problem; --hook says nothing when all is well', () => {
    const m = machine();
    const wb = (...a: string[]) => spawnSync(process.execPath, [BIN, 'status', '--offline', ...a], { cwd: m.base, encoding: 'utf8', env: { ...process.env, WB_MANIFEST: m.manifest } });
    const r = wb('--strict');
    assert.equal(r.status, 1);
    assert.match(r.stdout, /^! 507 {14}main · clean\n {4}pin verb-nurbs-ts → smor\/verb-nurbs-ts#[0-9a-f]{12}, 2 behind its main\n {4}pin other → someone\/else#v1\.0\.0 \(no clone in the manifest\)\n✓ verb-nurbs-ts {4}main · clean\n! atelier {10}not cloned/);
    writeFileSync(m.manifest, JSON.stringify({ repos: [{ name: 'verb-nurbs-ts', path: m.k }] }));
    assert.equal(wb('--hook').stdout, '');
  });
});
