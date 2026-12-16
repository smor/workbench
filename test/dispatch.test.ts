import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.ts';
import { loadLine } from '../src/line.ts';
import { tmp } from './helpers.ts';
import { describe, it } from 'node:test';
import type { Tower } from '../src/config.ts';
import { dispatch, githubDispatch, labelledBy, lineAdd, queue, sq, takenComment, zsh, type Candidate, type Shell } from '../src/dispatch/index.ts';
import { dispatchAnswers, fakeGh, Raw, type FakeCandidate } from './fake-github.ts';

const TOWER: Tower = { repos: ['smor/a', 'smor/b'], project: { owner: 'smor', number: 3 }, owner: 'smor', nights: [] };
const GOV = { slots: 2, dir: '/nonexistent', diskCleanGB: 0, diskRefuseGB: 0, memWaitPct: 0, heavy: [] };
const OK = ['ready-for-agent', 'go'];

function run(a: FakeCandidate[], b: FakeCandidate[] = [], o: { takenA?: number[]; slotsFree?: boolean; dry?: boolean } = {}) {
  const gh = fakeGh({ ...dispatchAnswers('smor/a', a, o.takenA ?? []), ...dispatchAnswers('smor/b', b) });
  const lines: string[] = [];
  const code = dispatch({ tower: TOWER, governor: GOV }, { host: githubDispatch(gh.run), log: (s) => lines.push(s), slotsFree: o.slotsFree ?? true, dry: o.dry ?? true });
  return { code, lines, writes: gh.writes };
}

