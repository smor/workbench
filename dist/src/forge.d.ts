export type IssueState = 'OPEN' | 'CLOSED';
export type MergeMethod = 'rebase' | 'merge' | 'squash';
export type PullState = {
    state: 'open' | 'closed';
    merged: boolean;
    head: string;
    url: string;
    behind: boolean;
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
};
export type Run = (args: string[]) => {
    status: number | null;
    stdout: string;
    stderr?: string;
};
export declare const gh: Run;
/** the host's message out of a failed `gh api` call (its JSON body on stdout, or gh's own line on stderr) */
export declare const why: (r: {
    stdout: string;
    stderr?: string;
}) => string;
export declare function github(run?: Run): Forge;
