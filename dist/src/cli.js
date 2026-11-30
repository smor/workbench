/**
 * `wb <command>`: the workbench CLI (README.md). Every command reads the workbench.json of the repo it runs in.
 *
 *   wb load                          slots in use on this machine (every repo), free disk and memory
 *   wb run [--heavy] [--label L] -- <cmd…>   run a command, under a heavy slot when --heavy or governor.heavy says so
 *   wb clean [--dry]                 sweep the leftovers workbench.json's `clean` lists
 *   wb schedule [<job>] [--print|--install|--remove] [--at HH:MM]   the night jobs (launchd or systemd)
 *   wb config                        the config in effect, as JSON
 *   wb lane <n> [--reset|--remove]   create lane n (or reset it to main, or remove it)
 *   wb commit <key> [--title T] [--body B] [--trailer 'K: v']… [--staged] [--onto B] [--no-rebase] [--dry] [--retest]
 *   wb land [--branches 'lane-*'] [--untested]
 */
import { spawn } from 'node:child_process';
import { constants } from 'node:os';
import { clean, freeBytes, gb } from "./clean.js";
import { loadConfig } from "./config.js";
import { holders, isHeavy, memoryFree, withSlot } from "./governor.js";
import { install, platformOf, remove, render } from "./schedule.js";
import { commitJob, retestJob } from "./commit.js";
import { landOnce } from "./land.js";
import { createLane, laneBranch, prepareLane, removeLane } from "./lanes.js";
const USAGE = `usage: wb <load|run|clean|schedule|config> …
  wb load
  wb run [--heavy] [--label L] -- <cmd…>
  wb clean [--dry]
  wb schedule [<job>] [--print|--install|--remove] [--at HH:MM]
  wb config
  wb lane <n> [--reset|--remove]
  wb commit <key> [--title T] [--body B] [--trailer 'K: v']… [--staged] [--onto B] [--no-rebase] [--dry] [--retest]
  wb land [--branches 'lane-*'] [--untested]`;
/**
 * flags before `--` (`--x` → true, `--x v` → v when x takes a value; a flag given twice keeps each value in `many`),
 * positionals, and everything after `--`
 */
