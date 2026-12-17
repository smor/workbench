/**
 * `wb <command>`: the workbench CLI (README.md). Every command reads the workbench.json of the repo it runs in.
 *
 *   wb load                          slots in use on this machine (every repo), free disk and memory
 *   wb run [--heavy] [--label L] -- <cmd…>   run a command, under a heavy slot when --heavy or governor.heavy says so
 *   wb clean [--dry]                 sweep the leftovers workbench.json's `clean` lists
 *   wb schedule [<job>] [--print|--install|--remove] [--at HH:MM|*:MM|*\/N]   the night jobs (launchd or systemd)
 *   wb config                        the config in effect, as JSON
 *   wb lane <n> [--reset|--remove]   create lane n (or reset it to main, or remove it)
 *   wb commit <key> [--title T] [--body B] [--trailer 'K: v']… [--staged] [--onto B] [--no-rebase] [--dry] [--retest]
 *   wb land [--branches 'lane-*'] [--untested]
 *   wb line …                        the queue of jobs (line.ts: wb line help)
 *   wb tree                          the git tree of this checkout's sources now (a check writes it in check.json)
 *   wb nightly [--ref main] [--forks n] [--no-notify]   the full suite in its own worktree, reported, red notified
 *   wb sentinels [--offline] [--pull] [--hook] | done <id>   work waiting on another repo
 *   wb status [--offline] [--hook] [--strict]   every repo in the manifest: dirty, unpushed, behind, pin drift
 *   wb tower [--dry]                            the control tower project follows the repos' issues (tower/)
 *   wb dispatch [--dry|--take]                  what the Mac takes next: ready-for-agent + go (dispatch/)
 */
import { spawn } from 'node:child_process';
import { constants } from 'node:os';
import { clean, freeBytes, gb } from "./clean.js";
import { loadConfig } from "./config.js";
import { holders, isHeavy, memoryFree, withSlot } from "./governor.js";
import { install, platformOf, remove, render, when } from "./schedule.js";
import { fill, sh } from "./git.js";
import { commitJob, retestJob } from "./commit.js";
import { landOnce } from "./land.js";
import { createLane, laneBranch, lanePath, mainOf, prepareLane, removeLane } from "./lanes.js";
import * as L from "./line.js";
import { nightly } from "./nightly.js";
import { costCommits, costReport } from "./cost.js";
import { check, loadWaiting, markDone, report } from "./sentinels.js";
import { resolve } from 'node:path';
import { describeStatus, status } from "./status.js";
import { tower } from "./tower/index.js";
import { dispatch, dispatchAndDrive } from "./dispatch/index.js";
const USAGE = `usage: wb <load|run|clean|schedule|config> …
  wb load
  wb run [--heavy] [--label L] -- <cmd…>
  wb clean [--dry]
  wb schedule [<job>] [--print|--install|--remove] [--at HH:MM|*:MM|*/N]
  wb config
  wb lane <n> [--reset|--remove]
  wb commit <key> [--title T] [--body B] [--trailer 'K: v']… [--staged] [--onto B] [--no-rebase] [--dry] [--retest]
  wb land [--branches 'lane-*'] [--untested]
  wb line [ls|add|take|built|review|next|park|answer|move|skip|stage|pause|resume|lanes|land] …
  wb tree
  wb nightly [--ref main] [--forks n] [--no-notify]
  wb sentinels [--offline] [--pull] [--hook] | wb sentinels done <id>
  wb status [--offline] [--hook] [--strict]
  wb tower [--dry]
  wb dispatch [--dry|--take]
  wb cost [--month YYYY-MM] [--ref main]      what the agent jobs of one month cost (their Agent-Cost trailers)`;
