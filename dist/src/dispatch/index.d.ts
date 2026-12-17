import { type Config } from '../config.ts';
import { type DispatchHost } from './host.ts';
import { type Candidate, type Queue } from './queue.ts';
import { type Shell } from './take.ts';
import { type AgentRun } from './drive.ts';
export * from './queue.ts';
export * from './take.ts';
export { drive, steered, prompts, verdictOf, checkCommand, prBranch, slug, claude, MAX_ROUNDS, CHECK_MS, PUSH_MS, type AgentRun, type DriveResult } from './drive.ts';
export { githubDispatch, labelledBy, parseCandidates, CANDIDATES_QUERY } from './host.ts';
export type DispatchOptions = {
    dry?: boolean;
    take?: boolean;
    host?: DispatchHost;
    log?: (s: string) => void;
    slotsFree?: boolean;
    shell?: Shell;
    now?: Date;
    timeZone?: string;
};
export declare function readQueue(cfg: Pick<Config, 'tower' | 'governor' | 'dispatch'>, host: DispatchHost, slotsFree?: boolean): {
    q: Queue;
    n: number;
};
export declare function dispatch(cfg: Pick<Config, 'tower' | 'governor' | 'dispatch'>, o?: DispatchOptions): number;
/** `wb dispatch --take` from the command line: take the first issue, then drive it to its PR (drive.ts) */
export declare function dispatchAndDrive(cfg: Pick<Config, 'tower' | 'governor' | 'dispatch'>, o?: DispatchOptions & {
    agent?: AgentRun;
}): Promise<number>;
/**
 * The issue the Mac runs (`taken:local`), when its job is still to drive: queued or active in its repo's line (a run
 * that found no free lane, or that stopped). Parked, landed or skipped: nothing to resume (phase 9 releases those).
 */
export declare function resumable(busy: string, dispatch: NonNullable<Config['dispatch']>): Candidate | undefined;
