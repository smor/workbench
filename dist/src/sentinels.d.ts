import { type Forge } from './forge.ts';
export type Watch = {
    issue: string;
} | {
    commits: string;
};
export type Task = {
    id: string;
    title: string;
    watch: Watch[];
    probe?: string;
    check?: string;
    probeWhen?: 'always' | 'heads-up';
    manual?: string;
    prompt: string;
    done?: string;
};
export type Upstream = {
    path: string;
    repo: string;
    entry?: string;
    build?: string;
};
export type Waiting = {
    upstream: Upstream;
    tasks: Task[];
};
export type Stage = 'waiting' | 'heads-up' | 'ready' | 'done' | 'manual';
export type Status = {
    task: Task;
    stage: Stage;
    why: string[];
};
/** ahead: subjects of the commits not in the local build (not pulled, or pulled and not built) */
export type UpstreamState = {
    dir: string;
    head: string;
    built: boolean;
    behind: number;
    ahead: string[];
    online: boolean;
};
/** a waiting file, with 507's `kernel` read as `upstream` */
export declare function loadWaiting(file: string): Waiting;
export declare function upstreamState(u: Upstream, online: boolean): UpstreamState;
/** one probe against the upstream's entry, in a child process (a crash or a hang is "not ready") */
export declare function runProbe(root: string, probesDir: string, u: UpstreamState & {
    entry: string;
}, probe: string): string | false;
export type CheckOptions = {
    root: string;
    file: string;
    online?: boolean;
    pull?: boolean;
    forge?: Pick<Forge, 'issueStates'>;
    log?: (s: string) => void;
};
export declare function check(o: CheckOptions): {
    statuses: Status[];
    upstream: UpstreamState;
};
export declare function markDone(file: string, id: string, date?: string): void;
export declare function report(r: {
    statuses: Status[];
    upstream: UpstreamState;
}, o?: {
    hook?: boolean;
    name?: string;
}): string;
