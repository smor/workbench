import type { Config } from './config.ts';
import { type Send } from './notify.ts';
type Cfg = Pick<Config, 'root' | 'name' | 'main' | 'gate' | 'lanes' | 'land' | 'nightly' | 'notify'>;
/** the nightly worktree, detached at `ref`, clean, linked, set up */
export declare function prepareNightly(cfg: Cfg, ref: string, log?: (s: string) => void): string;
/** a JSON report as vitest and jest write it (mocha's is converted by fromMocha) */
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
/** a JSON report as mocha writes it (`--reporter json`) */
export type MochaJson = {
    stats?: unknown;
    tests: {
        fullTitle: string;
        file?: string;
        duration?: number;
        err?: {
            message?: string;
        };
    }[];
    failures?: {
        fullTitle: string;
        file?: string;
    }[];
};
/** mocha's report in the vitest/jest shape: one entry per file, its tests' durations summed */
export declare function fromMocha(m: MochaJson): SuiteJson;
/** either report shape, or undefined */
export declare function suiteOf(raw: unknown): SuiteJson | undefined;
export declare function summarise(j: SuiteJson, wt: string): {
    redFiles: string[];
    redTests: string[];
    slowest: {
        file: string;
        s: number;
    }[];
    files: number;
    tests: number;
};
/**
 * The steps a suite says it failed (#11): a suite made of several steps (nurbs-ts's gate:full: typecheck, audits, the
 * tests, coverage) fails some that the JSON report of tests never sees. Read from its summary line
 * `wb-summary: <gate> (failed: a, b)` (the shared form, gate.ts), else from `<gate>: FAILED: a, b[ (not run: …)][; …]`.
 * Empty when the suite prints neither.
 */
export declare function failedSteps(output: string): string[];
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