const LINE_USAGE = `usage:
  wb line [ls]
  wb line add <key…> [--kind k] [--title t] [--note n] [--top]
  wb line take <lane>
  wb line built <key>
  wb line review <key> pass|blocking [--visual] [--note n]
  wb line next
  wb line park <key> --question q
  wb line answer <key> "…"
  wb line move <key> <position> | skip <key> | stage <key> <stage> [--note n]
  wb line pause | resume | lanes <n> | land`;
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
    if (cmd === 'status') {
        // machine-wide: no repo config needed
        const { flags } = parse(args);
        const s = status({ online: !flags.offline });
        const text = describeStatus(s, { hook: !!flags.hook });
        if (text)
            console.log(text);
        return flags.strict && s.some((r) => r.problems.length) ? 1 : 0;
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
                console.log(`${j.job.padEnd(12)} ${when(j.at)}  ${j.run ?? `wb ${j.job}`}  (${platformOf() ?? 'no scheduler here'}; --print, --install or --remove)`);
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
            if (r.pull)
                console.log(`landing PR #${r.pull.number}: ${r.pull.url}`);
            if (!r.landed.length)
                console.log(`nothing landed${r.waiting.length ? `:\n${r.waiting.map((w) => `  ${w.branch || '-'}: ${w.why}`).join('\n')}` : ''}`);
            return r.conflicts.length || r.failed.length ? 1 : 0;
        }
        case 'nightly': {
            const { flags } = parse(args, ['ref', 'forks']);
            const o = { ...(typeof flags.ref === 'string' ? { ref: flags.ref } : {}), ...(typeof flags.forks === 'string' ? { forks: Number(flags.forks) } : {}), notify: !flags['no-notify'] };
            return withSlot(cfg, `nightly ${cfg.name}`, () => nightly(cfg, o));
        }
        case 'cost': {
            const { flags } = parse(args, ['month', 'ref']);
            const month = typeof flags.month === 'string' ? flags.month : new Date().toISOString().slice(0, 7);
            if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
                console.error('wb cost: --month is YYYY-MM');
                return 2;
            }
            console.log(costReport(costCommits(cfg.root, month, typeof flags.ref === 'string' ? flags.ref : cfg.main), month));
            return 0;
        }
        case 'sentinels': {
            const { flags, pos } = parse(args);
            if (!cfg.sentinels.length) {
                if (!flags.hook)
                    console.log(`no sentinels in ${cfg.file ?? 'workbench.json (none found)'}`);
                return 0;
            }
            const files = cfg.sentinels.map((f) => resolve(cfg.root, f));
            if (pos[0] === 'done') {
                const file = files.find((f) => loadWaiting(f).tasks.some((t) => t.id === pos[1]));
                if (!file) {
                    console.error(`no waiting task ${pos[1] ?? '(none given)'}`);
                    return 1;
                }
                markDone(file, pos[1]);
                console.log(`${pos[1]}: done`);
                return 0;
            }
            for (const file of files) {
                const text = report(check({ root: cfg.root, file, online: !flags.offline, pull: !!flags.pull }), { hook: !!flags.hook, name: cfg.name });
                if (text)
                    console.log(text);
            }
            return 0;
        }
        case 'tower': {
            const { flags, pos } = parse(args);
            const odd = [...Object.keys(flags).filter((f) => f !== 'dry').map((f) => `--${f}`), ...pos];
            if (odd.length) {
                console.error(`wb tower: unknown ${odd.join(' ')} (usage: wb tower [--dry])`);
                return 2;
            }
            return tower(cfg, { dry: !!flags.dry });
        }
        case 'dispatch': {
            const { flags, pos } = parse(args);
            const odd = [...Object.keys(flags).filter((f) => f !== 'dry' && f !== 'take').map((f) => `--${f}`), ...pos];
            if (odd.length) {
                console.error(`wb dispatch: unknown ${odd.join(' ')} (usage: wb dispatch [--dry|--take])`);
                return 2;
            }
            return flags.take && !flags.dry ? dispatchAndDrive(cfg, { take: true }) : dispatch(cfg, { dry: !!flags.dry });
        }
        case 'tree':
            console.log(L.worktreeTree(cwd));
            return 0;
        case 'line':
            return line(mainOf(cfg.root) === cfg.root ? cfg : loadConfig(mainOf(cfg.root)), args);
        default:
            console.error(USAGE);
            return 2;
    }
}
/** `wb line …`, run from the main checkout or a lane (the queue is the main checkout's) */
async function line(cfg, args) {
    const { flags, pos } = parse(args, ['kind', 'title', 'note', 'question']);
    const [sub, ...rest] = pos;
    const str = (k) => (typeof flags[k] === 'string' ? flags[k] : undefined);
    if (sub === 'help') {
        console.log(LINE_USAGE);
        return 0;
    }
    if (sub === 'next') {
        const { steps } = await L.next(cfg, { log: (s) => console.error(s) });
        for (const s of steps)
            console.log(JSON.stringify(cfg.line.prompt && s.agent?.role === 'builder' ? { ...s, prompt: cfg.line.prompt } : s));
        return 0;
    }
    let out;
    let after;
    await L.withLineLock(cfg, () => {
        const l = L.loadLine(cfg);
        const job = () => L.jobOf(l, rest[0]);
        switch (sub) {
            case undefined:
            case 'ls': break;
            case 'add': {
                const added = L.addJobs(l, rest.flatMap((a) => a.split(',')).filter(Boolean), { ...(str('kind') ? { kind: str('kind') } : {}), ...(str('title') ? { title: str('title') } : {}), ...(str('note') ? { note: str('note') } : {}), top: !!flags.top });
                out = `added ${added.length}: ${added.map((j) => j.key).join(' ')}`;
                break;
            }
            case 'take': {
                const n = Number(rest[0]);
                const j = L.take(cfg, l, n, (s) => console.error(s));
                const path = lanePath(cfg, n);
                out = j ? JSON.stringify({ key: j.key, kind: j.kind, lane: n, path, ...(j.title ? { title: j.title } : {}), ...(j.note ? { note: j.note } : {}), ...(j.answer ? { answer: j.answer } : {}), builder: { model: L.builderModel(cfg.agents, j.kind), context: 'fresh' }, ...(cfg.line.prompt ? { prompt: cfg.line.prompt } : {}) }) : l.paused ? 'paused' : 'nothing queued';
                if (j && cfg.line.onTake)
                    after = () => { const r = sh(fill(cfg.line.onTake, { key: j.key }), path); if (r.status !== 0)
                        console.error(`line.onTake failed: ${r.output.trim().split('\n').slice(-3).join(' | ')}`); };
                break;
            }
            case 'built': {
                const j = job();
                j.built = new Date().toISOString();
                break;
            }
            case 'review':
                L.review(job(), rest[1] ?? '', { visual: !!flags.visual, ...(str('note') ? { note: str('note') } : {}) });
                break;
            case 'park': {
                const j = job();
                j.question = str('question') ?? rest.slice(1).join(' ');
                L.setStage(j, 'parked', j.question);
                break;
            }
            case 'answer':
                L.answer(l, job(), rest.slice(1).join(' '));
                break;
            case 'move':
                L.move(l, job(), Number(rest[1] ?? 1));
                break;
            case 'skip':
                L.setStage(job(), 'skipped');
                break;
            case 'stage': {
                const st = rest[1];
                if (!L.STAGES.includes(st))
                    throw new Error(`stage: one of ${L.STAGES.join(', ')}`);
                L.setStage(job(), st, str('note'));
                break;
            }
            case 'pause':
                l.paused = true;
                break;
            case 'resume':
                l.paused = false;
                break;
            case 'lanes':
                L.setLanes(l, Number(rest[0]));
                break;
            case 'land': {
                const done = L.landLanes(cfg, l);
                out = done.length ? `landed ${done.map((j) => `${j.key} ${j.commit}`).join(', ')}` : 'nothing to land';
                if (done.length && cfg.line.onLanded)
                    after = () => { sh(fill(cfg.line.onLanded, { keys: done.map((j) => j.key).join(' ') }), cfg.root); };
                break;
            }
            default: throw new Error(`line ${sub}?\n${LINE_USAGE}`);
        }
        L.saveLine(cfg, l);
        if (sub === undefined || sub === 'ls' || sub === 'land')
            out = `${out ? `${out}\n` : ''}${L.describe(cfg, l)}`;
    });
    if (out)
        console.log(out);
    after?.();
    return 0;
}
