import type { Config } from './config.ts';
type Lanes = Pick<Config, 'root' | 'main' | 'lanes' | 'land'>;
export declare const lanePath: (cfg: Pick<Config, "root" | "lanes">, n: number) => string;
export declare const laneBranch: (cfg: Pick<Config, "lanes">, n: number) => string;
export declare const MARK = ".cache/lane.json";
/** the main checkout a lane belongs to (from its mark), or `dir` itself */
export declare function mainOf(dir: string): string;
/** what workbench keeps out of commits in every repo it works in */
export declare const excluded: (cfg: Pick<Config, "lanes" | "land"> & Partial<Pick<Config, "nightly">>) => string[];
/** create lane n (idempotent): a worktree on its branch at main, sparse if asked, marked, linked, set up */
export declare function createLane(cfg: Lanes, n: number, log?: (s: string) => void): string;
/** lane n back to main for its next job: branch reset, untracked sources removed, the last job's outputs removed */
export declare function prepareLane(cfg: Lanes, n: number, log?: (s: string) => void): string;
/** remove lane n; its branch stays when it carries commits not on main */
export declare function removeLane(cfg: Lanes, n: number): {
    branchKept: boolean;
};
export {};
