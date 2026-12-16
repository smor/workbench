import type { Dispatch } from '../config.ts';
import type { DispatchHost } from './host.ts';
import { type Candidate } from './queue.ts';
/** runs a command line in a directory, in a login shell (each repo's own pnpm/node setup) */
export type Shell = (dir: string, command: string, o?: {
    timeoutMs?: number;
}) => {
    status: number | null;
    stdout: string;
    stderr: string;
};
export declare const zsh: Shell;
/** a word for a POSIX shell: single-quoted */
export declare const sq: (s: string) => string;
export declare const jobKey: (c: Pick<Candidate, "number">) => string;
export declare const kindOf: (c: Pick<Candidate, "labels">) => "issue" | "research";
export declare function lineAdd(c: Candidate, wb: string): string;
export declare function takenComment(c: Candidate, machine: string, at: Date, timeZone: string): string;
export type TakeResult = {
    ok: true;
} | {
    ok: false;
    error: string;
};
export declare function take(c: Candidate, o: {
    host: DispatchHost;
    dispatch: Dispatch;
    shell?: Shell;
    now: Date;
    timeZone: string;
}): TakeResult;
