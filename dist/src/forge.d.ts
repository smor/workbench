export type IssueState = 'OPEN' | 'CLOSED';
export type Forge = {
    /** every issue's state in these repos (`owner/name`), keyed `owner/name#n`; undefined when the host can't be reached */
    issueStates(repos: string[]): Record<string, IssueState> | undefined;
};
type Run = (args: string[]) => {
    status: number | null;
    stdout: string;
};
export declare function github(run?: Run): Forge;
export {};
