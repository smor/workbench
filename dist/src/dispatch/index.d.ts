/**
 * `wb dispatch [--dry]` (smor/workbench#12, phase 2): what the Mac takes next among the issues the owner labelled
 * `ready-for-agent` + `go`, and why each other one waits. Phase 6 reads and prints; taking comes in phase 7.
 * Quiet when there is no candidate, so the 10-minute run says nothing.
 */
import type { Config } from '../config.ts';
import { type DispatchHost } from './host.ts';
import { type Queue } from './queue.ts';
export * from './queue.ts';
export { githubDispatch, labelledBy, parseCandidates, CANDIDATES_QUERY } from './host.ts';
export type DispatchOptions = {
    dry?: boolean;
    host?: DispatchHost;
    log?: (s: string) => void;
    slotsFree?: boolean;
};
export declare function readQueue(cfg: Pick<Config, 'tower' | 'governor'>, host: DispatchHost, slotsFree?: boolean): {
    q: Queue;
    n: number;
};
export declare function dispatch(cfg: Pick<Config, 'tower' | 'governor'>, o?: DispatchOptions): number;
