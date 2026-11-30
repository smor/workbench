import type { Agents, Config } from './config.ts';
import { type Waiting } from './land.ts';
import type { Forge } from './forge.ts';
import { type PollResult } from './review.ts';
export type Stage = 'queued' | 'building' | 'reviewing' | 'fixing' | 'committed' | 'proposed' | 'landed' | 'parked' | 'skipped' | 'failed';
export declare const STAGES: Stage[];
/** a review: pass, or blocking findings; `visual`: a finding only a picture shows (the gates can't re-check it) */
export type Review = {
    verdict: 'pass' | 'blocking';
    at: string;
    visual?: boolean;
    note?: string;
};
export type Job = {
    key: string;
    /** free text; picks the builder's model (agents.builder[kind], else default) */
    kind: string;
    title?: string;
    note?: string;
    stage: Stage;
    lane?: number;
    history: {
        stage: Stage;
        at: string;
        note?: string;
    }[];
    question?: string;
    answer?: string;
    review?: Review;
    /** when the builder last reported it done: until then a green check isn't sent to review */
    built?: string;
    commit?: string;
    /** land.via "review": its PR, open while the owner reviews it */
    pull?: {
        number: number;
        url: string;
    };
    /** set by older queues (507's `checking`, `verdict`, `notesOnly`): kept as they are */
    [more: string]: unknown;
};
export type Line = {
    lanes: number;
    paused: boolean;
    jobs: Job[];
};
export type AgentCall = {
    role: 'builder' | 'reviewer' | 'second look';
    model: string;
    context: 'fresh' | 'resume';
};
export type NextStep = {
    key: string;
    lane: number;
    stage: Stage;
    /** build / fix: the builder works (fix: send it the findings); review / second-look: start that agent; commit and
     * land: code does them; wait: nothing to do yet */
    action: 'build' | 'fix' | 'review' | 'second-look' | 'commit' | 'land' | 'wait';
    agent?: AgentCall;
    why: string;
};
/** the facts a step is decided from: the lane's last check (green? full? of today's sources?) and its commit */
export type JobFacts = {
    check?: {
        ok: boolean;
        quick?: boolean;
        at: string;
        current: boolean;
    };
    committed?: boolean;
};
/** the builder's model for a kind */
export declare const builderModel: (a: Agents, kind: string) => string;
/**
 * A job's next step (pure):
 * - no green, full, current check: the builder works (fixes, after blocking findings);
 * - green, but the builder hasn't reported built: wait (it may still be editing);
 * - green: a review if none came after this check; blocking findings with a visual one: a second look at those
 *   (the gates re-checked the rest); a pass: the commit (code);
 * - committed after the pass: the landing (code).
 */
export declare function nextStep(j: Job, f: JobFacts, a: Agents): NextStep;
/** the body a job is committed with: the job, the owner's answer after a park, the review */
export declare function commitBody(j: Job): string;
export declare const queuePath: (cfg: Pick<Config, "root" | "line">) => string;
export declare function loadLine(cfg: Pick<Config, 'root' | 'line' | 'lanes'>): Line;
/** written whole, then renamed into place: a reader never sees half a queue */
export declare function saveLine(cfg: Pick<Config, 'root' | 'line'>, l: Line): void;
/**
 * Run `fn` holding the queue's lock (`<queue>.lock`, created exclusively, holding the owner's pid; a lock whose pid is
 * gone is stale and taken over): two `line` commands at once never lose each other's change.
 */
