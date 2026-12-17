import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { describe, it } from 'node:test';
import { closeCost, costCommits, costNote, costReport, costTrailers, kindOf, parseCost, readCost, recordCost, usageOf } from '../src/cost.ts';
import { problems } from '../src/config.ts';
import { repo, tmp } from './helpers.ts';

// the shape `claude -p --output-format json` answers with (its keys as the CLI wrote them on 2026-12-17)
const ANSWER = {
  type: 'result', is_error: false, duration_ms: 90_000, total_cost_usd: 1.75, result: 'done',
  usage: { input_tokens: 1300, output_tokens: 5200, cache_read_input_tokens: 41000, cache_creation_input_tokens: 9000 },
  modelUsage: {
    'claude-opus-5-5': { inputTokens: 1200, outputTokens: 5000, cacheReadInputTokens: 40000, cacheCreationInputTokens: 9000, costUSD: 1.7 },
    'claude-haiku-5-5': { inputTokens: 100, outputTokens: 200, cacheReadInputTokens: 1000, cacheCreationInputTokens: 0, costUSD: 0.05 },
  },
};

describe('wb cost: what one agent session used', () => {
  it('reads each model of modelUsage, the wall time on the first; without it, the totals under the model asked', () => {
    assert.deepEqual(usageOf(ANSWER, 'opus'), [
      { model: 'claude-opus-5-5', in: 1200, out: 5000, cacheRead: 40000, cacheWrite: 9000, usd: 1.7, ms: 90_000 },
      { model: 'claude-haiku-5-5', in: 100, out: 200, cacheRead: 1000, cacheWrite: 0, usd: 0.05, ms: 0 },
    ]);
    const { modelUsage: _, ...bare } = ANSWER;
    assert.deepEqual(usageOf(bare, 'opus'), [{ model: 'opus', in: 1300, out: 5200, cacheRead: 41000, cacheWrite: 9000, usd: 1.75, ms: 90_000 }]);
    // a session that never reached the model (signed out): nothing to record
    assert.deepEqual(usageOf({ is_error: true, usage: { input_tokens: 0, output_tokens: 0 }, total_cost_usd: 0, modelUsage: {} }, 'opus'), []);
    assert.deepEqual(usageOf('not json', 'opus'), []);
  });

  it('a job keeps every run in its file; its trailers sum per role and model, and parse back', () => {
    const root = tmp('wb-cost-');
    recordCost(root, 'issue-5', 'builder', usageOf(ANSWER, 'opus'));
    recordCost(root, 'issue-5', 'builder', [{ model: 'claude-opus-5-5', in: 800, out: 0, cacheRead: 0, cacheWrite: 0, usd: 0.3, ms: 30_000 }]);
    recordCost(root, 'issue-5', 'reviewer', [{ model: 'claude-sonnet-5-5', in: 50, out: 60, cacheRead: 70, cacheWrite: 80, usd: 0.0004, ms: 6_000 }]);
    recordCost(root, 'issue-5', 'reviewer', []);
    const t = costTrailers(readCost(root, 'issue-5'), 'kernel');
    assert.deepEqual(t, [
      'Agent-Cost: builder claude-opus-5-5 in=2000 out=5000 cache-read=40000 cache-write=9000 usd=2.000 min=2.0 kind=kernel',
      'Agent-Cost: builder claude-haiku-5-5 in=100 out=200 cache-read=1000 cache-write=0 usd=0.050 min=0.0 kind=kernel',
      'Agent-Cost: reviewer claude-sonnet-5-5 in=50 out=60 cache-read=70 cache-write=80 usd=0.000 min=0.1 kind=kernel',
    ]);
    assert.deepEqual(parseCost(t[0]!.slice('Agent-Cost: '.length)), { role: 'builder', model: 'claude-opus-5-5', kind: 'kernel', in: 2000, out: 5000, cacheRead: 40000, cacheWrite: 9000, usd: 2, min: 2 });
    assert.equal(parseCost('builder opus in=x'), undefined);
    assert.deepEqual(readCost(root, 'issue-6'), []);
    // a job that ends without a commit says the same lines in its comment; once carried, the next job starts at 0
    assert.equal(costNote(readCost(root, 'issue-5'), 'research'), `\n\nCe que ses agents ont utilisé jusqu'ici :\n\n\`\`\`\n${costTrailers(readCost(root, 'issue-5'), 'research').join('\n')}\n\`\`\``);
    assert.equal(costNote([], 'research'), '');
    closeCost(root, 'issue-5');
    assert.deepEqual(readCost(root, 'issue-5'), []);
  });

  it('the kind of work: the kind most changed files belong to, the configured order breaking ties; none: code', () => {
    assert.equal(kindOf(['docs/a.md', 'README.md', 'src/x.ts']), 'docs');
    assert.equal(kindOf(['src/x.ts', 'src/y.ts', 'scripts/z.mjs']), 'code');
    assert.equal(kindOf(['workbench.json', 'scripts/gate.mjs']), 'line');
    assert.equal(kindOf([]), 'code');
    const nurbs = { kernel: ['^src/', '^packages/'], docs: ['^docs/'] };
    assert.equal(kindOf(['src/geom/Fillet.ts', 'docs/limits.md'], nurbs), 'kernel');
    assert.equal(kindOf(['scripts/x.mjs'], nurbs), 'code');
    assert.deepEqual(problems({ cost: { kinds: { kernel: ['^src/'], bad: ['('], odd: 'src' } } }), ['cost.kinds.bad: "(" is not a regexp', 'cost.kinds.odd: a list of regexps']);
    assert.deepEqual(problems({ cost: { kind: {} } }), ['cost: unknown key "kind"']);
  });
});

