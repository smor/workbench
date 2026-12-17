/**
 * `wb dispatch`'s queue (smor/workbench#12, phase 2, points 9 to 11): which issue the Mac takes next, and why each
 * other one waits. Pure: the read is in host.ts.
 *
 * - Candidates: open issues carrying both `ready-for-agent` (the owner's visa) and `go` (start now).
 * - Taken only if the owner added both labels (the last time each was added) and the issue carries none of the
 *   labels below; `research` is taken like any task (the owner's decision, 2026-12-16): its job is the study.
 * - Order: Priority P0, P1, P2, P3, none; then the oldest; then the order of `tower.repos`.
 * - A `milestone` (the Effort issue field, the issue's Size in AGENTS.md) is not taken: it is planned in phases with GSD and built phase by phase (AGENTS.md).
 * - An issue with an open PR (`Fixes #n`, or the job's own branch) is not taken: its work waits for the owner's merge (#36).
 * - One issue carrying `taken:local` anywhere: the Mac is busy and every candidate waits (1 agent on the Mac, the
 *   owner's decision of 2026-12-15). A `heavy` issue also waits while the governor has no free slot.
 */
export type Candidate = {
    repo: string;
    number: number;
    title: string;
    labels: string[];
    priority?: string;
    /** the Effort issue field: `small` or `milestone` */
    effort?: string;
    created: string;
    /** who added each label the last time it was added, and whether it was removed since */
    labelledBy: Record<string, string | undefined>;
    /** an open PR for this issue, by dispatch or by hand (host.ts `prFor`): the issue is not taken again (#36) */
    pr?: {
        number: number;
        url: string;
    };
};
export type Wait = {
    candidate: Candidate;
    reason: string;
};
export type Queue = {
    take?: Candidate;
    waits: Wait[];
    busy?: string;
};
/** labels that keep an issue from the Mac, with the reason printed */
export declare const SKIP: [label: string, reason: string][];
export declare const ref: (c: Pick<Candidate, "repo" | "number">) => string;
/** `running`: the open issues carrying `taken:local` in every repo, candidates or not (`go` may have been removed) */
/** `local`: the repos this machine can run (`dispatch.repos`); when given, an issue of another repo waits */
export declare function queue(candidates: Candidate[], o: {
    owner: string;
    repos: string[];
    slotsFree: boolean | (() => boolean);
    running: string[];
    local?: string[];
}): Queue;
/** one line per candidate: the one taken, then each wait with its reason */
export declare function describeQueue(q: Queue): string[];
