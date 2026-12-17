import { type Usage } from '../cost.ts';
import { type Config } from '../config.ts';
import type { DispatchHost } from './host.ts';
import { type Candidate } from './queue.ts';
import { type Shell } from './take.ts';
/** one headless agent: its final text, its session id, or why it failed */
export type AgentRun = (o: {
    dir: string;
    prompt: string;
    model: string;
    timeoutMs: number;
}) => {
    ok: boolean;
    text: string;
    session?: string;
    error?: string;
    use?: Usage[];
};
export declare const MAX_ROUNDS = 3;
export declare const AGENT_MS: number;
/** the repo's check, run by code after each builder round */
export declare const CHECK_MS: number;
/**
 * The push's limit. The repo's pre-push hook may run its gate again (507 and nurbs-ts do, when the rebased tree no longer
 * matches `Tested-Tree`), so the push gets the check's limit, not the shell's 2 minutes (nurbs-ts#556, 2026-12-17:
 * a gate:fast of about 5 minutes was killed halfway, and the job parked as if it had failed).
 */
export declare const PUSH_MS: number;
export declare const claude: AgentRun;
export type DriveDeps = {
    host: DispatchHost;
    agent?: AgentRun;
    shell?: Shell;
    owner: string;
    log?: (s: string) => void;
};
export type DriveResult = {
    state: 'pr';
    url: string;
} | {
    state: 'research';
} | {
    state: 'failed';
    error: string;
} | {
    state: 'waiting';
    why: string;
} | {
    state: 'paused';
    why: string;
};
/** the owner's labels a job keeps running under */
export declare function steered(labels: string[]): string | undefined;
export declare const slug: (title: string) => string;
export declare const prBranch: (c: Pick<Candidate, "number" | "title">) => string;
export declare function prompts(c: Candidate, check: string): {
    build: string;
    fix: (findings: string) => string;
    review: string;
    research: string;
};
/** the reviewer's verdict: the last JSON line of its answer */
export declare function verdictOf(text: string): {
    verdict: 'pass' | 'blocking';
    note?: string;
} | undefined;
/** the repo's check command: `gate.check`, else its typecheck and affected tests */
export declare function checkCommand(cfg: Pick<Config, 'gate' | 'main'>): string | undefined;
/** drives one job; anything that throws ends like a failure (one comment, needs-author, the lock removed) */
export declare function drive(c: Candidate, where: {
    dir: string;
    wb: string;
}, d: DriveDeps): Promise<DriveResult>;