export declare function withLineLock<T>(cfg: Pick<Config, 'root' | 'line'>, fn: () => T | Promise<T>, o?: {
    waitMs?: number;
}): Promise<T>;
export declare function setStage(j: Job, stage: Stage, note?: string): void;
/** add jobs; a key already queued or active is left where it is */
export declare function addJobs(l: Line, keys: string[], o?: {
    kind?: string;
    title?: string;
    note?: string;
    top?: boolean;
}): Job[];
/** the job by key (the latest, when it ran more than once) */
export declare function jobOf(l: Line, key: string | undefined): Job;
export declare function answer(l: Line, j: Job, text: string): void;
/** move a job to position `pos` (1 = next) among the queued ones */
export declare function move(l: Line, j: Job, pos: number): void;
export declare function review(j: Job, verdict: string, o?: {
    visual?: boolean;
    note?: string;
}): void;
export declare function setLanes(l: Line, n: number): void;
type LineCfg = Pick<Config, 'root' | 'main' | 'lanes' | 'land' | 'line' | 'gate' | 'commit' | 'agents'>;
export declare const parkedBranch: (key: string) => string;
/**
 * Save what a lane holds for a job before the lane is reset: its uncommitted work as a `wip` commit and its commits not
 * on main, on `parked/<key>`. Returns the branch, or undefined when the lane holds nothing of its own. Throws (and so
 * refuses the reset) when the work can't be saved.
 */
export declare function saveLaneWork(cfg: LineCfg, n: number, key: string, log?: (s: string) => void): string | undefined;
/** a job's saved work back on its (reset) lane: its commits, the trailing wip commit as uncommitted changes again */
export declare function restoreLaneWork(cfg: LineCfg, n: number, key: string): string | undefined;
/** paths a lane changed that are shared code (not one job's own, by line.private) */
export declare function sharedChanges(cfg: LineCfg, n: number): string[];
/**
 * The next queued job onto lane n (1 … l.lanes): the lane's last holder's work saved, the lane reset to main, the
 * job's own saved work restored, and a note when another lane is editing shared code.
 */
export declare function take(cfg: LineCfg, l: Line, n: number, log?: (s: string) => void): Job | undefined;
/** the lanes `land` must leave alone: every lane a job holds in a stage other than 'committed' */
export declare const unlandable: (cfg: Pick<Config, "lanes">, l: Line) => string[];
/** why a committed job's lane didn't land, from land's reasons */
export declare function waitWhy(cfg: Pick<Config, 'lanes'>, lane: number, waiting: Waiting[]): string;
/** land what the lanes committed; mark those jobs landed and keep their `line.keep` files */
export declare function landLanes(cfg: LineCfg, l: Line, log?: (s: string) => void, waiting?: Waiting[], forge?: Forge): Job[];
/** the PR body of a job: what it is, the owner's answer, the review */
export declare const pullBody: (j: Job) => string;
/**
 * land.via "review": each committed job is proposed as its own PR (review.ts) and its lane freed; the owner reviews and
 * merges it. Its keep files are kept now (the lane goes to the next job).
 */
export declare function proposeLanes(cfg: LineCfg, l: Line, log?: (s: string) => void, waiting?: Waiting[], forge?: Forge): Job[];
/** what the owner did on the open job PRs, applied to the queue: landed, dropped, or back to the line with a brief */
export declare function applyReviews(l: Line, results: PollResult[]): Job[];
/** the tree a checkout's sources would commit as now (tracked and untracked, .gitignore respected), without staging */
export declare function worktreeTree(dir: string): string;
/** the facts of a job on its lane: its last check (and whether it is of the lane's sources as they are now) */
export declare function factsOf(cfg: LineCfg, j: Job): JobFacts;
/**
 * Each active job's next step. Code does the commit (`wb commit` in the lane, with the job's body) and the landing;
 * the stages are written under the queue's lock, the slow parts (the facts, the commit's gates) run outside it.
 */
export declare function next(cfg: LineCfg, o?: {
    log?: (s: string) => void;
    facts?: (j: Job) => JobFacts;
    forge?: Forge;
    retest?: (dir: string, onto: string) => import('./gate.ts').TestRun;
}): Promise<{
    steps: NextStep[];
    landed: Job[];
    reviews: PollResult[];
}>;
export declare function describe(cfg: Pick<Config, 'root' | 'lanes'>, l: Line): string;
export {};
