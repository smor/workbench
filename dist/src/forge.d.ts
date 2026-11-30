export type IssueState = 'OPEN' | 'CLOSED';
export type MergeMethod = 'rebase' | 'merge' | 'squash';
export type PullState = {
    state: 'open' | 'closed';
    merged: boolean;
    head: string;
    url: string;
    behind: boolean;
    author?: string;
};
/** one piece of the owner's review: a review (its verdict and summary), a comment on a line, or a comment on the PR */
export type Feedback = {
    id: string;
    kind: 'review' | 'line' | 'comment';
    author: string;
    at: string;
    body: string;
    state?: string;
    path?: string;
    line?: number;
    url: string;
};
export type Forge = {
    /** every issue's state in these repos (`owner/name`), keyed `owner/name#n`; undefined when the host can't be reached */
    issueStates(repos: string[]): Record<string, IssueState> | undefined;
    /** open a pull request; its number and page, or why not */
    openPull(repo: string, p: {
        head: string;
        base: string;
        title: string;
        body: string;
    }): {
        number: number;
        url: string;
    } | {
        error: string;
    };
    /** a pull request's state; undefined when the host can't be reached */
    pull(repo: string, n: number): PullState | undefined;
    /** merge it now if the host allows (its required checks passed); why not otherwise */
    merge(repo: string, n: number, o: {
        method: MergeMethod;
        sha: string;
    }): {
        ok: true;
    } | {
        ok: false;
        why: string;
    };
    /** ask the host to merge it once its checks pass; false when the repo doesn't allow auto-merge */
    autoMerge(repo: string, n: number, method: MergeMethod): boolean;
    /** close it unmerged, with a comment, and delete its branch */
    close(repo: string, n: number, branch: string, comment: string): void;
    /** the open PR whose head is this branch, if any */
    findPull(repo: string, branch: string): {
        number: number;
        url: string;
    } | undefined;
    /** replace its body (and title) */
    updatePull(repo: string, n: number, p: {
        title?: string;
        body: string;
    }): boolean;
    /** a comment on the PR */
    comment(repo: string, n: number, body: string): boolean;
    /** everything said on it after `since` (ISO time): reviews, line comments, comments; undefined when unreachable */
    feedback(repo: string, n: number, since: string): Feedback[] | undefined;
};
type Run = (args: string[]) => {
    status: number | null;
    stdout: string;
    stderr?: string;
};
export declare function github(run?: Run): Forge;
export {};
