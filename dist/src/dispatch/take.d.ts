import type { Dispatch } from '../config.ts';
import type { DispatchHost } from './host.ts';
import { type Candidate } from './queue.ts';
/** runs a command line in a directory, in a login shell (each repo's own pnpm/node setup) */
export type ShellResult = {
    status: number | null;
    stdout: string;
    stderr: string;
    timedOut?: boolean;
};
export type Shell = (dir: string, command: string, o?: {
    timeoutMs?: number;
}) => ShellResult;
/** a command's default time limit: enough for git and gh, not for a command that runs a gate (give those their own) */
export declare const SHELL_MS = 120000;
export declare const zsh: Shell;
/**
 * Why a command failed, in one line for a comment: killed at its time limit (still running, not failing), or its exit
 * status; then its last `lines` lines (stderr, else stdout), so a gate's failure shows more than its last test.
 */
export declare function failure(r: ShellResult, o?: {
    limitMs?: number;
    lines?: number;
}): string;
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
