import type { Config } from './config.ts';
import { type TestRun } from './gate.ts';
import { type Forge } from './forge.ts';
type Cfg = Pick<Config, 'root' | 'main' | 'gate' | 'commit' | 'lanes' | 'land'>;
export type Landed = {
    sha: string;
    subject: string;
    branch: string;
    retested?: string;
    key?: string;
};
/** why a branch didn't land this time (`branch` empty: nothing could land, e.g. main not checked out) */
export type Waiting = {
    branch: string;
    why: string;
};
/** the landing PR open now (land.via pr) */
export type Pull = {
    number: number;
    url: string;
};
export type Landing = {
    landed: Landed[];
    conflicts: string[];
    untested: string[];
    failed: string[];
    waiting: Waiting[];
    pull?: Pull;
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
    /** the code host (default GitHub through gh); injected by tests */
    forge?: Forge;
};
/**
 * One landing round. With `land.via: "main"` the main checkout moves to the tested commits (and is pushed by hand).
 * With `"pr"` main never moves here: see landViaPull.
 */
export declare function landOnce(cfg: Cfg, o?: LandOptions): Landing;
/** the landing PR in flight, kept beside the queue so the next round finds it */
export type LandingRecord = Pull & {
    branch: string;
    base: string;
    head: string;
    commits: {
        subject: string;
        branch: string;
        key?: string;
        retested?: string;
    }[];
};
export declare const recordPath: (cfg: Pick<Config, "root">) => string;
export declare const readRecord: (cfg: Pick<Config, "root">) => LandingRecord | undefined;
export {};
