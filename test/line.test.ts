import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { loadConfig } from '../src/config.ts';
import { addJobs, commitBody, describe as describeLine, loadLine, nextStep, saveLine, setStage, take, waitWhy, withLineLock, worktreeTree, type Job, type Line } from '../src/line.ts';
import { BIN, repo, tmp } from './helpers.ts';

const a = loadConfig(tmp()).agents;
const job = (o: Partial<Job> = {}): Job => ({ key: '92', kind: 'rework', stage: 'building', lane: 1, history: [], built: 't0', ...o });
const green = (at: string) => ({ check: { ok: true, at, current: true } });

describe('line next: each job\'s next step, from its facts', () => {
  it('no green, full, current check: the builder works', () => {
    assert.deepEqual(nextStep(job(), {}, a), { key: '92', lane: 1, stage: 'building', action: 'build', agent: { role: 'builder', model: 'opus', context: 'resume' }, why: 'no check yet' });
    assert.equal(nextStep(job(), { check: { ok: true, quick: true, at: 't1', current: true } }, a).why, 'only a quick check');
    assert.equal(nextStep(job(), { check: { ok: true, at: 't1', current: false } }, a).why, 'the sources changed since the last check');
    const cheap = loadConfig(tmp()).agents; cheap.builder.notes = 'sonnet';
    assert.equal(nextStep(job({ kind: 'notes' }), {}, cheap).agent?.model, 'sonnet');
  });
  it('green but not reported built: wait', () => {
    const unbuilt = job(); delete unbuilt.built;
    const s = nextStep(unbuilt, green('t1'), a);
    assert.equal(s.action, 'wait');
    assert.match(s.why, /wb line built 92/);
  });
  it('green: a fresh review; a pass on this check: commit (no agent)', () => {
    assert.deepEqual(nextStep(job(), green('t1'), a).agent, { role: 'reviewer', model: 'opus', context: 'fresh' });
    const passed = nextStep(job({ review: { verdict: 'pass', at: 't2' } }), green('t1'), a);
    assert.equal(passed.action, 'commit');
    assert.equal(passed.agent, undefined);
  });
  it('blocking: fix; fixed and green again: a second look only for visual findings; a pass then a change: reviewed again', () => {
    assert.equal(nextStep(job({ review: { verdict: 'blocking', at: 't2' } }), green('t1'), a).action, 'fix');
    assert.deepEqual(nextStep(job({ review: { verdict: 'blocking', at: 't2', visual: true } }), green('t3'), a).agent, { role: 'second look', model: 'sonnet', context: 'fresh' });
    assert.equal(nextStep(job({ review: { verdict: 'blocking', at: 't2' } }), green('t3'), a).action, 'commit');
    assert.equal(nextStep(job({ review: { verdict: 'pass', at: 't2' } }), green('t3'), a).action, 'review');
    assert.equal(nextStep(job({ stage: 'committed' }), green('t1'), a).action, 'land');
  });
  it('the commit body says the job, the answer and the review', () => {
    const j = job({ key: '2', kind: 'fix', note: 'thin walls:\n thicken the lips', answer: 'drop the pin', review: { verdict: 'pass', at: 't4', note: 'ok' }, history: [{ stage: 'fixing', at: 't1', note: 'review: blocking' }, { stage: 'reviewing', at: 't4', note: 'review: pass' }] });
    assert.equal(commitBody(j), "A fix job on the line (lane 1), 2. The job: thin walls: thicken the lips\n\nThe owner's answer after a park: drop the pin\n\nReviewed by a fresh agent: pass after 2 rounds. ok");
  });
  it('why a committed job waits: its lane\'s reason, or the one that held every lane', () => {
    const cfg = loadConfig(tmp());
    const w = [{ branch: 'lane-1', why: 'main has local changes (x); waiting' }, { branch: 'lane-2', why: 'UNTESTED abc1234' }];
    assert.equal(waitWhy(cfg, 2, w), 'committed, not landed: UNTESTED abc1234');
    assert.equal(waitWhy(cfg, 3, [...w, { branch: '', why: 'main is not checked out here' }]), 'committed, not landed: main is not checked out here');
  });
});