export function parse(argv, valued = []) {
    const flags = {}, pos = [], many = {};
    const dd = argv.indexOf('--');
    const head = dd < 0 ? argv : argv.slice(0, dd), rest = dd < 0 ? [] : argv.slice(dd + 1);
    for (let i = 0; i < head.length; i++) {
        const a = head[i];
        if (!a.startsWith('--')) {
            pos.push(a);
            continue;
        }
        const [k, v] = a.slice(2).split('=', 2);
        const val = v !== undefined ? v : valued.includes(k) && i + 1 < head.length ? head[++i] : true;
        flags[k] = val;
        if (typeof val === 'string')
            (many[k] ??= []).push(val);
    }
    return { flags, pos, rest, many };
}
/** a child with our stdio; its exit code is ours (killed by a signal: 128 + the signal's number, as a shell says) */
function exec(argv, cwd) {
    return new Promise((done) => {
        const c = spawn(argv[0], argv.slice(1), { cwd, stdio: 'inherit', env: process.env });
        c.on('error', (e) => { console.error(`wb run: ${e.message}`); done(127); });
        c.on('exit', (code, sig) => done(code ?? (sig ? 128 + (constants.signals[sig] ?? 0) : 1)));
    });
}
function jobsOf(cfg, name, at) {
    const all = name ? cfg.night.filter((j) => j.job === name) : cfg.night;
    if (name && !all.length)
        throw new Error(`no night job "${name}" in ${cfg.file ?? 'workbench.json'} (jobs: ${cfg.night.map((j) => j.job).join(', ') || 'none'})`);
    return all.map((j) => (at ? { ...j, at } : j));
}
export async function main(argv, cwd = process.cwd()) {
    const [cmd, ...args] = argv;
    if (!cmd || cmd === 'help' || cmd === '--help') {
        console.log(USAGE);
        return cmd ? 0 : 2;
    }
    const cfg = loadConfig(cwd);
    switch (cmd) {
        case 'config':
            console.log(JSON.stringify(cfg, null, 2));
            return 0;
        case 'load': {
            const h = holders(cfg.governor.dir);
            console.log(`disk ${gb(freeBytes(cfg.root))} free · memory ${memoryFree() ?? '?'}% free · slots ${h.length}/${cfg.governor.slots} busy (${cfg.governor.dir})`);
            for (const x of h)
                console.log(`  ${x.slot}  ${x.repo ?? '?'}  pid ${x.pid}  since ${x.since.slice(11, 19)}  ${x.label}  (${x.cwd})`);
            return 0;
        }
        case 'run': {
            const { flags, rest } = parse(args, ['label']);
            if (!rest.length) {
                console.error('usage: wb run [--heavy] [--label L] -- <cmd…>');
                return 2;
            }
            const label = typeof flags.label === 'string' ? flags.label : rest.join(' ').slice(0, 80);
            if (flags.heavy || isHeavy(cfg, rest))
                return withSlot(cfg, label, () => exec(rest, cwd));
            return exec(rest, cwd);
        }
        case 'clean': {
            const { flags } = parse(args);
            if (!cfg.clean.length) {
                console.log(`nothing to sweep: no clean rules in ${cfg.file ?? 'workbench.json (none found)'}`);
                return 0;
            }
            const swept = clean({ root: cfg.root, rules: cfg.clean, dry: !!flags.dry });
            for (const s of swept)
                console.log(`${flags.dry ? 'would remove' : 'removed'} ${s.path}  ${gb(s.bytes)}  (${s.why})`);
            console.log(`${swept.length} item(s), ${gb(swept.reduce((a, s) => a + s.bytes, 0))}${flags.dry ? ' (dry run)' : ''} · ${gb(freeBytes(cfg.root))} free`);
            return 0;
        }
        case 'schedule': {
            const { flags, pos } = parse(args, ['at']);
            const jobs = jobsOf(cfg, pos[0], typeof flags.at === 'string' ? flags.at : undefined);
            if (!jobs.length) {
                console.log(`no night jobs in ${cfg.file ?? 'workbench.json (none found)'}`);
                return 0;
            }
            if (flags.install) {
                for (const j of jobs)
                    install(cfg, j);
                return 0;
            }
            if (flags.remove) {
                for (const j of jobs)
                    remove(cfg, j);
                return 0;
            }
            if (flags.print) {
                for (const j of jobs)
                    for (const [f, text] of Object.entries(render(cfg, j)))
                        console.log(`# ${f}\n${text}`);
                return 0;
            }
            for (const j of jobs)
                console.log(`${j.job.padEnd(12)} ${j.at}  ${j.run ?? `wb ${j.job}`}  (${platformOf() ?? 'no scheduler here'}; --print, --install or --remove)`);
            return 0;
        }
        case 'lane': {
            const { flags, pos } = parse(args);
            const n = Number(pos[0]);
            if (!Number.isInteger(n) || n < 1) {
                console.error('usage: wb lane <n> [--reset|--remove]');
                return 2;
            }
            if (flags.remove) {
                const r = removeLane(cfg, n);
                console.log(`lane ${n} removed${r.branchKept ? ` (branch ${laneBranch(cfg, n)} kept: it carries work main lacks)` : ''}`);
                return 0;
            }
            console.log(flags.reset ? prepareLane(cfg, n) : createLane(cfg, n));
            return 0;
        }
        case 'commit': {
            const { flags, pos, many } = parse(args, ['title', 'body', 'trailer', 'onto']);
            const key = pos[0];
            if (!key) {
                console.error('usage: wb commit <key> [--title T] [--body B] [--trailer \'K: v\']… [--staged] [--onto B] [--no-rebase] [--dry] [--retest]');
                return 2;
            }
            const str = (k) => (typeof flags[k] === 'string' ? flags[k] : undefined);
            if (flags.retest) {
                const r = retestJob({ cfg, dir: cwd, key, ...(str('onto') ? { onto: str('onto') } : {}) });
                console.log(r.ok ? `re-tested ${r.sha} (${r.rebase})` : `wb commit --retest: ${r.error}`);
                return r.ok ? 0 : 1;
            }
            const r = commitJob({
                cfg, dir: cwd, key,
                ...(str('title') ? { title: str('title') } : {}), ...(str('body') ? { body: str('body') } : {}), ...(str('onto') ? { onto: str('onto') } : {}),
                trailers: many.trailer ?? [], staged: !!flags.staged, rebase: !flags['no-rebase'], dry: !!flags.dry,
            });
            if (flags.dry) {
                console.log(`would stage: ${r.staged.join(', ') || 'nothing'}${r.left.length ? `
left out: ${r.left.join(', ')}` : ''}

${r.message ?? r.error ?? ''}`);
                return r.ok ? 0 : 1;
            }
            if (!r.ok) {
                console.error(`wb commit: ${r.error}`);
                return 1;
            }
            console.log(`committed ${r.sha}${r.rebase ? ` · ${r.rebase}` : ''}${r.left.length ? ` · left out: ${r.left.join(', ')}` : ''}`);
            return 0;
        }
        case 'land': {
            const { flags } = parse(args, ['branches']);
            const r = landOnce(cfg, { ...(typeof flags.branches === 'string' ? { pattern: flags.branches } : {}), untested: !!flags.untested });
            if (!r.landed.length)
                console.log(`nothing landed${r.waiting.length ? `:\n${r.waiting.map((w) => `  ${w.branch || '-'}: ${w.why}`).join('\n')}` : ''}`);
            return r.conflicts.length || r.failed.length ? 1 : 0;
        }
        default:
            console.error(USAGE);
            return 2;
    }
}
