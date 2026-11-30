import type { Config } from './config.ts';
import { type TestRun } from './gate.ts';
type Cfg = Pick<Config, 'root' | 'main' | 'gate' | 'commit' | 'lanes' | 'land'>;
export type Landed = {
    sha: string;
    subject: string;
    branch: string;
    retested?: string;
};
/** why a branch didn't land this time (`branch` empty: nothing could land, e.g. main not checked out) */
export type Waiting = {
    branch: string;
    why: string;
};
export type Landing = {
    landed: Landed[];
    conflicts: string[];
    untested: string[];
    failed: string[];
    waiting: Waiting[];
};
/** the gates in a scratch worktree: set up (offline install…), then run against the main it was made from */
export declare function retestIn(cfg: Cfg, dir: string, onto: string): TestRun;
export type LandOptions = {
    /** branches to look at (default: every lane branch) */
    pattern?: string;
    /** branches not to land now (the line: lanes whose job is still being built or reviewed) */
    skip?: string[];
    untested?: boolean;
    log?: (s: string) => void;
    /** the gates on the combined tree (default retestIn); injected by tests */
    retest?: (dir: string, onto: string) => TestRun;
};
export declare function landOnce(cfg: Cfg, o?: LandOptions): Landing;
export {};