describe('the queue', () => {
  it('queues each key once, keeps order, --top first; a landed job can be queued again; reporting built is undone by new work', () => {
    const l: Line = { lanes: 2, paused: false, jobs: [] };
    addJobs(l, ['5', '187', '5']);
    assert.deepEqual(l.jobs.map((j) => j.key), ['5', '187']);
    addJobs(l, ['502'], { top: true, kind: 'fab', title: 'Plates' });
    assert.deepEqual(l.jobs.map((j) => j.key), ['502', '5', '187']);
    l.jobs[0]!.built = 'now';
    setStage(l.jobs[0]!, 'fixing');
    assert.equal(l.jobs[0]!.built, undefined);
    setStage(l.jobs[0]!, 'landed');
    assert.equal(addJobs(l, ['502']).length, 1);
    assert.throws(() => addJobs(l, ['a b']), /letters, digits/);
  });
  it('the lock serialises two processes, and is taken over when its owner is gone', async () => {
    const { root, cfg } = repo();
    const c = cfg();
    mkdirSync(join(root, '.cache/workbench'), { recursive: true });
    writeFileSync(join(root, '.cache/workbench/queue.lock'), '999999'); // a dead owner
    const code = `const L = await import(${JSON.stringify(join(import.meta.dirname, '../src/line.ts'))}); const { loadConfig } = await import(${JSON.stringify(join(import.meta.dirname, '../src/config.ts'))});
      const cfg = loadConfig(${JSON.stringify(root)});
      for (let i = 0; i < 20; i++) await L.withLineLock(cfg, () => { const l = L.loadLine(cfg); L.addJobs(l, [process.argv[1] + i]); L.saveLine(cfg, l); });`;
    const run = (p: string) => new Promise<void>((ok, ko) => { const ch = spawn(process.execPath, ['--input-type=module', '-e', code, p]); let e = ''; ch.stderr.on('data', (b) => { e += b; }); ch.on('exit', (s) => (s === 0 ? ok() : ko(new Error(e)))); });
    await Promise.all([run('a'), run('b')]);
    assert.equal(loadLine(c).jobs.length, 40);
    await withLineLock(c, () => {});
    assert.equal(existsSync(join(root, '.cache/workbench/queue.lock')), false);
  });
});

describe('lanes on the line', () => {
  it('park keeps the work; taking the lane saves it on parked/<key>; taking the job back restores it', () => {
    const { root, git, cfg } = repo({ lanes: { max: 1 } });
    const c = cfg();
    const l = loadLine(c);
    addJobs(l, ['a', 'b']);
    const a1 = take(c, l, 1, () => {})!;
    assert.equal(a1.key, 'a');
    const lane = join(root, '.claude/lanes/1');
    writeFileSync(join(lane, 'docs/a.md'), 'a\'s work\n');
    writeFileSync(join(lane, 'new.txt'), 'new\n');
    setStage(a1, 'parked', 'which pin?');
    assert.throws(() => take(c, l, 2, () => {}), /no lane 2/);
    const b1 = take(c, l, 1, () => {})!;
    assert.equal(b1.key, 'b');
    assert.equal(readFileSync(join(lane, 'docs/a.md'), 'utf8'), 'one\n'); // reset
    assert.match(git('log', '-1', '--format=%s', 'parked/a'), /^wip a:/);
    assert.match(a1.note!, /work saved on parked\/a/);
    assert.throws(() => take(c, l, 1, () => {}), /lane 1 is busy \(b, building\)/);
    setStage(b1, 'skipped');
    setStage(a1, 'queued', 'answer: the long one');
    const a2 = take(c, l, 1, () => {})!;
    assert.equal(a2.key, 'a');
    assert.equal(readFileSync(join(lane, 'docs/a.md'), 'utf8'), 'a\'s work\n');
    assert.ok(existsSync(join(lane, 'new.txt')));
    assert.equal(git('-C', lane, 'log', '-1', '--format=%s'), 'base'); // the wip commit is undone, its changes kept
    saveLine(c, l);
  });
});

