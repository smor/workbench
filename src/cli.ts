/**
 * `wb <command>`: the workbench CLI (README.md). Every command reads the workbench.json of the repo it runs in.
 *
 *   wb load                          slots in use on this machine (every repo), free disk and memory
 *   wb run [--heavy] [--label L] -- <cmd…>   run a command, under a heavy slot when --heavy or governor.heavy says so
 *   wb clean [--dry]                 sweep the leftovers workbench.json's `clean` lists
 *   wb schedule [<job>] [--print|--install|--remove] [--at HH:MM]   the night jobs (launchd or systemd)
 *   wb config                        the config in effect, as JSON
 */
import { spawn } from 'node:child_process';
import { constants } from 'node:os';
import { clean, freeBytes, gb } from './clean.ts';
import { loadConfig, type Config, type NightJob } from './config.ts';
import { holders, isHeavy, memoryFree, withSlot } from './governor.ts';
import { install, platformOf, remove, render } from './schedule.ts';

const USAGE = `usage: wb <load|run|clean|schedule|config> …
  wb load
  wb run [--heavy] [--label L] -- <cmd…>
  wb clean [--dry]
  wb schedule [<job>] [--print|--install|--remove] [--at HH:MM]
  wb config`;

/** flags before `--` (`--x` → true, `--x v` → v when x takes a value), positionals, and everything after `--` */
export function parse(argv: string[], valued: string[] = []): { flags: Record<string, string | true>; pos: string[]; rest: string[] } {
  const flags: Record<string, string | true> = {}, pos: string[] = [];
  const dd = argv.indexOf('--');
  const head = dd < 0 ? argv : argv.slice(0, dd), rest = dd < 0 ? [] : argv.slice(dd + 1);
  for (let i = 0; i < head.length; i++) {
    const a = head[i]!;
    if (!a.startsWith('--')) { pos.push(a); continue; }
    const [k, v] = a.slice(2).split('=', 2) as [string, string | undefined];
    if (v !== undefined) flags[k] = v;
    else if (valued.includes(k) && i + 1 < head.length) flags[k] = head[++i]!;
    else flags[k] = true;
  }
  return { flags, pos, rest };
}

/** a child with our stdio; its exit code is ours (killed by a signal: 128 + the signal's number, as a shell says) */
function exec(argv: string[], cwd: string): Promise<number> {
  return new Promise((done) => {
    const c = spawn(argv[0]!, argv.slice(1), { cwd, stdio: 'inherit', env: process.env });
    c.on('error', (e) => { console.error(`wb run: ${e.message}`); done(127); });
    c.on('exit', (code, sig) => done(code ?? (sig ? 128 + (constants.signals[sig] ?? 0) : 1)));
  });
}

function jobsOf(cfg: Config, name: string | undefined, at: string | undefined): NightJob[] {
  const all = name ? cfg.night.filter((j) => j.job === name) : cfg.night;
  if (name && !all.length) throw new Error(`no night job "${name}" in ${cfg.file ?? 'workbench.json'} (jobs: ${cfg.night.map((j) => j.job).join(', ') || 'none'})`);
  return all.map((j) => (at ? { ...j, at } : j));
}

export async function main(argv: string[], cwd = process.cwd()): Promise<number> {
  const [cmd, ...args] = argv;
  if (!cmd || cmd === 'help' || cmd === '--help') { console.log(USAGE); return cmd ? 0 : 2; }
  const cfg = loadConfig(cwd);
  switch (cmd) {
    case 'config':
      console.log(JSON.stringify(cfg, null, 2));
      return 0;
    case 'load': {
      const h = holders(cfg.governor.dir);
      console.log(`disk ${gb(freeBytes(cfg.root))} free · memory ${memoryFree() ?? '?'}% free · slots ${h.length}/${cfg.governor.slots} busy (${cfg.governor.dir})`);
      for (const x of h) console.log(`  ${x.slot}  ${x.repo ?? '?'}  pid ${x.pid}  since ${x.since.slice(11, 19)}  ${x.label}  (${x.cwd})`);
      return 0;
    }
    case 'run': {
      const { flags, rest } = parse(args, ['label']);
      if (!rest.length) { console.error('usage: wb run [--heavy] [--label L] -- <cmd…>'); return 2; }
      const label = typeof flags.label === 'string' ? flags.label : rest.join(' ').slice(0, 80);
      if (flags.heavy || isHeavy(cfg, rest)) return withSlot(cfg, label, () => exec(rest, cwd));
      return exec(rest, cwd);
    }
    case 'clean': {
      const { flags } = parse(args);
      if (!cfg.clean.length) { console.log(`nothing to sweep: no clean rules in ${cfg.file ?? 'workbench.json (none found)'}`); return 0; }
      const swept = clean({ root: cfg.root, rules: cfg.clean, dry: !!flags.dry });
      for (const s of swept) console.log(`${flags.dry ? 'would remove' : 'removed'} ${s.path}  ${gb(s.bytes)}  (${s.why})`);
      console.log(`${swept.length} item(s), ${gb(swept.reduce((a, s) => a + s.bytes, 0))}${flags.dry ? ' (dry run)' : ''} · ${gb(freeBytes(cfg.root))} free`);
      return 0;
    }
    case 'schedule': {
      const { flags, pos } = parse(args, ['at']);
      const jobs = jobsOf(cfg, pos[0], typeof flags.at === 'string' ? flags.at : undefined);
      if (!jobs.length) { console.log(`no night jobs in ${cfg.file ?? 'workbench.json (none found)'}`); return 0; }
      if (flags.install) { for (const j of jobs) install(cfg, j); return 0; }
      if (flags.remove) { for (const j of jobs) remove(cfg, j); return 0; }
      if (flags.print) { for (const j of jobs) for (const [f, text] of Object.entries(render(cfg, j))) console.log(`# ${f}\n${text}`); return 0; }
      for (const j of jobs) console.log(`${j.job.padEnd(12)} ${j.at}  ${j.run ?? `wb ${j.job}`}  (${platformOf() ?? 'no scheduler here'}; --print, --install or --remove)`);
      return 0;
    }
    default:
      console.error(USAGE);
      return 2;
  }
}
