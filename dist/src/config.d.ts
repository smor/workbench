/** a sweep rule for `clean`: what matches `glob` (one `*` segment at most, in the last part) and is older than `olderThan` */
export type CleanRule = {
    glob: string;
    /** `10m`, `1d`, `2h`: anything touched more recently may belong to a running job (default 10m) */
    olderThan?: string;
    /** only a directory holding this file (a Chrome profile: `Local State`) */
    holding?: string;
    why?: string;
};
/**
 * a scheduled job: `run` in the repo root at `at` (HH:MM) every day (no `run`: `wb <job>`), its output appended to
 * `log` (default `.cache/workbench/night/<job>.log`)
 */
export type NightJob = {
    job: string;
    at: string;
    run?: string;
    log?: string;
};
/** the repo's own commands, run with `sh -c`; `{onto}`, `{key}`, `{main}` (the main checkout) are filled in */
export type Gate = {
    /** writes the job's verdict (`.cache/workbench/jobs/<key>/check.json`): run by builders, read by `line next` */
    check?: string;
    /** run before a commit and a landing, on exactly the tree committed */
    typecheck?: string;
    /** the tests a change against `{onto}` can reach; green is the `Tested-Affected` trailer */
    affected?: string;
    /** every test (the nightly) */
    suite?: string;
};
/** which model does what on the line; model names are free text (the agent tool's: opus, sonnet, haiku, or a local one) */
export type Agents = {
    /** the builder's model by job kind; `default` for a kind not listed */
    builder: Record<string, string>;
    reviewer: {
        model: string;
        context: 'fresh';
    };
    /** after blocking findings that include a visual one, fixed and green again: a second look at those only */
    secondLook: {
        model: string;
    };
};
/** a file kept when a job lands (its lane is reset after): `from` in the lane, `to` in the main checkout; `{key}` filled */
export type Keep = {
    from: string;
    to: string;
};
export type Config = {
    /** short name, used in labels (`local.<name>.<job>`), slot labels and notifications */
    name: string;
    /** the branch jobs land on */
    main: string;
    root: string;
    /** the file the config came from; undefined when defaults are used */
    file?: string;
    governor: {
        slots: number;
        /** where the slot files live: one directory per machine, shared by every repo */
        dir: string;
        diskCleanGB: number;
        diskRefuseGB: number;
        memWaitPct: number;
        /** command prefixes that take a slot under `wb run` (`"pnpm 507 check"`, `"node scripts/gate.cjs"`) */
        heavy: string[];
    };
    clean: CleanRule[];
    night: NightJob[];
    notify: {
        ntfy?: string;
    };
    lanes: {
        /** where lanes live, relative to the repo */
        dir: string;
        /** a lane's branch, `{n}` its number */
        branch: string;
        max: number;
        /** paths a lane never checks out (`/catalog/originals/*`): read from the main checkout instead */
        sparseExclude: string[];
        /** run in a new lane, and in land's scratch worktree before a retest (`pnpm install --offline --frozen-lockfile`) */
        setup?: string;
        /** untracked files under these paths are removed when a lane is reset (default: the whole tree; ignored files stay) */
        cleanPaths: string[];
        /** removed when a lane is reset, ignored or not: the last job's outputs */
        resetPaths: string[];
    };
    gate: Gate;
    commit: {
        /** the trailer naming a job's commit */
        trailer: string;
        /** older trailers that name a job's commit too (507's `Speedrun-Model`) */
        accept: string[];
        /** the subject: `{key}` and `{title}` */
        subject: string;
        /** globs never staged by `wb commit` (scratch: `tmp/**`, `*.local.*`) */
        exclude: string[];
    };
    land: {
        /** where landings make their scratch worktrees, relative to the repo */
        scratch: string;
        /** how a landing reaches main: `main` moves the main checkout (pushed by hand), `pr` opens a landing PR and never
         * moves main until the host merged it (for a main that takes nothing without a PR) */
        via: 'main' | 'pr';
        /** the remote the landing PR goes to */
        remote: string;
        /** the landing PR's branch: `{stamp}` filled */
        branch: string;
        /** how the host merges the landing PR: `rebase` keeps the tested trees and a linear history */
        merge: 'rebase' | 'merge' | 'squash';
    };
    line: {
        /** the queue, relative to the main checkout (its lock sits beside it) */
        queue: string;
        /** where a job's verdict is, relative to its lane: `{key}` filled */
        check: string;
        /** regexps over repo paths that belong to one job (a model's own folder): other paths are shared code */
        private: string[];
        /** files kept from the lane when its job lands */
        keep: Keep[];
        /** run in the lane after a job is taken (`{key}` filled): pictures of the start, a brief… */
        onTake?: string;
        /** run in the main checkout after jobs land (`{keys}`: the keys, space-separated) */
        onLanded?: string;
        /** the builder's prompt, relative to the main checkout (printed by take and next) */
        prompt?: string;
    };
    agents: Agents;
    nightly: {
        /** where the suite's reports go, relative to the main checkout */
        reports: string;
        /** the full worktree the suite runs in, relative to the main checkout */
        worktree: string;
    };
    /** waiting files (sentinels.ts), relative to the repo */
    sentinels: string[];
    /** what agent jobs cost (cost.ts, #41): the kinds of work, each with the regexps of the paths that belong to it (the
     * first kind that matches a changed file counts it; a file no kind matches is `code`) */
    cost: {
        kinds: Record<string, string[]>;
    };
    /** `wb tower`: the project that follows these repos' issues (tower/); undefined when the repo has no tower section */
    tower?: Tower;
    /** where `wb dispatch` finds each tower repo on this machine, and how to run that repo's own wb */
    dispatch?: Dispatch;
};
/** `wb dispatch`'s machine name (in its comment) and, per repo, its checkout (`~` expanded) and its wb command */
export type Dispatch = {
    machine: string;
    repos: Record<string, {
        dir: string;
        wb: string;
    }>;
};
/** a night job `wb tower` reports on: its repo, its name, the history file it appends one JSON line to per night */
export type TowerNight = {
    repo: string;
    job: string;
    history: string;
};
export type Tower = {
    /** `owner/name` of every repo whose issues and PRs the project follows */
    repos: string[];
    /** the GitHub project (v2), by its owner's login and its number */
    project: {
        owner: string;
        number: number;
    };
    /** the login whose review requests and labels count (the owner of the repos) */
    owner: string;
    /** night jobs, their history paths expanded (`~`) */
    nights: TowerNight[];
};
/** an environment variable by its workbench name, then its 507 name (read during the move from 507) */
export declare function env(name: string, legacy?: string): string | undefined;
/** `~/x`, `$TMPDIR/x`, `$HOME/x` → absolute; a relative path is the repo's */
export declare function expand(p: string, root: string): string;
/** the repo root above `cwd` (the nearest `.git`, a file in a worktree or a directory), else cwd */
export declare function repoRoot(cwd: string): string;
/** the nearest workbench.json from cwd up to the repo root */
export declare function findConfig(cwd: string): string | undefined;
/** what is wrong with a raw config (unknown keys are errors: a typo would otherwise be silently ignored) */
export declare function problems(raw: unknown): string[];
/** `10m` → ms; undefined when it doesn't parse */
export declare function ms(s: string): number | undefined;
/** the config for the repo around `cwd`: the file's values over the defaults, then the environment over both */
export declare function loadConfig(cwd?: string): Config;
