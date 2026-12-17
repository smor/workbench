/**
 * `wb nightly [--ref main] [--forks n] [--no-notify]`: the full suite on main's tip, once a night, as the safety net
 * behind the per-commit gate. `wb commit` runs only the tests a change can reach; two lanes green on their own can still
 * break together, and only the whole suite sees that. Schedule it with workbench.json's `night`
 * (`{ "job": "nightly", "at": "03:30" }`) and `wb schedule --install`.
 *
 * 1. A detached full worktree (`nightly.worktree`, made once, reset each night: never sparse, unlike a lane), marked
 *    with the main checkout, its outside links linked, then `lanes.setup`.
 * 2. `gate.suite` there, under one governor slot (a lane may still be working), `{forks}` filled with half the cores
 *    and `{report}` with a path for a JSON report (vitest's or jest's `--reporter=json --outputFile={report}`).
 * 3. The report in the main checkout (`nightly.reports`): the JSON, `latest.md` (the tip, the time, the suite's failed
 *    steps, red files and tests, the 10 slowest files) and one line in `history.jsonl`.
 * 4. Red, or a run that failed before the suite: a notification (notify.ts). Green: silent.
 *
 * Ported from 507's nightly.ts.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import type { Config } from './config.ts';
import { ensureExcluded, fill, gitIn, gitOrThrow, sh } from './git.ts';
import { excluded, MARK } from './lanes.ts';
import { linkOutside } from './links.ts';
import { notifier, type Send } from './notify.ts';

type Cfg = Pick<Config, 'root' | 'name' | 'main' | 'gate' | 'lanes' | 'land' | 'nightly' | 'notify'>;

/** the nightly worktree, detached at `ref`, clean, linked, set up */
export function prepareNightly(cfg: Cfg, ref: string, log: (s: string) => void = console.log): string {
  const p = resolve(cfg.root, cfg.nightly.worktree);
  ensureExcluded(cfg.root, excluded(cfg));
  if (!existsSync(join(p, '.git'))) {
    mkdirSync(dirname(p), { recursive: true });
    gitOrThrow(cfg.root)('worktree', 'add', '--detach', p, ref);
    log(`nightly: worktree made at ${relative(cfg.root, p)}`);
  } else {
    const git = gitOrThrow(p);
    if (gitIn(p)('config', '--get', 'core.sparseCheckout').stdout.trim() === 'true') git('sparse-checkout', 'disable');
    git('checkout', '-q', '--detach', ref);
    git('reset', '-q', '--hard', ref);
    git('clean', '-fdq');
  }
  mkdirSync(join(p, '.cache'), { recursive: true });
  writeFileSync(join(p, MARK), JSON.stringify({ nightly: true, main: cfg.root }));
  for (const l of linkOutside(cfg.root, p)) log(`nightly: linked ${relative(cfg.root, l)}`);
  if (cfg.lanes.setup) {
    const r = sh(cfg.lanes.setup, p);
    if (r.status !== 0) throw new Error(`${cfg.lanes.setup} failed in the nightly worktree:\n${r.output.trim().split('\n').slice(-15).join('\n')}`);
  }
  return p;
}

/** a JSON report as vitest and jest write it (mocha's is converted by fromMocha) */
export type SuiteJson = { testResults: { name: string; status: string; startTime: number; endTime: number; assertionResults: { fullName: string; status: string }[] }[] };

/** a JSON report as mocha writes it (`--reporter json`) */
export type MochaJson = { stats?: unknown; tests: { fullTitle: string; file?: string; duration?: number; err?: { message?: string } }[]; failures?: { fullTitle: string; file?: string }[] };

