import type { Config } from './config.ts';
import { type Feedback, type Forge } from './forge.ts';
import type { TestRun } from './gate.ts';
type Cfg = Pick<Config, 'root' | 'main' | 'gate' | 'commit' | 'lanes' | 'land' | 'line'>;
/** marks workbench's own comments and bodies: never read back as the owner's review */
export declare const MARK = "<!-- workbench -->";
/** an open job PR, kept beside the queue */
export type ReviewRecord = {
    key: string;
    number: number;
    url: string;
    branch: string;
    /** the remote main it was built on, and the commit pushed */
    base: string;
    head: string;
    /** when it was last pushed: what the owner says after it is new */
    pushedAt: string;
    /** shared files it changes */
    shared: string[];
    /** feedback already sent back to the line */
    seen: string[];
    /** sent back to the line: not rebased while a worker fixes it */
    fixing?: boolean;
};
export declare const reviewsDir: (cfg: Pick<Config, "root">) => string;
export declare function readReview(cfg: Pick<Config, 'root'>, key: string): ReviewRecord | undefined;
export declare function openReviews(cfg: Pick<Config, 'root'>): ReviewRecord[];
type Ctx = {
    cfg: Cfg;
    repo: string;
    forge: Forge;
    log: (s: string) => void;
    retest: (dir: string, onto: string) => TestRun;
};
/** paths changed between two commits that no job owns (line.private) */
export declare function sharedOf(cfg: Pick<Config, 'root' | 'line'>, from: string, to: string): string[];
export type Picked = {
    ok: true;
    head: string;
    retested?: string;
} | {
    ok: false;
    why: string;
    conflict?: boolean;
};
/**
 * A job's commits from `from` (its lane branch, or its PR branch), up to its last job commit, picked onto `base` in a
 * scratch worktree; retested there when the tree they make isn't their `Tested-Tree`. Nothing else moves.
 */
export declare function pickOnto(c: Ctx, from: string, base: string, o?: {
    untested?: boolean;
}): Picked;
/** pictures on the assets side branch (never main): their URLs, for the PR's body */
export declare function pushAssets(c: Ctx, key: string, files: string[]): string[];
export type Proposal = {
    key: string;
    title: string;
    body: string;
    from: string;
    pictures?: string[];
    untested?: boolean;
};
export type Proposed = {
    ok: true;
    pull: {
        number: number;
        url: string;
    };
    updated: boolean;
    retested?: string;
} | {
    ok: false;
    why: string;
    conflict?: boolean;
    waitsFor?: string;
};
/**
 * Open (or update) a job's PR: picked onto the remote's main, pushed to its own branch, its pictures beside it. When
 * its PR is already open (a fix after the owner's review), the same branch is pushed and the PR says what changed.
 */
export declare function propose(cfg: Cfg, p: Proposal, o?: {
    forge?: Forge;
    log?: (s: string) => void;
    retest?: (dir: string, onto: string) => TestRun;
}): Proposed;
export type PollResult = {
    key: string;
    pull: number;
    state: 'merged';
    sha: string;
} | {
    key: string;
    pull: number;
    state: 'closed';
} | {
    key: string;
    pull: number;
    state: 'feedback';
    feedback: Feedback[];
    brief: string;
    branch: string;
} | {
    key: string;
    pull: number;
    state: 'rebased';
    head: string;
    retested?: string;
} | {
    key: string;
    pull: number;
    state: 'broken';
    why: string;
    branch: string;
} | {
    key: string;
    pull: number;
    state: 'waiting';
    why: string;
};
/** the owner's words as a brief for the next fix */
export declare function briefOf(fb: Feedback[]): string;
/**
 * Every open job PR read once (see the top of this file). Results are for the caller (the line) to act on: landed,
 * dropped, back to the line with a brief, or waiting. A job sent back keeps its PR open; its record is marked
 * `fixing` until its next proposal.
 */
export declare function poll(cfg: Cfg, o?: {
    forge?: Forge;
    log?: (s: string) => void;
    retest?: (dir: string, onto: string) => TestRun;
}): PollResult[];
/**
 * `wb review <key>`: a job's PR checked out in its own worktree (`.claude/review/<key>`, kept out of git), set up
 * (`lanes.setup`), for the owner to try it before merging. Returns its path.
 */
export declare function checkout(cfg: Cfg, key: string): string;
export {};
