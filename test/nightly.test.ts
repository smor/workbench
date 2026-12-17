import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { failedSteps, nightly, suiteOf, summarise } from '../src/nightly.ts';
import { notifier } from '../src/notify.ts';
import { repo } from './helpers.ts';

// a suite that writes a vitest-style JSON report: one file green, one red when docs/a.md says "red"
const SUITE = `node -e 'const fs=require("fs");const red=fs.readFileSync("docs/a.md","utf8").includes("red");const t=Date.now();fs.writeFileSync(process.argv[1],JSON.stringify({testResults:[{name:process.cwd()+"/test/a.test.ts",status:"passed",startTime:t,endTime:t+2000,assertionResults:[{fullName:"a works",status:"passed"}]},{name:process.cwd()+"/test/b.test.ts",status:red?"failed":"passed",startTime:t,endTime:t+5000,assertionResults:[{fullName:"b works",status:red?"failed":"passed"}]}]}));console.log("forks", process.env.WB_FORKS);process.exit(red?1:0)' {report}`;

describe('wb nightly', () => {
  it('green: the suite runs in its own worktree on main\'s tip, reported, nothing sent', async () => {
    const { root, cfg } = repo({ gate: { suite: SUITE } });
    const sent: string[] = [];
    const code = await nightly(cfg(), { forks: 3, log: () => {}, send: async (t) => { sent.push(t); } });
    assert.equal(code, 0);
    const md = readFileSync(join(root, '.cache/workbench/nightly/latest.md'), 'utf8');
    assert.match(md, /^# Nightly green: main [0-9a-f]{7}\n\n.* · 2 test files · 3 forks · /);
    assert.match(md, /## Slowest files\n\n- 5 s test\/b\.test\.ts\n- 2 s test\/a\.test\.ts/);
    assert.deepEqual(sent, []);
    assert.ok(existsSync(join(root, '.claude/nightly/.git')));
    const h = JSON.parse(readFileSync(join(root, '.cache/workbench/nightly/history.jsonl'), 'utf8').trim()) as Record<string, unknown>;
    assert.deepEqual([h.green, h.files, h.tests, h.failures, h.redTests, h.report], [true, 2, 2, 0, [], '.cache/workbench/nightly/latest.md']);
  });
  it('red: the red tests listed, the owner told; the worktree is reset to the new tip the next night', async () => {
    const { root, git, put, cfg } = repo({ gate: { suite: SUITE }, name: 'x' });
    await nightly(cfg(), { log: () => {}, send: async () => {} });
    put('docs/a.md', 'red\n'); git('commit', '-qam', 'break it');
    const sent: string[] = [];
    assert.equal(await nightly(cfg(), { log: () => {}, send: async (t, b) => { sent.push(`${t} | ${b}`); } }), 1);
    assert.match(readFileSync(join(root, '.cache/workbench/nightly/latest.md'), 'utf8'), /## Red\n\n- test\/b\.test\.ts > b works\n/);
    assert.match(sent[0]!, /^x nightly RED on [0-9a-f]{7} \| 1 file\(s\): test\/b\.test\.ts$/);
    const last = JSON.parse(readFileSync(join(root, '.cache/workbench/nightly/history.jsonl'), 'utf8').trim().split('\n').at(-1)!) as Record<string, unknown>;
    assert.deepEqual([last.green, last.tests, last.failures, last.redTests], [false, 2, 1, ['test/b.test.ts > b works']]);
  });
  it('a run that fails before the suite is red too, reported and told', async () => {
    const { root, cfg } = repo({ gate: { suite: SUITE } });
    const sent: string[] = [];
    assert.equal(await nightly(cfg(), { ref: 'no-such-ref', log: () => {}, send: async (t) => { sent.push(t); } }), 1);
    assert.match(readFileSync(join(root, '.cache/workbench/nightly/latest.md'), 'utf8'), /^# Nightly RED: no-such-ref \(the run itself failed\)/);
    assert.match(sent[0]!, /RED on no-such-ref: the run failed/);
    const h = JSON.parse(readFileSync(join(root, '.cache/workbench/nightly/history.jsonl'), 'utf8').trim()) as Record<string, unknown>;
    assert.deepEqual([h.green, h.tip, h.tests, h.failures], [false, null, null, null]);
    const { cfg: c2 } = repo();
    assert.equal(await nightly(c2(), { log: () => {}, send: async () => {} }), 1); // no gate.suite
  });
  it('red with no red test (a file that failed to load): the red files are the failures, never 0', async () => {
    const crash = `node -e 'require("fs").writeFileSync(process.argv[1],JSON.stringify({testResults:[{name:process.cwd()+"/test/c.test.ts",status:"failed",startTime:0,endTime:0,assertionResults:[]}]}));process.exit(1)' {report}`;
    const { root, cfg } = repo({ gate: { suite: crash } });
    assert.equal(await nightly(cfg(), { log: () => {}, send: async () => {} }), 1);
    const h = JSON.parse(readFileSync(join(root, '.cache/workbench/nightly/history.jsonl'), 'utf8').trim()) as Record<string, unknown>;
    assert.deepEqual([h.green, h.tests, h.failures, h.red], [false, 0, 1, ['test/c.test.ts']]);
  });
  // nurbs-ts's gate:full, night of 2026-12-14: one red test in the report, four failed steps in the log (#11)
  const STEPS = `node -e 'require("fs").writeFileSync(process.argv[1],JSON.stringify({testResults:[{name:process.cwd()+"/test/b.test.ts",status:"failed",startTime:0,endTime:0,assertionResults:[{fullName:"b works",status:"failed"}]}]}));console.log("coverage: test/screens.cjs failed");console.log("gate:full: FAILED: typecheck, audit:tools, every test, coverage (not run: apps); report .cache/r.json");console.log("wb-summary: gate:full (failed: typecheck, audit:tools, every test, coverage)");process.exit(1)' {report}`;
  it('a suite that fails a test and other steps: latest.md and the history name every failed step, then the red test', async () => {
    const { root, cfg } = repo({ gate: { suite: STEPS }, name: 'x' });
    const sent: string[] = [];
    assert.equal(await nightly(cfg(), { log: () => {}, send: async (t, b) => { sent.push(`${t} | ${b}`); } }), 1);
    const md = readFileSync(join(root, '.cache/workbench/nightly/latest.md'), 'utf8');
    assert.match(md, /## Failed steps\n\n- typecheck\n- audit:tools\n- every test\n- coverage\n\n## Red\n\n- test\/b\.test\.ts > b works\n/);
    assert.doesNotMatch(md, /No test failed/);
    const h = JSON.parse(readFileSync(join(root, '.cache/workbench/nightly/history.jsonl'), 'utf8').trim()) as Record<string, unknown>;
    assert.deepEqual([h.failedSteps, h.redTests], [['typecheck', 'audit:tools', 'every test', 'coverage'], ['test/b.test.ts > b works']]);
    assert.match(sent[0]!, /\| failed: typecheck, audit:tools, every test, coverage; 1 red file\(s\)$/);
  });
  it('a suite that exits non-zero with a clean report: latest.md says no test failed, names the step and quotes the log', async () => {
    const clean = `node -e 'require("fs").writeFileSync(process.argv[1],JSON.stringify({testResults:[{name:process.cwd()+"/test/a.test.ts",status:"passed",startTime:0,endTime:0,assertionResults:[{fullName:"a works",status:"passed"}]}]}));console.log("audit:tools: 2 tools missing");console.log("gate:full: FAILED: audit:tools; report r.json");process.exit(1)' {report}`;
    const { root, cfg } = repo({ gate: { suite: clean } });
    assert.equal(await nightly(cfg(), { log: () => {}, send: async () => {} }), 1);
    const md = readFileSync(join(root, '.cache/workbench/nightly/latest.md'), 'utf8');
    assert.match(md, /## Failed steps\n\n- audit:tools\n\nNo test failed in the report, but the suite exited 1\.\n\n## The end of the log\n\n```\naudit:tools: 2 tools missing\ngate:full: FAILED: audit:tools; report r\.json\n```/);
    const h = JSON.parse(readFileSync(join(root, '.cache/workbench/nightly/history.jsonl'), 'utf8').trim()) as Record<string, unknown>;
    assert.deepEqual([h.green, h.failedSteps, h.failures], [false, ['audit:tools'], null]);
  });
  it('failedSteps: the wb-summary line first, else the FAILED line, the last one of either; none: empty', () => {
    assert.deepEqual(failedSteps('wb-summary: gate:full (failed: a, b)\n'), ['a', 'b']);
    assert.deepEqual(failedSteps('gate:full: FAILED: x (not run: y); report r\nother\n'), ['x']);
    assert.deepEqual(failedSteps('gate:full: FAILED: old\ngate:full: FAILED: new, newer\n'), ['new', 'newer']);
    assert.deepEqual(failedSteps('wb-summary: gate:full (every check and test, apps, coverage)\n1 failing\n'), []);
  });
  it('a suite without a JSON report: the end of its log in latest.md', async () => {
    const { root, cfg } = repo({ gate: { suite: 'echo boom; exit 2' } });
    assert.equal(await nightly(cfg(), { log: () => {}, send: async () => {} }), 2);
    assert.match(readFileSync(join(root, '.cache/workbench/nightly/latest.md'), 'utf8'), /## The end of the log\n\n```\nboom\n```/);
  });
});

describe('mocha reports', () => {
  it('mocha --reporter json is read like a vitest report: red tests, a failing hook, durations per file', () => {
    const m = {
      stats: {},
      tests: [
        { fullTitle: 'curve evaluates', file: '/w/test/curve.js', duration: 1200, err: {} },
        { fullTitle: 'surface splits', file: '/w/test/surface.js', duration: 3000, err: { message: 'expected 2' } },
        { fullTitle: 'surface trims', file: '/w/test/surface.js', duration: 500, err: {} },
      ],
      failures: [
        { fullTitle: 'surface splits', file: '/w/test/surface.js' },
        { fullTitle: '"before all" hook in "mesh"', file: '/w/test/mesh.js' },
      ],
    };
    const s = summarise(suiteOf(m)!, '/w');
    assert.equal(s.files, 3);
    assert.equal(s.tests, 4); // 3 tests and the failing hook
    assert.deepEqual(s.redFiles, ['test/mesh.js', 'test/surface.js']);
    assert.deepEqual(s.redTests, ['test/surface.js > surface splits', 'test/mesh.js > "before all" hook in "mesh"']);
    assert.deepEqual(s.slowest[0], { file: 'test/surface.js', s: 4 });
    assert.equal(suiteOf({ nothing: true }), undefined);
  });
});

describe('notify', () => {
  it('posts to the ntfy topic when one is set; nothing otherwise', async () => {
    const calls: [string, RequestInit][] = [];
    const post = (async (u: string, i: RequestInit) => { calls.push([u, i]); return new Response(); }) as unknown as typeof fetch;
    await notifier({ notify: { ntfy: 'https://ntfy.example/t' } }, { platform: 'linux', post })('507 nightly RED', '2 files');
    assert.deepEqual(calls.map(([u, i]) => [u, i.method, (i.headers as Record<string, string>).Title, i.body]), [['https://ntfy.example/t', 'POST', '507 nightly RED', '2 files']]);
    await notifier({ notify: {} }, { platform: 'linux', post })('x', 'y');
    assert.equal(calls.length, 1);
  });
});