describe('wb dispatch: the queue', () => {
  it('P0 before P1 before an older P2; no Priority last; then the oldest; then the repos order', () => {
    const r = run([
      { number: 1, labels: OK, priority: 'P2', created: '2026-12-01T00:00:00Z' },
      { number: 2, labels: OK, created: '2026-11-01T00:00:00Z' },
      { number: 3, labels: OK, priority: 'P1', created: '2026-12-05T00:00:00Z' },
    ], [{ number: 4, labels: OK, priority: 'P0', created: '2026-12-09T00:00:00Z' }, { number: 5, labels: OK, priority: 'P1', created: '2026-12-05T00:00:00Z' }]);
    assert.equal(r.code, 0);
    assert.deepEqual(r.lines.map((l) => l.split(' (')[0]), ['Dispatch: 5 candidates in 2 repos', '  take smor/b#4', '  waits smor/a#3', '  waits smor/b#5', '  waits smor/a#1', '  waits smor/a#2']);
    assert.ok(r.lines.includes('  waits smor/a#3 (P1, opened 2026-12-05): after smor/b#4'));
  });

  it('each label that keeps an issue from the Mac has its reason; research is taken', () => {
    const skip = ['taken:local', 'taken:cloud', 'where:cloud', 'where:owner', 'needs-author', 'blocked', 'parked', 'inspiration', 'experiment'];
    const r = run([...skip.map((l, i) => ({ number: 10 + i, labels: [...OK, l] })), { number: 30, labels: [...OK, 'research', 'where:local'] }], [], { takenA: [] });
    assert.equal(r.lines[1], '  take smor/a#30 (no Priority, opened 2026-12-10, research): Issue 30');
    assert.deepEqual(r.lines.slice(2).map((l) => l.split(': ').at(-1)), ['already running on the Mac', 'already running in the cloud', 'where:cloud (the cloud takes it)', 'where:owner (needs you)', 'needs-author (a question waits for you)', 'blocked', 'parked', 'inspiration (never built)', 'experiment (never built)']);
  });

  it('a label added by someone else, or removed and not added back by the owner, starts nothing', () => {
    const r = run([
      { number: 1, labels: OK, by: { go: 'some-bot' } },
      { number: 2, labels: OK, by: { 'ready-for-agent': 'claude' } },
    ]);
    assert.deepEqual(r.lines.slice(1), ['  waits smor/a#1 (no Priority, opened 2026-12-10): go was added by some-bot, not smor', '  waits smor/a#2 (no Priority, opened 2026-12-10): ready-for-agent was added by claude, not smor']);
    const removed = run([{ number: 3, labels: OK, removed: ['go'] }]);
    assert.match(removed.lines[1]!, /: who added go is not in its last 100 label events, or it was removed$/);
    assert.deepEqual(labelledBy([{ __typename: 'LabeledEvent', label: { name: 'go' }, actor: { login: 'smor' } }, { __typename: 'UnlabeledEvent', label: { name: 'go' }, actor: { login: 'smor' } }]), { go: undefined });
    assert.deepEqual(labelledBy([{ __typename: 'LabeledEvent', label: { name: 'go' }, actor: { login: 'bot' } }, { __typename: 'LabeledEvent', label: { name: 'go' }, actor: { login: 'smor' } }]), { go: 'smor' });
  });

  it('the Mac runs one job: everything waits, even when the running one lost go; heavy waits for a governor slot', () => {
    const busy = run([{ number: 1, labels: OK, priority: 'P0' }], [], { takenA: [7] });
    assert.deepEqual(busy.lines, ['Dispatch: 1 candidate in 2 repos, the Mac runs smor/a#7 (dry run: nothing taken)', '  waits smor/a#1 (P0, opened 2026-12-10): the Mac runs smor/a#7']);
    const heavy = run([{ number: 1, labels: [...OK, 'heavy'], priority: 'P0' }, { number: 2, labels: OK, priority: 'P1' }], [], { slotsFree: false });
    assert.deepEqual(heavy.lines.slice(1).map((l) => l.split(': ')[0]), ['  take smor/a#2 (P1, opened 2026-12-10)', '  waits smor/a#1 (P0, opened 2026-12-10)']);
    assert.match(heavy.lines[2]!, /heavy: no free governor slot$/);
  });

  it('a milestone (Effort) waits: it is built phase by phase', () => {
    assert.match(run([{ number: 12, labels: OK, priority: 'P0', effort: 'milestone' }]).lines[1]!, /: Effort milestone \(planned with GSD, one phase at a time\)$/);
  });

  it('only issues with both labels are candidates; none: quiet; --dry and the plain run write nothing', () => {
    const r = run([{ number: 1, labels: ['go'] }], [], { dry: false });
    assert.deepEqual([r.code, r.lines, r.writes], [0, [], []]);
    const p = run([{ number: 2, labels: OK }], [], { dry: false });
    assert.deepEqual(p.lines.at(-1), '  take smor/a#2 (no Priority, opened 2026-12-10): Issue 2');
    assert.deepEqual(p.writes, []);
  });

  it('a failed or odd read, or no tower section: exit 2, nothing taken', () => {
    const lines: string[] = [];
    assert.equal(dispatch({ governor: GOV }, { log: (s) => lines.push(s) }), 2);
    assert.deepEqual(lines.splice(0), ['wb dispatch: workbench.json has no tower section (its repos and owner)']);
    const gh = fakeGh({ 'DispatchCandidates:smor/a': new Raw(1, ''), ...dispatchAnswers('smor/b', []) });
    assert.equal(dispatch({ tower: TOWER, governor: GOV }, { host: githubDispatch(gh.run), log: (s) => lines.push(s) }), 2);
    assert.match(lines[0]!, /^wb dispatch: could not read GitHub, nothing taken: smor\/a/);
    const odd = fakeGh({ 'DispatchCandidates:smor/a': { data: { repository: { go: null } } } });
    assert.equal(dispatch({ tower: TOWER, governor: GOV }, { host: githubDispatch(odd.run), log: () => {} }), 2);
    const err = fakeGh({ 'DispatchCandidates:smor/a': { errors: [{ message: 'Bad credentials' }] } });
    assert.equal(dispatch({ tower: TOWER, governor: GOV }, { host: githubDispatch(err.run), log: (s) => lines.push(s) }), 2);
    assert.match(lines.at(-1)!, /smor\/a: Bad credentials$/);
  });

  it('queue alone: the order is stable for equal Priority and date (repos order, then number)', () => {
    const c = (repo: string, number: number): Candidate => ({ repo, number, title: '', labels: OK, created: '2026-12-10', labelledBy: { 'ready-for-agent': 'smor', go: 'smor' } });
    const q = queue([c('smor/b', 1), c('smor/a', 9), c('smor/a', 3)], { owner: 'smor', repos: TOWER.repos, slotsFree: true, running: [] });
    assert.deepEqual([q.take?.number, ...q.waits.map((w) => `${w.candidate.repo}#${w.candidate.number}`)], [3, 'smor/a#9', 'smor/b#1']);
  });
});

