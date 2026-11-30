/**
 * `workbench.json`: everything a repo tells workbench about itself (README.md). Found by walking up from the
 * working directory to the git root; a repo without one gets the defaults, so `wb load` and `wb run` work anywhere.
 *
 * Paths in the file are relative to the repo root. `$TMPDIR` and `~` are expanded where a path names a place outside
 * the repo (clean globs). Commands are run with `sh -c` in the repo root; `{key}` and `{onto}` are filled in by the
 * caller.
 */
import { existsSync, readFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
/** an environment variable by its workbench name, then its 507 name (read during the move from 507) */
export function env(name, legacy) {
    const v = process.env[`WB_${name}`];
    if (v !== undefined && v !== '')
        return v;
    const l = legacy ? process.env[legacy] : undefined;
    return l !== undefined && l !== '' ? l : undefined;
}
const num = (v, d) => (v !== undefined && Number.isFinite(Number(v)) ? Number(v) : d);
/** `~/x`, `$TMPDIR/x`, `$HOME/x` → absolute; a relative path is the repo's */
export function expand(p, root) {
    const t = p.replace(/^~(?=\/|$)/, homedir()).replace(/\$\{?TMPDIR\}?/g, tmpdir().replace(/\/$/, '')).replace(/\$\{?HOME\}?/g, homedir());
    return resolve(root, t);
}
/** the repo root above `cwd` (the nearest `.git`, a file in a worktree or a directory), else cwd */
export function repoRoot(cwd) {
    for (let d = resolve(cwd);; d = dirname(d)) {
        if (existsSync(join(d, '.git')))
            return d;
        if (dirname(d) === d)
            return resolve(cwd);
    }
}
/** the nearest workbench.json from cwd up to the repo root */
export function findConfig(cwd) {
    const top = repoRoot(cwd);
    for (let d = resolve(cwd);; d = dirname(d)) {
        const f = join(d, 'workbench.json');
        if (existsSync(f))
            return f;
        if (d === top || dirname(d) === d)
            return undefined;
    }
}
const TOP = new Set(['$schema', '$comment', 'name', 'main', 'governor', 'clean', 'night', 'notify', 'lanes', 'gate', 'commit', 'land', 'line', 'agents', 'sentinels']);
/** the objects of workbench.json whose keys are known: each key's kind */
const OBJECTS = {
    governor: { slots: 'number', dir: 'string', diskCleanGB: 'number', diskRefuseGB: 'number', memWaitPct: 'number', heavy: 'strings' },
    notify: { ntfy: 'string' },
    lanes: { dir: 'string', branch: 'string', max: 'number', sparseExclude: 'strings', setup: 'string', cleanPaths: 'strings', resetPaths: 'strings' },
    gate: { check: 'string', typecheck: 'string', affected: 'string', suite: 'string' },
    commit: { trailer: 'string', accept: 'strings', subject: 'string', exclude: 'strings' },
    land: { scratch: 'string', via: 'string', remote: 'string', branch: 'string', merge: 'string', reviewBranch: 'string', assets: 'string', owner: 'string' },
    line: { queue: 'string', check: 'string', private: 'strings', keep: 'keeps', pictures: 'strings', onTake: 'string', onLanded: 'string', prompt: 'string' },
    agents: { builder: 'models', reviewer: 'object', secondLook: 'object' },
    nightly: { reports: 'string', worktree: 'string' },
};
const isKind = (v, k) => {
    switch (k) {
        case 'strings': return Array.isArray(v) && v.every((x) => typeof x === 'string');
        case 'number': return typeof v === 'number' && v >= 0;
        case 'string': return typeof v === 'string';
        case 'keeps': return Array.isArray(v) && v.every((x) => typeof x?.from === 'string' && typeof x?.to === 'string');
        case 'models': return typeof v === 'object' && v !== null && Object.values(v).every((x) => typeof x === 'string');
        case 'object': return typeof v === 'object' && v !== null && !Array.isArray(v);
    }
};
const AT = /^([01]?\d|2[0-3]):[0-5]\d$/;
/** what is wrong with a raw config (unknown keys are errors: a typo would otherwise be silently ignored) */
export function problems(raw) {
    const out = [];
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
        return ['workbench.json: not an object'];
    const r = raw;
    for (const k of Object.keys(r))
        if (!TOP.has(k))
            out.push(`unknown key "${k}"`);
    if (r.name !== undefined && (typeof r.name !== 'string' || !/^[a-z0-9][a-z0-9._-]*$/i.test(r.name)))
        out.push('name: letters, digits, . _ - only');
    if (r.main !== undefined && typeof r.main !== 'string')
        out.push('main: a branch name');
    for (const [name, keys] of Object.entries(OBJECTS)) {
        const o = r[name];
        if (o === undefined)
            continue;
        if (typeof o !== 'object' || o === null || Array.isArray(o)) {
            out.push(`${name}: an object`);
            continue;
        }
        for (const [k, v] of Object.entries(o)) {
            const kind = keys[k];
            if (!kind)
                out.push(`${name}: unknown key "${k}"`);
            else if (!isKind(v, kind))
                out.push(`${name}.${k}: ${{ strings: 'a list of strings', keeps: 'a list of {from, to}', models: 'job kind → model name', object: 'an object', number: 'a number', string: 'a string' }[kind]}`);
        }
    }
    if (r.sentinels !== undefined && typeof r.sentinels !== 'string' && !isKind(r.sentinels, 'strings'))
        out.push('sentinels: a path, or a list of paths');
    const sub = r.commit?.subject;
    if (typeof sub === 'string' && !sub.includes('{key}'))
        out.push('commit.subject: must hold {key}');
    for (const re of r.line?.private ?? []) {
        try {
            new RegExp(re);
        }
        catch {
            out.push(`line.private: "${re}" is not a regexp`);
        }
    }
    const br = r.lanes?.branch;
    if (typeof br === 'string' && !br.includes('{n}'))
        out.push('lanes.branch: must hold {n}');
    const ld = r.land;
    if (ld?.via !== undefined && !['main', 'pr', 'review'].includes(ld.via))
        out.push('land.via: main, pr or review');
    if (typeof ld?.reviewBranch === 'string' && !ld.reviewBranch.includes('{key}'))
        out.push('land.reviewBranch: must hold {key}');
    if (ld?.merge !== undefined && !['rebase', 'merge', 'squash'].includes(ld.merge))
        out.push('land.merge: rebase, merge or squash');
    if (typeof ld?.branch === 'string' && !ld.branch.includes('{stamp}'))
        out.push('land.branch: must hold {stamp}');
    if (r.clean !== undefined) {
        if (!Array.isArray(r.clean))
            out.push('clean: a list of rules');
        else
            r.clean.forEach((c, i) => {
                const x = c;
                if (!x || typeof x.glob !== 'string')
                    out.push(`clean[${i}]: needs a glob`);
                else if (x.glob.split('/').slice(0, -1).some((s) => s.includes('*')))
                    out.push(`clean[${i}]: * only in the last part of the path`);
                if (x?.olderThan !== undefined && ms(x.olderThan) === undefined)
                    out.push(`clean[${i}].olderThan: like 10m, 2h, 1d`);
            });
    }
    if (r.night !== undefined) {
        if (!Array.isArray(r.night))
            out.push('night: a list of jobs');
        else
            r.night.forEach((n, i) => {
                const x = n;
                if (!x || typeof x.job !== 'string' || !/^[a-z0-9-]+$/.test(x.job))
                    out.push(`night[${i}]: needs a job name (a-z 0-9 -)`);
                if (!x || typeof x.at !== 'string' || !AT.test(x.at))
                    out.push(`night[${i}]: at is HH:MM`);
                if (x?.run !== undefined && typeof x.run !== 'string')
                    out.push(`night[${i}].run: a command`);
                if (x?.log !== undefined && typeof x.log !== 'string')
                    out.push(`night[${i}].log: a path`);
                for (const k of Object.keys(x ?? {}))
                    if (!['job', 'at', 'run', 'log'].includes(k))
                        out.push(`night[${i}]: unknown key "${k}"`);
            });
    }
    return out;
}
/** `10m` → ms; undefined when it doesn't parse */
export function ms(s) {
    const m = /^(\d+(?:\.\d+)?)\s*(s|m|h|d)$/.exec(s.trim());
    if (!m)
        return undefined;
    return Number(m[1]) * { s: 1e3, m: 60e3, h: 3600e3, d: 86400e3 }[m[2]];
}
/** the config for the repo around `cwd`: the file's values over the defaults, then the environment over both */
export function loadConfig(cwd = process.cwd()) {
    const file = findConfig(cwd);
    const root = file ? dirname(file) : repoRoot(cwd);
    let raw = {};
    if (file) {
        let parsed;
        try {
            parsed = JSON.parse(readFileSync(file, 'utf8'));
        }
        catch (e) {
            throw new Error(`${file}: ${e.message}`);
        }
        const p = problems(parsed);
        if (p.length)
            throw new Error(`${file}:\n  ${p.join('\n  ')}`);
        raw = parsed;
    }
    const g = raw.governor ?? {};
    const ntfy = env('NTFY', 'NTFY_507') ?? raw.notify?.ntfy;
    return {
        name: raw.name ?? root.split('/').at(-1) ?? 'repo',
        main: raw.main ?? 'main',
        root,
        ...(file ? { file } : {}),
        governor: {
            slots: Math.max(1, num(env('SLOTS', 'SLOTS_507'), g.slots ?? 3)),
            dir: expand(env('SLOTS_DIR', 'SLOTS_DIR_507') ?? g.dir ?? '~/.cache/workbench/slots', root),
            diskCleanGB: num(env('DISK_CLEAN_GB', 'DISK_CLEAN_GB_507'), g.diskCleanGB ?? 15),
            diskRefuseGB: num(env('DISK_REFUSE_GB', 'DISK_REFUSE_GB_507'), g.diskRefuseGB ?? 8),
            memWaitPct: num(env('MEM_WAIT_PCT', 'MEM_WAIT_PCT_507'), g.memWaitPct ?? 15),
            heavy: g.heavy ?? [],
        },
        clean: raw.clean ?? [],
        night: raw.night ?? [],
        notify: ntfy ? { ntfy } : {},
        lanes: {
            dir: raw.lanes?.dir ?? '.claude/lanes',
            branch: raw.lanes?.branch ?? 'lane-{n}',
            max: raw.lanes?.max ?? 2,
            sparseExclude: raw.lanes?.sparseExclude ?? [],
            ...(raw.lanes?.setup ? { setup: raw.lanes.setup } : {}),
            cleanPaths: raw.lanes?.cleanPaths ?? ['.'],
            resetPaths: raw.lanes?.resetPaths ?? [],
        },
        gate: raw.gate ?? {},
        commit: {
            trailer: raw.commit?.trailer ?? 'Workbench-Job',
            accept: raw.commit?.accept ?? ['Speedrun-Model'],
            subject: raw.commit?.subject ?? '{key} {title}',
            exclude: raw.commit?.exclude ?? [],
        },
        land: { scratch: raw.land?.scratch ?? '.claude/land', via: raw.land?.via ?? 'main', remote: raw.land?.remote ?? 'origin', branch: raw.land?.branch ?? 'land/{stamp}', merge: raw.land?.merge ?? 'rebase', reviewBranch: raw.land?.reviewBranch ?? 'model/{key}', assets: raw.land?.assets ?? 'review-assets', ...(raw.land?.owner ? { owner: raw.land.owner } : {}) },
        line: {
            queue: raw.line?.queue ?? '.cache/workbench/queue.json',
            check: raw.line?.check ?? '.cache/workbench/jobs/{key}/check.json',
            private: raw.line?.private ?? [],
            keep: raw.line?.keep ?? [],
            pictures: raw.line?.pictures ?? [],
            ...(raw.line?.onTake ? { onTake: raw.line.onTake } : {}),
            ...(raw.line?.onLanded ? { onLanded: raw.line.onLanded } : {}),
            ...(raw.line?.prompt ? { prompt: raw.line.prompt } : {}),
        },
        agents: {
            builder: { default: 'opus', ...(raw.agents?.builder ?? {}) },
            reviewer: { model: raw.agents?.reviewer?.model ?? 'opus', context: 'fresh' },
            secondLook: { model: raw.agents?.secondLook?.model ?? 'sonnet' },
        },
        nightly: { reports: raw.nightly?.reports ?? '.cache/workbench/nightly', worktree: raw.nightly?.worktree ?? '.claude/nightly' },
        sentinels: typeof raw.sentinels === 'string' ? [raw.sentinels] : raw.sentinels ?? [],
    };
}
