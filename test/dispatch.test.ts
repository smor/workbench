import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Tower } from '../src/config.ts';
import { dispatch, githubDispatch, labelledBy, queue, type Candidate } from '../src/dispatch/index.ts';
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
    assert.deepEqual(p.lines.at(-1), '  (taking comes in the next step of #12 phase 2: nothing taken)');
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