describe('wb cost: the month\'s report', () => {
  it('sums the trailers of main\'s history in one month: per issue, kind, model and merged PR; other months left out', () => {
    const r = repo();
    const at = (date: string) => ({ ...process.env, GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date });
    const commit = (file: string, message: string, date: string, branch?: string) => {
      if (branch) r.git('checkout', '-q', '-b', branch);
      r.put(file, `${file}\n`);
      r.git('add', '-A');
      assert.equal(spawnSync('git', ['commit', '-q', '-F', '-'], { cwd: r.root, input: message, env: at(date) }).status, 0);
    };
    const job = (n: number, lines: string[]) => `issue-${n} Work (Fixes #${n})\n\nWhy.\n\nWorkbench-Job: issue-${n}\nTask: smor/a#${n}\n${lines.map((l) => `Agent-Cost: ${l}`).join('\n')}\n`;
    commit('old.md', job(1, ['builder opus in=1 out=1 cache-read=0 cache-write=0 usd=9.000 min=1.0 kind=docs']), '2026-11-30T23:00:00Z');
    // a job merged through PR #7
    commit('docs/a.md', job(2, ['builder opus in=1000 out=2000 cache-read=500000 cache-write=0 usd=2.500 min=20.0 kind=docs', 'reviewer sonnet in=100 out=100 cache-read=0 cache-write=0 usd=0.250 min=4.0 kind=docs']), '2026-12-03T10:00:00Z', 'issue/2');
    r.git('checkout', '-q', 'main');
    assert.equal(spawnSync('git', ['merge', '-q', '--no-ff', 'issue/2', '-m', 'Merge pull request #7 from smor/issue/2'], { cwd: r.root, env: at('2026-12-03T11:00:00Z') }).status, 0);
    // a squashed one, for the same issue kind and another issue
    commit('src/x.ts', job(3, ['builder opus in=10 out=10 cache-read=0 cache-write=0 usd=1.250 min=30.0 kind=code']).replace('(Fixes #3)', '(Fixes #3) (#8)'), '2026-12-20T10:00:00Z');
    // a person's commit: no trailer, not counted
    commit('notes.md', 'Notes (#9)\n', '2026-12-21T10:00:00Z');
    // a trailer that does not parse: not a job
    commit('odd.md', 'Odd (#10)\n\nAgent-Cost: builder opus in=lots\n', '2026-12-22T10:00:00Z');
    const commits = costCommits(r.root, '2026-12');
    assert.deepEqual(commits.map((c) => [c.task, c.pr, c.costs.length]), [[undefined, 10, 0], ['smor/a#3', 8, 1], ['smor/a#2', 7, 2]]);
    const md = costReport(commits, '2026-12');
    assert.match(md, /^# Agent cost, 2026-12\n\n2 job commits · \$4\.00 · 0\.50 M tokens · 0\.9 h of agent time\n/);
    assert.match(md, /This is a floor of the bill\. .*research jobs, failed jobs, unmerged PRs and sessions killed at their time limit are not counted\. A commit merged by rebase shows as "\(not merged by a PR\)"\./);
    assert.match(md, /## Per issue\n\n\| issue \| cost \| tokens \| agent time \| jobs \|\n\|---\|---:\|---:\|---:\|---:\|\n\| smor\/a#2 \| \$2\.75 \| 0\.50 M \| 24 min \| 1 \|\n\| smor\/a#3 \| \$1\.25 \| 0\.00 M \| 30 min \| 1 \|\n/);
    assert.match(md, /## Per kind\n\n.*\n.*\n\| docs \| \$2\.75 .*\| 1 \|\n\| code \| \$1\.25 .*\| 1 \|\n/);
    assert.match(md, /## Per model\n\n.*\n.*\n\| opus \| \$3\.75 .*\| 2 \|\n\| sonnet \| \$0\.25 .*\| 1 \|\n/);
    assert.match(md, /## Per merged PR\n\n.*\n.*\n\| #7 \| \$2\.75 .*\n\| #8 \| \$1\.25 .*\n/);
    assert.deepEqual(costCommits(r.root, '2026-10'), []);
  });
});
