/**
 * What `wb dispatch` reads from GitHub, through `gh` (the owner's user token on the Mac): per repo, the open issues
 * labelled `go` with their labels, Priority and who added each label, the open issues carrying `taken:local`, and the
 * open PRs (to find the one that already carries an issue's work, #36).
 * One GraphQL call per repo (#12 said the REST issue-field API: GraphQL gives the same values in one call).
 */
import { type Run } from '../forge.ts';
import type { Candidate } from './queue.ts';
export type DispatchHost = {
    /** the repo's open issues labelled `go`, and its open issues carrying `taken:local` */
    read(repo: string): {
        candidates: Candidate[];
        running: number[];
    };
    addLabel(repo: string, number: number, label: string): void;
    removeLabel(repo: string, number: number, label: string): void;
    comment(repo: string, number: number, body: string): void;
    /** the issue's labels now (read before each step of a job: the owner steers with them) */
    labels(repo: string, number: number): string[];
};
export declare const CANDIDATES_QUERY = "query DispatchCandidates($owner: String!, $name: String!) {\n  repository(owner: $owner, name: $name) {\n    go: issues(first: 100, labels: [\"go\"], states: OPEN, orderBy: { field: CREATED_AT, direction: ASC }) { nodes {\n      number title createdAt\n      labels(first: 50) { nodes { name } }\n      issueFieldValues(first: 10) { nodes { ... on IssueFieldSingleSelectValue { name field { ... on IssueFieldSingleSelect { name } } } } }\n      timelineItems(itemTypes: [LABELED_EVENT, UNLABELED_EVENT], last: 100) { nodes {\n        __typename\n        ... on LabeledEvent { label { name } actor { login } }\n        ... on UnlabeledEvent { label { name } actor { login } }\n      } }\n    } }\n    taken: issues(first: 20, labels: [\"taken:local\"], states: OPEN) { nodes { number } }\n    pulls: pullRequests(first: 100, states: OPEN) { nodes { number url headRefName body } }\n  }\n}";
export type OpenPr = {
    number: number;
    url: string;
    headRefName: string;
    body?: string | null;
};
/**
 * The open PR that carries an issue's work (#36): one whose body closes it (`Fixes #n`, `Closes: #n`, `Resolves owner/repo#n`,
 * any case), or whose head branch is the one dispatch pushes (`issue/<n>-…`) or the one a parked job keeps
 * (`parked/issue-<n>`). A PR opened by hand for a job dispatch parked is found the same way as dispatch's own.
 */
export declare function prFor(n: number, prs: OpenPr[], repo?: string): {
    number: number;
    url: string;
} | undefined;
/** who added each label the last time, undefined when it was removed after (or never seen in the last 100 events) */
export declare function labelledBy(events: {
    __typename: string;
    label?: {
        name: string;
    } | null;
    actor?: {
        login: string;
    } | null;
}[]): Record<string, string | undefined>;
export declare function parseCandidates(repo: string, answer: unknown): {
    candidates: Candidate[];
    running: number[];
};
export declare function githubDispatch(run?: Run): DispatchHost;
