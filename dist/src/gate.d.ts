import type { Config } from './config.ts';
/** a run of the gates: the verdict, the line for the trailer, and the output on red */
export type TestRun = {
    ok: boolean;
    summary: string;
    output?: string;
};
export type RunGate = (dir: string, onto: string) => TestRun;
/** what the run says it covered */
export declare function summaryOf(out: string): string;
/** the gates in `dir` against `onto`; `main` is the main checkout (the `{main}` hole) */
export declare function runGate(cfg: Pick<Config, 'gate'>, dir: string, onto: string, main?: string): TestRun;
