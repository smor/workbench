import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { github, type Forge } from '../src/forge.ts';
import { check, loadWaiting, markDone, report } from '../src/sentinels.ts';
import { tmp } from './helpers.ts';

/** an upstream repo (its own origin, so "behind" can be measured) with a built entry, and a requester with tasks */
function setup(tasks: object[]) {
  const base = tmp('wb-sent-');
  const g = (cwd: string, ...a: string[]) => { const r = spawnSync('git', a, { cwd, encoding: 'utf8' }); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
  const origin = join(base, 'origin'), up = join(base, 'up'), me = join(base, 'me');
  mkdirSync(origin); g(origin, 'init', '-q', '-b', 'main'); g(origin, 'config', 'user.email', 't@e'); g(origin, 'config', 'user.name', 't');
  writeFileSync(join(origin, 'a.txt'), '1'); g(origin, 'add', '-A'); g(origin, 'commit', '-qm', 'start');
  g(base, 'clone', '-q', origin, up);
  const build = (has: string) => { mkdirSync(join(up, 'dist'), { recursive: true }); writeFileSync(join(up, 'dist/index.js'), `export const has = ${JSON.stringify(has)};\n`); };
  build('old');
  mkdirSync(join(me, 'sentinels/probes'), { recursive: true });
  writeFileSync(join(me, 'sentinels/probes/sweep.mjs'), 'export default (U) => U.has === "sweep" && "Sweep2 is exported";\n');
  const file = join(me, 'sentinels/waiting.json');
  writeFileSync(file, JSON.stringify({ kernel: { path: up, repo: 'smor/k' }, tasks }));
  const upstreamCommit = (msg: string) => { writeFileSync(join(origin, 'a.txt'), msg); g(origin, 'commit', '-qam', msg); };
  const pull = () => g(up, 'pull', '-q', '--ff-only');
  return { me, up, file, build, upstreamCommit, pull };
}
const forge = (states: Record<string, 'OPEN' | 'CLOSED'>): Pick<Forge, 'issueStates'> => ({ issueStates: () => states });

describe('sentinels', () => {
  it('waiting, then heads-up on a matching commit upstream, then ready when the probe passes on the new build', () => {
    const s = setup([{ id: 'sweep', title: 'Use Sweep2', watch: [{ commits: 'sweep2' }], probe: 'sweep.mjs', prompt: 'use it' }]);
    let r = check({ root: s.me, file: s.file, forge: forge({}) });
    assert.equal(r.statuses[0]!.stage, 'waiting');
    s.upstreamCommit('Sweep2: a new node');
    r = check({ root: s.me, file: s.file, forge: forge({}) });
    assert.equal(r.statuses[0]!.stage, 'heads-up');
    assert.match(r.statuses[0]!.why[0]!, /on upstream's main, not in your build: "Sweep2: a new node"/);
    assert.match(report(r), /HEADS-UP sweep: Use Sweep2[\s\S]*upstream: your build .* is 1 commits behind/);
    s.pull(); s.build('sweep');
    r = check({ root: s.me, file: s.file, forge: forge({}) });
    assert.equal(r.statuses[0]!.stage, 'ready');
    assert.equal(r.statuses[0]!.why[0], 'probe: Sweep2 is exported');
    assert.match(report(r, { hook: true }), /READY +sweep: Use Sweep2\n {11}probe: Sweep2 is exported\n {11}landed in your build: "Sweep2: a new node"\n {11}task: use it$/);
  });
  it('an Acceptance check command instead of a probe; issues through the forge; manual and done', () => {
    const s = setup([
      { id: 'cmd', title: 'Flag', watch: [{ issue: 'smor/k#9' }], check: 'grep -q flag {upstream}/dist/index.js', prompt: 'p' },
      { id: 'closed', title: 'Closed only', watch: [{ issue: 'smor/k#10' }], prompt: 'p' },
      { id: 'hand', title: 'By hand', watch: [], manual: 'look at a print', prompt: 'p' },
    ]);
    let r = check({ root: s.me, file: s.file, forge: forge({ 'smor/k#9': 'OPEN', 'smor/k#10': 'CLOSED' }) });
    assert.deepEqual(r.statuses.map((x) => x.stage), ['waiting', 'ready', 'manual']);
    assert.deepEqual(r.statuses[1]!.why, ['#10 closed', 'your upstream build is current']);
    s.build('flag');
    // the check is cached per build: a new build is checked again
    r = check({ root: s.me, file: s.file, forge: forge({ 'smor/k#9': 'CLOSED', 'smor/k#10': 'CLOSED' }) });
    assert.equal(r.statuses[0]!.stage, 'ready');
    markDone(s.file, 'cmd', '2026-11-29');
    assert.equal(loadWaiting(s.file).tasks[0]!.done, '2026-11-29');
    assert.equal(check({ root: s.me, file: s.file, online: false }).statuses[0]!.stage, 'done');
    assert.throws(() => markDone(s.file, 'nope'), /no waiting task nope/);
    assert.match(readFileSync(s.file, 'utf8'), /"kernel"/); // the file keeps its shape
  });
  it('offline: issue states from the last check, said', () => {
    const s = setup([{ id: 'i', title: 'T', watch: [{ issue: 'smor/k#3' }], prompt: 'p' }]);
    check({ root: s.me, file: s.file, forge: forge({ 'smor/k#3': 'CLOSED' }) });
    const r = check({ root: s.me, file: s.file, online: false, forge: { issueStates: () => { throw new Error('offline: never asked'); } } });
    assert.equal(r.statuses[0]!.stage, 'ready');
    assert.match(report(r), /\(offline: issue states from the last check\)/);
  });
});

describe('the GitHub forge', () => {
  it('reads every issue\'s state through gh api (REST, paginated); undefined when gh fails', () => {
    const calls: string[][] = [];
    const f = github((args) => { calls.push(args); return { status: 0, stdout: '66 closed\n91 open\n' }; });
    assert.deepEqual(f.issueStates(['smor/verb-nurbs-ts']), { 'smor/verb-nurbs-ts#66': 'CLOSED', 'smor/verb-nurbs-ts#91': 'OPEN' });
    assert.deepEqual(calls[0]!.slice(0, 3), ['api', '--paginate', 'repos/smor/verb-nurbs-ts/issues?state=all&per_page=100']);
    assert.equal(github(() => ({ status: 1, stdout: '' })).issueStates(['a/b']), undefined);
  });
});
