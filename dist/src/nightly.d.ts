import type { Config } from './config.ts';
import { type Send } from './notify.ts';
type Cfg = Pick<Config, 'root' | 'name' | 'main' | 'gate' | 'lanes' | 'land' | 'nightly' | 'notify'>;
/** the nightly worktree, detached at `ref`, clean, linked, set up */
export declare function prepareNightly(cfg: Cfg, ref: string, log?: (s: string) => void): string;
/** a JSON report as vitest and jest write it */
export type SuiteJson = {
    testResults: {
        name: string;
        status: string;
        startTime: number;
        endTime: number;
        assertionResults: {
            fullName: string;
            status: string;
        }[];
    }[];
};
export declare function summarise(j: SuiteJson, wt: string): {
    redFiles: string[];
    redTests: string[];
    slowest: {
        file: string;
        s: number;
    }[];
    files: number;
};
export type NightlyOptions = {
    ref?: string;
    forks?: number;
    notify?: boolean;
    log?: (s: string) => void;
    send?: Send;
};
/**
 * The night's run. A failure before or around the suite (the worktree, the setup after a new dependency, a missing
 * ref, no gate.suite) is red too: reported and notified like red tests, never a silent crash in the scheduler's log.
 */
export declare function nightly(cfg: Cfg, o?: NightlyOptions): Promise<number>;
export {};