/** mocha's report in the vitest/jest shape: one entry per file, its tests' durations summed */
export function fromMocha(m: MochaJson): SuiteJson {
  const files = new Map<string, SuiteJson['testResults'][number]>();
  const failed = new Set((m.failures ?? []).map((f) => `${f.file ?? '?'}\0${f.fullTitle}`));
  for (const t of m.tests) {
    const name = t.file ?? '?';
    const f = files.get(name) ?? { name, status: 'passed', startTime: 0, endTime: 0, assertionResults: [] };
    const bad = failed.has(`${name}\0${t.fullTitle}`) || (t.err !== undefined && Object.keys(t.err).length > 0);
    f.assertionResults.push({ fullName: t.fullTitle, status: bad ? 'failed' : 'passed' });
    if (bad) f.status = 'failed';
    f.endTime += t.duration ?? 0;
    files.set(name, f);
  }
  // a failure with no test of its own (a before-all hook, a file that does not load)
  for (const x of m.failures ?? []) if (!m.tests.some((t) => t.fullTitle === x.fullTitle && (t.file ?? '?') === (x.file ?? '?'))) {
    const name = x.file ?? '?';
    const f = files.get(name) ?? { name, status: 'failed', startTime: 0, endTime: 0, assertionResults: [] };
    f.status = 'failed'; f.assertionResults.push({ fullName: x.fullTitle, status: 'failed' }); files.set(name, f);
  }
  return { testResults: [...files.values()] };
}

/** either report shape, or undefined */
export function suiteOf(raw: unknown): SuiteJson | undefined {
  const j = raw as Partial<SuiteJson & MochaJson>;
  if (Array.isArray(j?.testResults)) return j as SuiteJson;
  if (Array.isArray(j?.tests)) return fromMocha(j as MochaJson);
  return undefined;
}

export function summarise(j: SuiteJson, wt: string): { redFiles: string[]; redTests: string[]; slowest: { file: string; s: number }[]; files: number; tests: number } {
  // a runner reports real paths: /private/var/… on macOS when the worktree was named through /var/…
  let real = wt;
  try { real = realpathSync(wt); } catch { /* gone: the names as given */ }
  const rel = (f: string) => relative(f.startsWith(`${real}/`) ? real : wt, f);
  const redFiles = j.testResults.filter((t) => t.status === 'failed').map((t) => rel(t.name)).sort();
  const redTests = j.testResults.flatMap((t) => t.assertionResults.filter((a) => a.status === 'failed').map((a) => `${rel(t.name)} > ${a.fullName}`));
  const slowest = j.testResults.map((t) => ({ file: rel(t.name), s: Math.round((t.endTime - t.startTime) / 1000) })).sort((a, b) => b.s - a.s).slice(0, 10);
  const tests = j.testResults.reduce((n, t) => n + t.assertionResults.length, 0);
  return { redFiles, redTests, slowest, files: j.testResults.length, tests };
}

/**
 * The steps a suite says it failed (#11): a suite made of several steps (nurbs-ts's gate:full: typecheck, audits, the
 * tests, coverage) fails some that the JSON report of tests never sees. Read from its summary line
 * `wb-summary: <gate> (failed: a, b)` (the shared form, gate.ts), else from `<gate>: FAILED: a, b[ (not run: …)][; …]`.
 * Empty when the suite prints neither.
 */
export function failedSteps(output: string): string[] {
  const list = (x: string) => x.split(',').map((t) => t.trim()).filter(Boolean);
  const summary = [...output.matchAll(/^wb-summary: \S+ \(failed: (.+)\)\s*$/gm)].at(-1)?.[1];
  if (summary) return list(summary);
  const own = [...output.matchAll(/^[\w:.-]+: FAILED: (.+?)(?: \(not run: [^)]*\))?(?:;.*)?\s*$/gm)].at(-1)?.[1];
  return own ? list(own) : [];
}

export type NightlyOptions = { ref?: string; forks?: number; notify?: boolean; log?: (s: string) => void; send?: Send };

/**
 * The night's run. A failure before or around the suite (the worktree, the setup after a new dependency, a missing
 * ref, no gate.suite) is red too: reported and notified like red tests, never a silent crash in the scheduler's log.
 */
export async function nightly(cfg: Cfg, o: NightlyOptions = {}): Promise<number> {
  const log = o.log ?? console.log, ref = o.ref ?? cfg.main;
  const dir = resolve(cfg.root, cfg.nightly.reports);
  const send = o.send ?? notifier(cfg);
  try {
    return await run(cfg, o, ref, dir, log, send);
  } catch (e) {
    const msg = (e instanceof Error ? e.message : String(e)).split('\n').slice(0, 20).join('\n');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'latest.md'), [`# Nightly RED: ${ref} (the run itself failed)`, '', new Date().toISOString(), '', '```', msg, '```', ''].join('\n'));
    appendFileSync(join(dir, 'history.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), ref, tip: null, green: false, minutes: null, files: null, red: null, tests: null, failures: null, redTests: null, error: msg.split('\n')[0] })}\n`);
    log(`nightly: RED, the run failed: ${msg.split('\n')[0]} · ${relative(cfg.root, join(dir, 'latest.md'))}`);
    if (o.notify !== false) await send(`${cfg.name} nightly RED on ${ref}: the run failed`, msg.split('\n')[0]!.slice(0, 200));
    return 1;
  }
}

