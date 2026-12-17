import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.ts';
import { describe as describeLine, loadLine, saveLine } from '../src/line.ts';
import { tmp } from './helpers.ts';
import { readCost } from '../src/cost.ts';
import { describe, it } from 'node:test';
import type { Tower } from '../src/config.ts';
import { CHECK_MS, checkCommand, dispatch, dispatchAndDrive, prFor, failure, drive, githubDispatch, labelledBy, lineAdd, prBranch, queue, resumable, sq, steered, PUSH_MS, take, takenComment, verdictOf, zsh, type AgentRun, type Candidate, type Shell } from '../src/dispatch/index.ts';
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

describe('wb dispatch: driving a taken job to its PR', () => {
  // a real repo with a bare origin, a real line and lanes; fake agents; gh faked by the shell
  async function world(o: { reviews?: string[]; builderOk?: boolean; research?: boolean; check?: string; before?: (root: string) => void; throws?: boolean; pauseAfterBuild?: boolean; push?: Shell; mainMoves?: string } = {}) {
    const { repo: mk } = await import('./helpers.ts');
    const r = mk({ gate: { typecheck: 'true', affected: o.check ?? 'test -f docs/b.md' }, lanes: { max: 1 } });
    const origin = tmp('wb-origin-');
    spawnSync('git', ['init', '-q', '--bare', origin]);
    r.git('remote', 'add', 'origin', origin);
    r.git('push', '-q', 'origin', 'main');
    const c: Candidate = { repo: 'smor/a', number: 5, title: 'Add the b page', labels: o.research ? [...OK, 'research'] : OK, created: '', labelledBy: {} };
    const wb = `node ${JSON.stringify(fileURLToPath(new URL('../bin/wb.ts', import.meta.url)))}`;
    assert.equal(zsh(r.root, lineAdd(c, wb)).status, 0);
    const labels = [...c.labels];
    const reviews = [...(o.reviews ?? ['{"verdict": "pass"}'])];
    const calls: string[] = [];
    const agent: AgentRun = ({ dir, prompt }) => {
      if (o.throws) throw new Error('the agent blew up');
      const role = prompt.startsWith('You are a fresh reviewer') ? 'review' : prompt.startsWith('You are studying') ? 'research' : prompt.includes('found blocking problems') ? 'fix' : 'build';
      calls.push(role);
      if (role === 'build' && o.pauseAfterBuild && calls.length === 1) labels.splice(labels.indexOf('go'), 1);
      if (role === 'build' && o.builderOk !== false) writeFileSync(join(dir, 'docs/b.md'), 'b\n');
      // main moves on while the job is built: another change lands (once)
      if (role === 'build' && o.mainMoves && calls.length === 1) { for (const f of o.mainMoves.split(',')) r.put(f, 'main moved\n'); r.git('add', '-A'); r.git('commit', '-q', '-m', 'main moves'); }
      if (role === 'research') { mkdirSync(join(dir, '.cache/workbench/jobs/issue-5'), { recursive: true }); writeFileSync(join(dir, '.cache/workbench/jobs/issue-5/findings.md'), 'Les sources disent x.'); }
      // what each session used: an opus builder, a sonnet reviewer (#41)
      const use = role === 'review' ? [{ model: 'sonnet', in: 10, out: 20, cacheRead: 300, cacheWrite: 0, usd: 0.1, ms: 30_000 }] : [{ model: 'opus', in: 100, out: 200, cacheRead: 1000, cacheWrite: 50, usd: 0.5, ms: 60_000 }];
      return role === 'review' ? { ok: true, text: `I read it.\n${reviews.shift() ?? '{"verdict": "pass"}'}`, session: 's-rev', use } : { ok: true, text: 'done', session: `s-${role}`, use };
    };
    const gh: string[] = [];
    const limits: Record<string, number | undefined> = {};
    const shell: Shell = (dir, command, so) => {
      limits[command.split(' ').slice(0, 2).join(' ')] = so?.timeoutMs;
      if (command.startsWith('gh ')) { gh.push(command); return { status: 0, stdout: 'https://github.com/smor/a/pull/77\n', stderr: '' }; }
      if (command.startsWith('git push') && o.push) return o.push(dir, command, so);
      return zsh(dir, command, so);
    };
    const writes: string[] = [], bodies: string[] = [];
    const host = { labels: () => [...labels], read: () => ({ candidates: [], running: [] }), addLabel: (_r: string, n: number, l: string) => writes.push(`+${l} #${n}`), removeLabel: (_r: string, n: number, l: string) => writes.push(`-${l} #${n}`), comment: (_r: string, n: number, b: string) => { bodies.push(b); writes.push(`comment #${n}: ${b.split('\n')[0]}`); } };
    o.before?.(r.root);
    const run = () => drive(c, { dir: r.root, wb }, { host, agent, shell, owner: 'smor' });
    const result = await run();
    return { r, origin, result, calls, gh, writes, bodies, run, wb, labels, limits, line: () => loadLine(loadConfig(r.root)) };
  }

  it('build, a green check, a blocking review, a fix, a pass: the tested commit pushed and a PR Fixes #5, never a landing', async () => {
    const w = await world({ reviews: ['{"verdict": "blocking", "note": "docs/b.md: say why"}', '{"verdict": "pass"}'] });
    assert.deepEqual(w.result, { state: 'pr', url: 'https://github.com/smor/a/pull/77' });
    assert.deepEqual(w.calls, ['build', 'review', 'fix', 'review']);
    const pushed = spawnSync('git', ['--git-dir', w.origin, 'log', '--format=%s', '-1', 'issue/5-add-the-b-page'], { encoding: 'utf8' }).stdout.trim();
    assert.equal(pushed, "issue-5 Add the b page (Fixes #5)");
    const body = spawnSync('git', ['--git-dir', w.origin, 'log', '--format=%B', '-1', 'issue/5-add-the-b-page'], { encoding: 'utf8' }).stdout;
    assert.match(body, /Tested-Tree: [0-9a-f]{40}/);
    // what its agents used, read back by git as trailers: two builder rounds, two reviews; the job changed docs/ (#41)
    const trailers = spawnSync('git', ['interpret-trailers', '--parse'], { input: body, encoding: 'utf8' }).stdout.split('\n').filter((l) => l.startsWith('Agent-Cost: '));
    assert.deepEqual(trailers, ['Agent-Cost: builder opus in=200 out=400 cache-read=2000 cache-write=100 usd=1.000 min=2.0 kind=docs', 'Agent-Cost: reviewer sonnet in=20 out=40 cache-read=600 cache-write=0 usd=0.200 min=1.0 kind=docs']);
    // carried by its commit: the job's file is set aside, so a later job of #5 starts at 0
    assert.deepEqual(readCost(w.r.root, 'issue-5'), []);
    assert.equal(w.gh.length, 1);
    assert.match(w.gh[0]!, /^gh pr create --repo 'smor\/a' --base 'main' --head 'issue\/5-add-the-b-page' --title 'Add the b page' --body 'Fixes #5\n\n## Changes\ndone\n\n## Tests\n- `true \&\& test -f docs\/b.md` green on the tree [0-9a-f]{40}/);
    assert.match(w.gh[0]!, / --assignee 'smor'$/);
    const j = w.line().jobs.find((x) => x.key === 'issue-5')!;
    assert.deepEqual([j.stage, j.question], ['parked', "PR https://github.com/smor/a/pull/77 waits for the owner's merge"]);
    assert.equal(spawnSync('git', ['--git-dir', w.origin, 'log', '--format=%s', '-1', 'main'], { encoding: 'utf8' }).stdout.trim(), 'base');
    assert.deepEqual(w.writes, ['comment #5: `wb dispatch` a ouvert https://github.com/smor/a/pull/77 (job `issue-5`, construit et relu par des agents). À toi de la relire et de la fusionner.', '-go #5', '-taken:local #5']);
  });

  it('the push gets the check\'s limit, not the shell\'s 2 minutes: its pre-push hook may run the gate again (nurbs-ts#556)', async () => {
    const w = await world();
    assert.equal(w.result.state, 'pr');
    assert.equal(w.limits['git push'], PUSH_MS);
    assert.ok(PUSH_MS >= CHECK_MS);
  });

  it('a push killed at its limit: the failure says it was stopped while running, with its last lines, and the journal keeps 200', async () => {
    const out = Array.from({ length: 300 }, (_, i) => `  ✔ test ${i + 1}`).join('\n');
    const w = await world({ push: () => ({ status: null, stdout: '', stderr: out, timedOut: true }) });
    assert.equal(w.result.state, 'failed');
    const error = (w.result as { error: string }).error;
    assert.match(error, /^pushing issue\/5-add-the-b-page: stopped after 60 min, its time limit, while it was still running; its last lines: ✔ test 296 \| ✔ test 297 \| ✔ test 298 \| ✔ test 299 \| ✔ test 300$/);
    assert.match(w.writes[0]!, /^comment #5: Échec de `wb dispatch` : pushing issue\/5-add-the-b-page: stopped after 60 min/);
    const journal = readFileSync(join(w.r.root, '.cache/workbench/jobs/issue-5/dispatch.log'), 'utf8');
    assert.match(journal, /push output, last 200 lines:\n  ✔ test 101\n/);
    assert.doesNotMatch(journal, /✔ test 100\n/);
    assert.equal(w.line().jobs[0]!.stage, 'parked');
  });

  it('failure(): a timeout against an exit status, the last lines of stderr else stdout', () => {
    assert.equal(failure({ status: 1, stdout: 'a\nb', stderr: '' }, { lines: 1 }), 'exit 1; its last lines: b');
    assert.equal(failure({ status: 1, stdout: 'x', stderr: 'e1\n\ne2\n' }), 'exit 1; its last lines: e1 | e2');
    assert.equal(failure({ status: null, stdout: '', stderr: '', timedOut: true }), 'stopped after 2 min, its time limit, while it was still running');
  });

  it('zsh() says when it killed a command at its limit', () => {
    const d = tmp('wb-sh-');
    assert.deepEqual([zsh(d, 'sleep 5', { timeoutMs: 300 }).timedOut, zsh(d, 'exit 3').timedOut, zsh(d, 'exit 3').status], [true, undefined, 3]);
  });

  it('main moved during the build: the rebased commit is re-tested, its Tested-Tree is its own tree, and the push runs no gate (#32)', async () => {
    const w = await world({ mainMoves: 'docs/c.md' });
    assert.deepEqual(w.result, { state: 'pr', url: 'https://github.com/smor/a/pull/77' });
    const at = (f: string) => spawnSync('git', ['--git-dir', w.origin, 'log', '-1', `--format=${f}`, 'issue/5-add-the-b-page'], { encoding: 'utf8' }).stdout.trim();
    assert.equal(at('%s'), 'issue-5 Add the b page (Fixes #5)');
    assert.equal(spawnSync('git', ['--git-dir', w.origin, 'log', '-1', '--format=%s', 'issue/5-add-the-b-page~1'], { encoding: 'utf8' }).stdout.trim(), 'main moves');
    assert.equal(at('%B').match(/^Tested-Tree: ([0-9a-f]{40})$/m)?.[1], at('%T'));
    assert.equal((at('%B').match(/^Tested-Tree:/gm) ?? []).length, 1);
    const journal = readFileSync(join(w.r.root, '.cache/workbench/jobs/issue-5/dispatch.log'), 'utf8');
    assert.match(journal, /re-test after the rebase: green/);
  });

  it('the kind of work is read from what the job changed since its merge base, not from what main did meanwhile (#41)', async () => {
    const w = await world({ mainMoves: 'src/m1.ts,src/m2.ts' });
    assert.deepEqual(w.result, { state: 'pr', url: 'https://github.com/smor/a/pull/77' });
    const body = spawnSync('git', ['--git-dir', w.origin, 'log', '--format=%B', '-1', 'issue/5-add-the-b-page'], { encoding: 'utf8' }).stdout;
    assert.deepEqual([...body.matchAll(/kind=(\S+)$/gm)].map((m) => m[1]), ['docs', 'docs']);
  });

  it('nothing moved on main: no re-test', async () => {
    const w = await world();
    assert.equal(w.result.state, 'pr');
    assert.doesNotMatch(readFileSync(join(w.r.root, '.cache/workbench/jobs/issue-5/dispatch.log'), 'utf8'), /re-test after the rebase/);
  });

  it('main moved and the rebased change is red: back to the builder, uncommitted on main, one round, never a push', async () => {
    const w = await world({ mainMoves: 'docs/d.md', check: 'test -f docs/b.md && ! test -f docs/d.md' });
    // build (round 1), review, commit and re-test red, then two fix rounds (2, 3) still red: 3 rounds, the re-test took none
    assert.deepEqual(w.calls, ['build', 'review', 'fix', 'fix']);
    assert.match((w.result as { error: string }).error, /^still not green after 3 builder rounds/);
    const journal = readFileSync(join(w.r.root, '.cache/workbench/jobs/issue-5/dispatch.log'), 'utf8');
    const red = journal.indexOf('re-test after the rebase: red'), next = journal.indexOf('builder round 2');
    assert.ok(red > 0 && next > red, journal);
    assert.equal(spawnSync('git', ['--git-dir', w.origin, 'rev-parse', '--verify', '-q', 'issue/5-add-the-b-page'], { encoding: 'utf8' }).status, 1);
    // the lane holds the change uncommitted, on top of main as it moved
    const lanes = spawnSync('git', ['-C', w.r.root, 'worktree', 'list', '--porcelain'], { encoding: 'utf8' }).stdout.split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice(9)).filter((d) => realpathSync(d) !== realpathSync(w.r.root));
    assert.equal(lanes.length, 1);
    const main = w.r.git('rev-parse', 'main');
    assert.equal(spawnSync('git', ['-C', lanes[0]!, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim(), main);
    assert.match(spawnSync('git', ['-C', lanes[0]!, 'status', '--porcelain'], { encoding: 'utf8' }).stdout, /docs\/b\.md/);
  });

  it('never green after 3 rounds: one comment, needs-author, the lock removed, the job parked', async () => {
    const w = await world({ builderOk: false });
    assert.equal(w.result.state, 'failed');
    assert.deepEqual(w.calls, ['build', 'build', 'build']);
    assert.deepEqual(w.writes.map((x) => x.split(': ')[0]), ['comment #5', '+needs-author #5', '-taken:local #5']);
    assert.match(w.writes[0]!, /^comment #5: Échec de `wb dispatch` : still not green after 3 builder rounds/);
    // the failure's comment says what its three rounds used; the file stays for a resumed job (#41)
    assert.match(w.bodies[0]!, /\n```\nAgent-Cost: builder opus in=300 out=600 cache-read=3000 cache-write=150 usd=1\.500 min=3\.0 kind=unfinished\n```$/);
    assert.equal(readCost(w.r.root, 'issue-5').length, 3);
    assert.equal(w.line().jobs[0]!.stage, 'parked');
  });

  it('a research job: one agent, its findings posted, needs-author, the lock removed, no PR', async () => {
    const w = await world({ research: true });
    assert.deepEqual([w.result, w.calls, w.gh], [{ state: 'research' }, ['research'], []]);
    assert.deepEqual(w.writes, ['comment #5: Résultats de la recherche (`wb dispatch`, job `issue-5`) :', '+needs-author #5', '-go #5', '-taken:local #5']);
    // no commit carries its use: the findings comment does, and the job's file is then set aside (#41)
    assert.match(w.bodies[0]!, /Les sources disent x\.\n\nCe que ses agents ont utilisé jusqu'ici :\n\n```\nAgent-Cost: research opus in=100 out=200 cache-read=1000 cache-write=50 usd=0\.500 min=1\.0 kind=research\n```$/);
    assert.deepEqual(readCost(w.r.root, 'issue-5'), []);
  });

  it('a paused line: waiting, the lock kept and nothing written; once resumed, the next run finds the job and drives it', async () => {
    const pause = (root: string, on: boolean) => { const cfg = loadConfig(root); const l = loadLine(cfg); l.paused = on; saveLine(cfg, l); };
    const w = await world({ before: (root) => pause(root, true) });
    assert.deepEqual([w.result, w.writes, w.calls], [{ state: 'waiting', why: 'the line of smor/a is paused' }, [], []]);
    const again = resumable('smor/a#5', { machine: 'm', repos: { 'smor/a': { dir: w.r.root, wb: w.wb } } });
    assert.deepEqual([again?.repo, again?.number, again?.title, again?.labels], ['smor/a', 5, 'Add the b page', []]);
    pause(w.r.root, false);
    assert.equal((await w.run()).state, 'pr');
    assert.equal(resumable('smor/a#5', { machine: 'm', repos: { 'smor/a': { dir: w.r.root, wb: w.wb } } }), undefined);
    assert.equal(resumable('smor/b#5', { machine: 'm', repos: { 'smor/a': { dir: w.r.root, wb: w.wb } } }), undefined);
  });

  it('an error thrown on the way ends like a failure: one comment, needs-author, the lock removed, the job parked', async () => {
    const w = await world({ throws: true });
    assert.deepEqual(w.result, { state: 'failed', error: 'stopped by an error: the agent blew up' });
    assert.deepEqual(w.writes.map((x) => x.split(': ')[0]), ['comment #5', '+needs-author #5', '-taken:local #5']);
    assert.equal(w.line().jobs[0]!.stage, 'parked');
  });

  it('go removed from the phone: the step ends, the job is parked, one comment, the lock removed; go back: it resumes and reaches its PR', async () => {
    const w = await world({ pauseAfterBuild: true });
    assert.deepEqual([w.result, w.calls], [{ state: 'paused', why: '`go` retiré' }, ['build']]);
    assert.deepEqual(w.writes, ["comment #5: En pause : `go` retiré. Le job `issue-5` attend dans la ligne de smor/a ; remettre `go` et `ready-for-agent` le reprend là où il s'est arrêté.", '-taken:local #5']);
    assert.deepEqual([w.line().jobs[0]!.stage, w.line().jobs[0]!.question], ['parked', 'wb dispatch: paused (`go` retiré)']);
    w.labels.push('go');
    assert.deepEqual(await w.run(), { state: 'pr', url: 'https://github.com/smor/a/pull/77' });
    assert.equal(w.line().jobs.length, 1);
    assert.ok(w.line().jobs[0]!.history.some((h) => h.note === 'answer: resumed by wb dispatch: the owner put the labels back'));
  });

  it('go added again after the PR: not resumed; one comment pointing at the PR, go and the lock removed', async () => {
    const w = await world();
    assert.equal(w.result.state, 'pr');
    w.writes.length = 0;
    const calls = w.calls.length;
    assert.deepEqual(await w.run(), { state: 'paused', why: 'PR https://github.com/smor/a/pull/77 est déjà ouverte' });
    assert.equal(w.calls.length, calls);
    assert.deepEqual(w.writes.map((x) => x.split(' : ')[0]), ['comment #5: Pas de reprise', '-go #5', '-taken:local #5']);
    assert.equal(w.line().jobs[0]!.stage, 'parked');
  });

  it('steering: parked added, or go or ready-for-agent removed', () => {
    assert.deepEqual([steered(['go', 'ready-for-agent']), steered(['go', 'ready-for-agent', 'parked']), steered(['ready-for-agent']), steered([])], [undefined, '`parked` ajouté', '`go` retiré', '`go` et `ready-for-agent` retirés']);
  });

  it('the verdict is the last JSON line; prompts name the issue and the check; the branch slug', () => {
    assert.deepEqual(verdictOf('blah\n{"verdict": "blocking", "note": "x"}\n'), { verdict: 'blocking', note: 'x' });
    assert.equal(verdictOf('no verdict'), undefined);
    assert.equal(prBranch({ number: 7, title: 'Éditeur : l’aperçu GPU !' }), 'issue/7-editeur-l-apercu-gpu');
    assert.equal(checkCommand({ main: 'main', gate: { typecheck: 'npm run tc', affected: 'npm run fast -- --onto {onto}' } }), 'npm run tc && npm run fast -- --onto main');
  });
});

describe('wb dispatch: one run at a time', () => {
  it('another live run (its pid file): nothing read, nothing done; a dead one is ignored', async () => {
    const { dispatchAndDrive } = await import('../src/dispatch/index.ts');
    const dir = tmp('wb-gov-');
    writeFileSync(join(dir, 'dispatch.pid'), String(process.ppid));
    const lines: string[] = [];
    const host = { labels: () => [], read: () => { throw new Error('read'); }, addLabel: () => {}, removeLabel: () => {}, comment: () => {} };
    const cfg = { tower: TOWER, governor: { ...GOV, dir }, dispatch: { machine: 'le Mac', repos: { 'smor/a': { dir: '/dev/a', wb: 'wb' } } } };
    assert.equal(await dispatchAndDrive(cfg, { host, log: (s) => lines.push(s), take: true }), 0);
    assert.deepEqual(lines, [`wb dispatch: another run drives a job (pid ${process.ppid}): nothing done`]);
    writeFileSync(join(dir, 'dispatch.pid'), '999999');
    const quiet = fakeGh({ ...dispatchAnswers('smor/a', []), ...dispatchAnswers('smor/b', []) });
    assert.equal(await dispatchAndDrive(cfg, { host: githubDispatch(quiet.run), log: (s) => lines.push(s), take: true }), 0);
    assert.equal(lines.length, 1);
  });
});

describe('wb dispatch --take, a parked job taken again', () => {
  it('its comment says it resumes, not that it starts', async () => {
    const { repo: mk } = await import('./helpers.ts');
    const r = mk();
    const cfg = loadConfig(r.root);
    saveLine(cfg, { lanes: 1, paused: false, jobs: [{ key: 'issue-5', kind: 'issue', stage: 'parked', history: [], question: 'wb dispatch: paused (`go` retiré)' }] });
    const writes: string[] = [];
    const host = { labels: () => [], read: () => ({ candidates: [], running: [] }), addLabel: (_r: string, _n: number, l: string) => writes.push(`+${l}`), removeLabel: () => {}, comment: (_r: string, _n: number, b: string) => writes.push(b) };
    const c: Candidate = { repo: 'smor/a', number: 5, title: 't', labels: OK, created: '', labelledBy: {} };
    const t = take(c, { host, dispatch: { machine: 'le Mac', repos: { 'smor/a': { dir: r.root, wb: 'wb' } } }, shell: () => ({ status: 0, stdout: '', stderr: '' }), now: new Date(), timeZone: 'Europe/Paris' });
    assert.deepEqual([t, writes], [{ ok: true }, ['+taken:local', "Repris par `wb dispatch` sur le Mac : le job `issue-5` repart là où il s'était arrêté."]]);
  });
});

describe('wb dispatch: an issue whose work already has an open PR (#36)', () => {
  const pr = (number: number, headRefName: string, body?: string) => ({ number, url: `https://github.com/smor/a/pull/${number}`, headRefName, ...(body !== undefined ? { body } : {}) });

  it('prFor: a body that closes the issue, the branch dispatch pushes, or the parked branch; never another number', () => {
    assert.deepEqual(prFor(556, [pr(1, 'fix/other', 'Fixes #55'), pr(573, 'claude/x', 'Text.\n\nfixes #556, then more')]), { number: 573, url: 'https://github.com/smor/a/pull/573' });
    assert.equal(prFor(556, [pr(2, 'issue/556-retry')])?.number, 2);
    assert.equal(prFor(556, [pr(3, 'parked/issue-556')])?.number, 3);
    assert.equal(prFor(556, [pr(4, 'main', 'Closes #556')])?.number, 4);
    assert.equal(prFor(556, [pr(7, 'main', 'Resolves: smor/a#556')], 'smor/a')?.number, 7);
    assert.equal(prFor(556, [pr(8, 'main', 'Fixes smor/other#556')], 'smor/a'), undefined);
    assert.equal(prFor(556, [pr(5, 'issue/5560-x', 'Fixes #5560 and see #556'), pr(6, 'parked/issue-5560', null as unknown as string)]), undefined);
  });

  it('an issue with an open PR and no job is not taken: the dry run names the PR and the next one is taken', () => {
    const gh = fakeGh({ ...dispatchAnswers('smor/a', [{ number: 5, labels: OK, priority: 'P0' }, { number: 6, labels: OK, priority: 'P1' }], [], [{ number: 9, headRefName: 'fix/by-hand', body: 'Fixes #5' }]), ...dispatchAnswers('smor/b', []) });
    const lines: string[] = [];
    assert.equal(dispatch({ tower: TOWER, governor: GOV }, { host: githubDispatch(gh.run), log: (s) => lines.push(s), slotsFree: true, dry: true }), 0);
    assert.deepEqual(lines.slice(1), ['  take smor/a#6 (P1, opened 2026-12-10): Issue 6', '  waits smor/a#5 (P0, opened 2026-12-10): PR https://github.com/smor/a/pull/9 is open for it (it waits for your merge)']);
    assert.deepEqual(gh.writes, []);
  });

  it('a parked job whose PR was opened by hand: parked on that PR, needs-author removed, one comment, no agent; once only', async () => {
    const { repo: mk } = await import('./helpers.ts');
    const r = mk();
    const cfg = loadConfig(r.root);
    saveLine(cfg, { lanes: 1, paused: false, jobs: [{ key: 'issue-556', kind: 'issue', stage: 'parked', history: [], question: 'wb dispatch: pushing issue/556-x: stopped after 2 min' }] });
    const answers = { ...dispatchAnswers('smor/a', [{ number: 556, labels: [...OK, 'needs-author'] }], [], [{ number: 573, headRefName: 'issue/556-x', body: 'Fixes #556' }]), ...dispatchAnswers('smor/b', []),
      'repos/smor/a/issues/556/labels/needs-author': [], 'repos/smor/a/issues/556/comments': { id: 1 } };
    const go = async () => {
      const gh = fakeGh(answers);
      const lines: string[] = [];
      const code = await dispatchAndDrive({ tower: TOWER, governor: { ...GOV, dir: tmp('wb-gov-') }, dispatch: { machine: 'le Mac', repos: { 'smor/a': { dir: r.root, wb: 'wb' } } } },
        { host: githubDispatch(gh.run), log: (s) => lines.push(s), slotsFree: true, take: true, shell: () => { throw new Error('no shell: nothing is taken'); }, agent: () => { throw new Error('no agent runs'); } });
      return { code, lines, writes: gh.writes.map((w) => `${w.args[2]} ${w.args[3]}${w.args[5] ? ` ${w.args[5].split('\n')[0]}` : ''}`) };
    };
    const first = await go();
    assert.equal(first.code, 0, first.lines.join('\n'));
    assert.deepEqual(first.writes, ['DELETE repos/smor/a/issues/556/labels/needs-author', 'POST repos/smor/a/issues/556/comments body=`wb dispatch` a trouvé la PR https://github.com/smor/a/pull/573 pour cette issue : le job `issue-556` attend désormais son merge, plus de question en attente.']);
    const job = loadLine(cfg).jobs[0]!;
    assert.deepEqual([job.stage, job.question], ['parked', "PR https://github.com/smor/a/pull/573 waits for the owner's merge"]);
    assert.match(describeLine(cfg, loadLine(cfg)), /^ {2}↗ issue-556: PR https:\/\/github\.com\/smor\/a\/pull\/573 waits for the owner's merge$/m);
    const again = await go();
    assert.deepEqual([again.code, again.writes], [0, []]);
  });

  it('the job the Mac runs, with a PR opened by hand: not resumed into a second PR; parked on it, the lock removed, no agent', async () => {
    const { repo: mk } = await import('./helpers.ts');
    const r = mk();
    const cfg = loadConfig(r.root);
    saveLine(cfg, { lanes: 1, paused: false, jobs: [{ key: 'issue-556', kind: 'issue', stage: 'building', lane: 1, history: [] }] });
    const gh = fakeGh({ ...dispatchAnswers('smor/a', [{ number: 556, labels: [...OK, 'taken:local'] }], [556], [{ number: 573, headRefName: 'fix/by-hand', body: 'Fixes #556' }]), ...dispatchAnswers('smor/b', []),
      'repos/smor/a/issues/556/labels/taken%3Alocal': [], 'repos/smor/a/issues/556/comments': { id: 1 } });
    const lines: string[] = [];
    const code = await dispatchAndDrive({ tower: TOWER, governor: { ...GOV, dir: tmp('wb-gov-') }, dispatch: { machine: 'le Mac', repos: { 'smor/a': { dir: r.root, wb: 'wb' } } } },
      { host: githubDispatch(gh.run), log: (s) => lines.push(s), slotsFree: true, take: true, shell: () => { throw new Error('no shell'); }, agent: () => { throw new Error('no agent runs'); } });
    assert.equal(code, 0, lines.join('\n'));
    assert.deepEqual(gh.writes.map((w) => `${w.args[2]} ${w.args[3]}`), ['DELETE repos/smor/a/issues/556/labels/taken%3Alocal', 'POST repos/smor/a/issues/556/comments']);
    assert.deepEqual([loadLine(cfg).jobs[0]!.stage, loadLine(cfg).jobs[0]!.question], ['parked', "PR https://github.com/smor/a/pull/573 waits for the owner's merge"]);
    assert.ok(!lines.some((l) => /resuming|remove the label/.test(l)), lines.join('\n'));
  });

  it('the job the Mac runs, with go removed (so not a candidate) and a PR by hand: the steering labels park it, no agent', async () => {
    const { repo: mk } = await import('./helpers.ts');
    const r = mk();
    const cfg = loadConfig(r.root);
    saveLine(cfg, { lanes: 1, paused: false, jobs: [{ key: 'issue-556', kind: 'issue', stage: 'building', lane: 1, history: [] }] });
    const gh = fakeGh({ ...dispatchAnswers('smor/a', [], [556], [{ number: 573, headRefName: 'fix/by-hand', body: 'Fixes #556' }]), ...dispatchAnswers('smor/b', []),
      'repos/smor/a/issues/556': ['ready-for-agent', 'taken:local'], 'repos/smor/a/issues/556/labels/taken%3Alocal': [], 'repos/smor/a/issues/556/comments': { id: 1 } });
    const lines: string[] = [];
    const code = await dispatchAndDrive({ tower: TOWER, governor: { ...GOV, dir: tmp('wb-gov-') }, dispatch: { machine: 'le Mac', repos: { 'smor/a': { dir: r.root, wb: 'wb' } } } },
      { host: githubDispatch(gh.run), log: (s) => lines.push(s), slotsFree: true, take: true, shell: () => { throw new Error('no shell'); }, agent: () => { throw new Error('no agent runs'); } });
    assert.equal(code, 0, lines.join('\n'));
    assert.equal(loadLine(cfg).jobs[0]!.stage, 'parked');
    assert.deepEqual(gh.writes.map((w) => `${w.args[2]} ${w.args[3]}`), ['POST repos/smor/a/issues/556/comments', 'DELETE repos/smor/a/issues/556/labels/taken%3Alocal']);
  });

  it('wb line ls: questions first with ?, then the jobs parked on their PR with ↗', () => {
    const cfg = loadConfig(tmp());
    const out = describeLine(cfg, { lanes: 1, paused: false, jobs: [
      { key: 'issue-1', kind: 'issue', stage: 'parked', history: [], question: "PR https://x/pull/1 waits for the owner's merge" },
      { key: 'issue-2', kind: 'issue', stage: 'parked', history: [], question: 'which radius?' },
    ] });
    assert.deepEqual(out.split('\n').slice(2), ['  ? issue-2: which radius?', "  ↗ issue-1: PR https://x/pull/1 waits for the owner's merge"]);
  });
});
