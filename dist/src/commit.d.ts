import type { Config } from './config.ts';
import { type RunGate } from './gate.ts';
import { type Git } from './git.ts';
export declare const TESTED = "Tested-Affected";
export declare const TESTED_TREE = "Tested-Tree";
type Cfg = Pick<Config, 'main' | 'gate' | 'commit'>;
export type CommitOptions = {
    cfg: Cfg;
    /** the checkout to commit in (a lane) */
    dir: string;
    key: string;
    title?: string;
    body?: string;
    trailers?: string[];
    /** commit the index as it is (the caller staged it) */
    staged?: boolean;
    onto?: string;
    rebase?: boolean;
    dry?: boolean;
    /** the gates (default: workbench.json's, runGate); injected by tests */
    gate?: RunGate;
};
export type CommitResult = {
    ok: boolean;
    error?: string;
    sha?: string;
    message?: string;
    messageFile?: string;
    staged: string[];
    left: string[];
    /** 'rebased' | 'up to date' | the conflict */
    rebase?: string;
};
/** the trailer values of a commit message, by key */
export declare const trailerOf: (msg: string, key: string) => string | undefined;
/** the job a commit belongs to: its job trailer, or an accepted older one */
export declare const jobOf: (cfg: Pick<Config, "commit">, msg: string) => string | undefined;
/** the regexp a landing uses to find job commits */
export declare const jobTrailerRe: (cfg: Pick<Config, "commit">) => RegExp;
/** the run's trailers, from the main checkout's .cache/workbench/run.json */
export declare function runTrailers(dir: string): string[];
/**
 * Set aside everything not staged (tracked changes and untracked files; ignored ones stay), so the working tree is the
 * staged tree. Returns the function that puts it back (undefined when all went well, else what went wrong), or why it
 * couldn't be set aside.
 */
export declare function setAside(git: Git): (() => string | undefined) | string;
export declare function commitJob(o: CommitOptions): CommitResult;
export type RetestResult = {
    ok: boolean;
    error?: string;
    sha?: string;
    message?: string;
    rebase?: string;
};
/**
 * `wb commit <key> --retest [--onto main]`: re-test and re-stamp a job's commit that `land` left on its branch (main
 * moved and the combined tree's tests failed, or it was tested before main moved). Rebased on `onto` first, then the
 * gates run on exactly HEAD's tree (untracked scratch set aside); green replaces only its `Tested-*` trailers
 * (`git commit --amend`): subject, body and every other trailer stay. Red changes nothing but the rebase.
 */
export declare function retestJob(o: {
    cfg: Cfg;
    dir: string;
    key: string;
    onto?: string;
    gate?: RunGate;
}): RetestResult;
export {};