describe('wb line: one job from queued to landed', () => {
  const wb = (cwd: string, ...a: string[]) => {
    const r = spawnSync(process.execPath, [BIN, ...a], { cwd, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`wb ${a.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  it('add, take, check, built, review, next commits and lands, keeping the job\'s picture', () => {
    const { root, git } = repo({
      gate: { affected: 'echo "wb-summary: ok"' },
      agents: { builder: { fix: 'sonnet' } },
      line: { keep: [{ from: '.cache/workbench/jobs/{key}/sheet.png', to: '.cache/workbench/landed/{key}.png' }], onLanded: 'echo {keys} > .cache/workbench/onlanded.txt' },
    });
    assert.equal(wb(root, 'line', 'add', '7', '--kind', 'fix', '--title', 'Two lines'), 'added 1: 7');
    const t = JSON.parse(wb(root, 'line', 'take', '1'));
    assert.deepEqual(t.builder, { model: 'sonnet', context: 'fresh' });
    const lane = t.path;
    // the builder works, the check passes and writes its verdict with the tree it checked
    writeFileSync(join(lane, 'docs/a.md'), 'one\ntwo\n');
    const verdict = (ok: boolean) => { const d = join(lane, '.cache/workbench/jobs/7'); mkdirSync(d, { recursive: true }); writeFileSync(join(d, 'check.json'), JSON.stringify({ ok, at: new Date().toISOString(), tree: worktreeTree(lane) })); writeFileSync(join(d, 'sheet.png'), 'png'); };
    verdict(true);
    assert.equal(JSON.parse(wb(root, 'line', 'next')).action, 'wait'); // not reported built
    wb(lane, 'line', 'built', '7'); // from the lane: the main checkout's queue
    assert.deepEqual(JSON.parse(wb(root, 'line', 'next')).agent, { role: 'reviewer', model: 'opus', context: 'fresh' });
    // an edit after the check: the check is stale
    writeFileSync(join(lane, 'docs/a.md'), 'one\ntwo\nthree\n');
    assert.equal(JSON.parse(wb(root, 'line', 'next')).why, 'the sources changed since the last check');
    verdict(true); wb(root, 'line', 'built', '7');
    wb(root, 'line', 'review', '7', 'pass', '--note', 'reads well');
    const s = JSON.parse(wb(root, 'line', 'next'));
    assert.equal(s.action, 'land');
    assert.match(s.why, /^landed [0-9a-f]{7}$/);
    assert.equal(git('log', '-1', '--format=%s', 'main'), '7 Two lines');
    assert.match(git('log', '-1', '--format=%b', 'main'), /^A fix job on the line \(lane 1\), 7\.\n\nReviewed by a fresh agent: pass\. reads well/);
    assert.equal(readFileSync(join(root, 'docs/a.md'), 'utf8'), 'one\ntwo\nthree\n');
    assert.equal(readFileSync(join(root, '.cache/workbench/landed/7.png'), 'utf8'), 'png');
    assert.equal(readFileSync(join(root, '.cache/workbench/onlanded.txt'), 'utf8'), '7\n');
    assert.match(wb(root, 'line'), /^line: 1 landed · 0 in lanes · 0 queued · 0 waiting for you\n {2}lane 1: free/);
  });
});

describe('wb line ls: how long a job has been at it', () => {
  // smor/nurbs-ts#557, 2026-12-17: a builder at work for 46 minutes was shown as "building (0 min)", the time measured
  // to the job's last step, which was its start
  it('counts to now while the job is in a lane, and to its last step once it has landed', () => {
    const r = repo({ lanes: { max: 1 } });
    const cfg = loadConfig(r.root);
    const at = (m: number) => new Date(Date.parse('2026-12-17T14:29:00Z') + m * 60_000).toISOString();
    const building: Job = { key: 'issue-557', kind: 'issue', stage: 'building', lane: 1, history: [{ stage: 'queued', at: at(-2) }, { stage: 'building', at: at(0) }] };
    const landed: Job = { key: 'issue-500', kind: 'issue', stage: 'landed', commit: 'abc1234', history: [{ stage: 'building', at: at(-100) }, { stage: 'landed', at: at(-70) }] };
    const out = describeLine(cfg, { lanes: 1, paused: false, jobs: [landed, building] }, new Date(at(46)));
    assert.match(out, /^ {2}lane 1: issue-557 building \(46 min\)/m);
    assert.match(out, /^ {2}✓ issue-500 abc1234 \(30 min\)$/m);
  });
});
