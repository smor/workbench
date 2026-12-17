export type Usage = {
    model: string;
    in: number;
    out: number;
    cacheRead: number;
    cacheWrite: number;
    usd: number;
    ms: number;
};
export type CostLine = Usage & {
    role: string;
};
/**
 * The use one `claude -p --output-format json` answer reports: one entry per model in `modelUsage` (its tokens and
 * `costUSD`), the run's wall time (`duration_ms`) given to the first; with no `modelUsage`, the totals of `usage` and
 * `total_cost_usd` under the model asked for. Nothing used (no tokens, no cost): no entry.
 */
export declare function usageOf(out: unknown, asked: string): Usage[];
export declare const costFile: (root: string, key: string) => string;
/** one agent run's use, appended to its job's file */
export declare function recordCost(root: string, key: string, role: string, use: Usage[]): void;
export declare function readCost(root: string, key: string): CostLine[];
/** the job's `Agent-Cost:` trailers: one per role and model, in the order first used */
export declare function costTrailers(lines: CostLine[], kind: string): string[];
export type Cost = {
    role: string;
    model: string;
    kind: string;
    in: number;
    out: number;
    cacheRead: number;
    cacheWrite: number;
    usd: number;
    min: number;
};
/** one `Agent-Cost:` value read back, or undefined when it is not one */
export declare function parseCost(value: string): Cost | undefined;
/** the default kinds of work, by the paths a job changes; a repo sets its own in `cost.kinds` (its order breaks ties) */
export declare const KINDS: Record<string, string[]>;
/** the job's kind: the kind most of its changed files belong to; none: `code` */
export declare function kindOf(files: string[], kinds?: Record<string, string[]>): string;
export type Commit = {
    sha: string;
    date: string;
    task?: string;
    pr?: number;
    costs: Cost[];
};
/**
 * The commits of `ref` in one month (`YYYY-MM`, by committer date, UTC) that carry `Agent-Cost:` trailers, each with its
 * task (`Task:`, else the issue its subject names) and the PR that merged it (the merge commit's `Merge pull request #n`,
 * else a squash's `(#n)` at the end of the subject).
 */
export declare function costCommits(root: string, month: string, ref?: string): Commit[];
/** the month's report, in Markdown: the totals, then per issue, kind, model and merged PR, most expensive first */
export declare function costReport(commits: Commit[], month: string): string;