describe('wb dispatch --take', () => {
  const DISPATCH = { machine: 'le Mac', repos: { 'smor/a': { dir: '/dev/a', wb: 'node bin/wb.ts' } } };
  const NOW = new Date('2026-12-16T14:30:00Z');
  function takeRun(a: FakeCandidate[], o: { shell?: Shell; answers?: Record<string, unknown>; dispatch?: typeof DISPATCH | undefined; dry?: boolean } = {}) {
    const gh = fakeGh({ ...dispatchAnswers('smor/a', a), ...dispatchAnswers('smor/b', []), 'repos/smor/a/issues/5/labels': [{ name: 'taken:local' }], 'repos/smor/a/issues/5/labels/taken%3Alocal': [], 'repos/smor/a/issues/5/comments': { id: 1 }, ...(o.answers ?? {}) });
    const shells: { dir: string; command: string }[] = [];
    const shell: Shell = o.shell ?? ((dir, command) => { shells.push({ dir, command }); return { status: 0, stdout: 'added 1: issue-5', stderr: '' }; });
    const lines: string[] = [];
    const cfg = { tower: TOWER, governor: GOV, ...('dispatch' in o ? (o.dispatch ? { dispatch: o.dispatch } : {}) : { dispatch: DISPATCH }) };
    const code = dispatch(cfg, { host: githubDispatch(gh.run), log: (s) => lines.push(s), slotsFree: true, take: true, dry: o.dry ?? false, shell, now: NOW, timeZone: 'Europe/Paris' });
    const writes = gh.writes.map((w) => `${w.args[2]} ${w.args[3]}${w.args[5] ? ` ${w.args[5].split('\n')[0]}` : ''}`);
    return { code, lines, writes, shells };
  }

  it('takes the first: the lock, then the job in its repo line, then one comment', () => {
    const r = takeRun([{ number: 5, title: "Fix the oracle's timeout", labels: OK, priority: 'P0' }, { number: 6, labels: OK }]);
    assert.equal(r.code, 0, r.lines.join('\n'));
    assert.equal(r.lines.at(-1), '  took smor/a#5: taken:local, the job issue-5 in its line, one comment');
    assert.deepEqual(r.writes, ['POST repos/smor/a/issues/5/labels labels[]=taken:local', 'POST repos/smor/a/issues/5/comments body=Pris par `wb dispatch` sur le Mac, le 16 décembre 2026 à 15:30 : le job `issue-5` (construit jusqu’à une PR) est dans la ligne de smor/a.']);
    assert.deepEqual(r.shells, [{ dir: '/dev/a', command: `node bin/wb.ts line add issue-5 --kind issue --title 'Fix the oracle'\\''s timeout' --note 'smor/a#5, taken by wb dispatch'` }]);
  });

  it('a research issue: kind research, said in the comment', () => {
    const c: Candidate = { repo: 'smor/a', number: 7, title: 'Study x', labels: [...OK, 'research'], created: '', labelledBy: {} };
    assert.match(lineAdd(c, 'wb'), / --kind research /);
    assert.match(takenComment(c, 'le Mac', NOW, 'Europe/Paris'), /\(une recherche, sans code\)/);
    assert.equal(sq("it's"), `'it'\\''s'`);
  });

  it('the line refuses the job: the lock is removed again, exit 1, no comment', () => {
    const r = takeRun([{ number: 5, labels: OK }], { shell: () => ({ status: 1, stdout: '', stderr: 'line is locked\nwb line: job issue-5 already exists' }) });
    assert.equal(r.code, 1);
    assert.equal(r.lines.at(-1), '  FAILED to take smor/a#5: line add in /dev/a: wb line: job issue-5 already exists');
    assert.deepEqual(r.writes, ['POST repos/smor/a/issues/5/labels labels[]=taken:local', 'DELETE repos/smor/a/issues/5/labels/taken%3Alocal']);
  });

  it('the comment fails: the lock is removed; the lock itself refused: nothing else is done', () => {
    const c = takeRun([{ number: 5, labels: OK }], { answers: { 'repos/smor/a/issues/5/comments': new Error('Resource not accessible') } });
    assert.equal(c.code, 1);
    assert.match(c.lines.at(-1)!, /commenting: .*Resource not accessible/);
    assert.equal(c.writes.at(-1), 'DELETE repos/smor/a/issues/5/labels/taken%3Alocal');
    const l = takeRun([{ number: 5, labels: OK }], { answers: { 'repos/smor/a/issues/5/labels': new Error('Not Found') } });
    assert.equal(l.code, 1);
    assert.deepEqual(l.shells, []);
  });

  it('a repo missing from dispatch.repos waits and the next is taken; no dispatch section: nothing written; --dry with --take: nothing', () => {
    const gh = fakeGh({ ...dispatchAnswers('smor/a', [{ number: 9, labels: OK, priority: 'P0' }]), ...dispatchAnswers('smor/b', [{ number: 5, labels: OK, priority: 'P2' }]) });
    const lines: string[] = [];
    const code = dispatch({ tower: TOWER, governor: GOV, dispatch: DISPATCH }, { host: githubDispatch(gh.run), log: (s) => lines.push(s), slotsFree: true, dry: true });
    assert.equal(code, 0);
    assert.deepEqual(lines.slice(1), ['  take smor/a#9 (P0, opened 2026-12-10): Issue 9', '  waits smor/b#5 (P2, opened 2026-12-10): smor/b is not in dispatch.repos (no checkout or wb for it here)']);
    const other = fakeGh({ ...dispatchAnswers('smor/a', []), ...dispatchAnswers('smor/b', [{ number: 5, labels: OK, priority: 'P0' }]) });
    const ls: string[] = [];
    assert.equal(dispatch({ tower: TOWER, governor: GOV, dispatch: DISPATCH }, { host: githubDispatch(other.run), log: (s) => ls.push(s), slotsFree: true, take: true, shell: () => { throw new Error('no shell'); } }), 0);
    assert.deepEqual([ls.slice(1), other.writes], [['  waits smor/b#5 (P0, opened 2026-12-10): smor/b is not in dispatch.repos (no checkout or wb for it here)'], []]);
    const n = takeRun([{ number: 5, labels: OK }], { dispatch: undefined });
    assert.deepEqual([n.code, n.writes], [2, []]);
    const d = takeRun([{ number: 5, labels: OK }], { dry: true });
    assert.deepEqual([d.code, d.writes, d.shells], [0, [], []]);
  });
});

describe('wb dispatch --take, with the real wb line', () => {
  it('the job lands in the repo line as wb wrote it, with an odd title kept whole', () => {
    const r = tmp('wb-take-');
    mkdirSync(join(r, '.git'));
    writeFileSync(join(r, 'workbench.json'), JSON.stringify({ name: 'x' }));
    const wb = `node ${JSON.stringify(fileURLToPath(new URL('../bin/wb.ts', import.meta.url)))}`;
    const c: Candidate = { repo: 'smor/a', number: 5, title: "--dry is $(broken) && 'odd'", labels: OK, created: '', labelledBy: {} };
    const out = zsh(r, lineAdd(c, wb));
    assert.equal(out.status, 0, out.stderr);
    const job = loadLine(loadConfig(r)).jobs.find((j) => j.key === 'issue-5');
    assert.deepEqual([job?.kind, job?.title], ['issue', "--dry is $(broken) && 'odd'"]);
  });
});