async function run(cfg: Cfg, o: NightlyOptions, ref: string, dir: string, log: (s: string) => void, send: Send): Promise<number> {
  if (!cfg.gate.suite) throw new Error('workbench.json has no gate.suite: nothing to run');
  const tip = gitOrThrow(cfg.root)('rev-parse', '--short', ref);
  const wt = prepareNightly(cfg, ref, log);
  mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').replace(/-\d{3}Z$/, 'Z');
  const json = join(dir, `${stamp}.json`);
  const forks = o.forks ?? Math.max(2, Math.floor(availableParallelism() / 2));
  log(`nightly: the full suite on ${ref} ${tip}, ${forks} forks`);
  const t0 = Date.now();
  const r = sh(fill(cfg.gate.suite, { forks: String(forks), report: json, main: cfg.root }), wt, { ...process.env, WB_FORKS: String(forks), FORKS_507: String(forks) });
  writeFileSync(join(dir, `${stamp}.log`), r.output);
  const minutes = (Date.now() - t0) / 60000;
  const status = r.status ?? 1, green = status === 0;
  let s: ReturnType<typeof summarise> | undefined;
  try { const j = existsSync(json) ? suiteOf(JSON.parse(readFileSync(json, 'utf8'))) : undefined; if (j) s = summarise(j, wt); } catch { /* not a vitest, jest or mocha report */ }
  const steps = green ? [] : failedSteps(r.output);
  const noRedTest = !green && (!s || s.redFiles.length === 0);
  const md = [
    `# Nightly ${green ? 'green' : 'RED'}: ${ref} ${tip}`, '',
    `${new Date().toISOString()} · ${minutes.toFixed(1)} min · ${s?.files ?? '?'} test files · ${forks} forks · log ${relative(cfg.root, join(dir, `${stamp}.log`))}`, '',
    ...(steps.length ? ['## Failed steps', '', ...steps.map((x) => `- ${x}`), ''] : []),
    ...(s && s.redFiles.length ? ['## Red', '', ...s.redTests.map((t) => `- ${t}`), ...s.redFiles.filter((f) => !s.redTests.some((t) => t.startsWith(`${f} >`))).map((f) => `- ${f} (the file itself failed)`), ''] : []),
    ...(noRedTest ? [...(s ? [`No test failed in the report, but the suite exited ${status}${steps.length ? '' : ' without naming a failed step'}.`, ''] : []), '## The end of the log', '', '```', ...r.output.trim().split('\n').slice(-30), '```', ''] : []),
    ...(s ? ['## Slowest files', '', ...s.slowest.map((x) => `- ${x.s} s ${x.file}`), ''] : []),
  ].join('\n');
  writeFileSync(join(dir, 'latest.md'), md);
  appendFileSync(join(dir, 'history.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), ref, tip, green, minutes: Number(minutes.toFixed(1)), files: s?.files ?? null, red: s?.redFiles ?? null, tests: s?.tests ?? null, failures: !s ? null : s.redTests.length || (green ? 0 : s.redFiles.length || null), redTests: s ? s.redTests.slice(0, 50) : null, failedSteps: green ? [] : steps, report: relative(cfg.root, join(dir, 'latest.md')) })}\n`);
  log(`nightly: ${green ? 'green' : `RED${s ? ` (${s.redFiles.length} files)` : ''}`} in ${minutes.toFixed(1)} min · ${relative(cfg.root, join(dir, 'latest.md'))}`);
  if (!green && o.notify !== false) await send(`${cfg.name} nightly RED on ${tip}`, steps.length ? `failed: ${steps.join(', ')}${s?.redFiles.length ? `; ${s.redFiles.length} red file(s)` : ''}`.slice(0, 200) : s?.redFiles.length ? `${s.redFiles.length} file(s): ${s.redFiles.slice(0, 3).join(', ')}` : r.output.trim().split('\n').at(-1)?.slice(0, 200) ?? 'see the log');
  return status;
}
