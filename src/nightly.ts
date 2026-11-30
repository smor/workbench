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
 * 3. The report in the main checkout (`nightly.reports`): the JSON, `latest.md` (the tip, the time, red files and
 *    tests, the 10 slowest files) and one line in `history.jsonl`.
 * 4. Red, or a run that failed before the suite: a notification (notify.ts). Green: silent.
 *
 * Ported from 507's nightly.ts.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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

/** a JSON report as vitest and jest write it */
export type SuiteJson = { testResults: { name: string; status: string; startTime: number; endTime: number; assertionResults: { fullName: string; status: string }[] }[] };

export function summarise(j: SuiteJson, wt: string): { redFiles: string[]; redTests: string[]; slowest: { file: string; s: number }[]; files: number } {
  const rel = (f: string) => relative(wt, f);
  const redFiles = j.testResults.filter((t) => t.status === 'failed').map((t) => rel(t.name)).sort();
  const redTests = j.testResults.flatMap((t) => t.assertionResults.filter((a) => a.status === 'failed').map((a) => `${rel(t.name)} > ${a.fullName}`));
  const slowest = j.testResults.map((t) => ({ file: rel(t.name), s: Math.round((t.endTime - t.startTime) / 1000) })).sort((a, b) => b.s - a.s).slice(0, 10);
  return { redFiles, redTests, slowest, files: j.testResults.length };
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
    appendFileSync(join(dir, 'history.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), ref, tip: null, green: false, minutes: null, files: null, red: null, error: msg.split('\n')[0] })}\n`);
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
  try { if (existsSync(json)) s = summarise(JSON.parse(readFileSync(json, 'utf8')) as SuiteJson, wt); } catch { /* not a vitest/jest report */ }
  const md = [
    `# Nightly ${green ? 'green' : 'RED'}: ${ref} ${tip}`, '',
    `${new Date().toISOString()} · ${minutes.toFixed(1)} min · ${s?.files ?? '?'} test files · ${forks} forks · log ${relative(cfg.root, join(dir, `${stamp}.log`))}`, '',
    ...(s && s.redFiles.length ? ['## Red', '', ...s.redTests.map((t) => `- ${t}`), ...s.redFiles.filter((f) => !s.redTests.some((t) => t.startsWith(`${f} >`))).map((f) => `- ${f} (the file itself failed)`), ''] : []),
    ...(!s && !green ? ['## The end of the log', '', '```', ...r.output.trim().split('\n').slice(-30), '```', ''] : []),
    ...(s ? ['## Slowest files', '', ...s.slowest.map((x) => `- ${x.s} s ${x.file}`), ''] : []),
  ].join('\n');
  writeFileSync(join(dir, 'latest.md'), md);
  appendFileSync(join(dir, 'history.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), ref, tip, green, minutes: Number(minutes.toFixed(1)), files: s?.files ?? null, red: s?.redFiles ?? null })}\n`);
  log(`nightly: ${green ? 'green' : `RED${s ? ` (${s.redFiles.length} files)` : ''}`} in ${minutes.toFixed(1)} min · ${relative(cfg.root, join(dir, 'latest.md'))}`);
  if (!green && o.notify !== false) await send(`${cfg.name} nightly RED on ${tip}`, s?.redFiles.length ? `${s.redFiles.length} file(s): ${s.redFiles.slice(0, 3).join(', ')}` : r.output.trim().split('\n').at(-1)?.slice(0, 200) ?? 'see the log');
  return status;
}
