/**
 * What `wb tower` asks of GitHub, behind one port (`TowerHost`), so the rules never touch `gh` and the tests replay
 * answers (test/fake-github.ts). Reads: the project (GraphQL, its items paginated by 100) and each repo's open issues
 * and pull requests (REST). Writes (GraphQL mutations) are added by the phase that first needs each
 * (.planning/ROADMAP.md): adding an item and setting a field come with phase 2.
 *
 * The project is read as a user's project (`user(login).projectV2`): the repos' owner is a user today.
 */
import { type Run } from '../forge.ts';
/** a field value as the project holds it: a single select's option name, a date (YYYY-MM-DD), a number, a text */
export type Value = string | number;
export type Field = {
    id: string;
    name: string;
    type: string;
    options: Record<string, string>;
};
export type Item = {
    /** the project item's id */
    itemId: string;
    /** `owner/name#n` */
    content: string;
    /** the issue's or pull request's node id */
    contentId: string;
    kind: 'issue' | 'pull';
    state: 'open' | 'closed' | 'merged';
    /** field name → value, for the fields that have one */
    values: Record<string, Value>;
};
/** the project's last status update */
export type ProjectStatus = {
    status: string;
    body: string;
};
export type Project = {
    id: string;
    title: string;
    fields: Record<string, Field>;
    items: Item[];
    status?: ProjectStatus;
};
/** an open issue or pull request of a repo, as the rules read it */
export type Open = {
    /** `owner/name#n` */
    content: string;
    contentId: string;
    repo: string;
    number: number;
    kind: 'issue' | 'pull';
    title: string;
    labels: string[];
    /** the issue type's name (Task, Bug, Feature, Nightly); undefined for none and for pull requests */
    type?: string;
    author: string;
    created: string;
    /** pull requests: the logins asked for a review */
    reviewers: string[];
    /** pull requests: a draft (still being built) */
    draft?: boolean;
};
/** one night as its job appends it to its history file (wb nightly's line; older lines lack the counts) */
export type NightLine = {
    at: string;
    ref?: string;
    tip: string | null;
    green: boolean;
    minutes: number | null;
    files?: number | null;
    red?: string[] | null;
    tests?: number | null;
    failures?: number | null;
    redTests?: string[] | null;
    report?: string;
    error?: string;
};
/** an issue labelled `nightly`, open or closed, with its last comments and its Priority */
export type NightIssue = {
    number: number;
    nodeId: string;
    state: 'open' | 'closed';
    title: string;
    body: string;
    comments: string[];
    priority?: string;
};
/** an issue field of the repo's owner (Priority): its id and its options' ids by name */
export type IssueField = {
    id: string;
    options: Record<string, string>;
};
/**
 * what a repo holds for its night jobs: whether the `nightly` label exists, its pinned issues, its `nightly` issues
 * (the 100 open ones updated last: a night issue is updated every night; and the 30 closed ones updated last: a closed night issue to reopen), its Priority field
 */
export type NightRepo = {
    label: boolean;
    pinned: number[];
    issues: NightIssue[];
    priority?: IssueField;
};
/** a night job's state for the rules: its config, its last nights (oldest first), its repo's night issues */
export type Night = {
    repo: string;
    job: string;
    historyPath: string;
    history: NightLine[];
    at: NightRepo;
};
export type TowerHost = {
    project(owner: string, number: number): Project;
    openItems(repo: string): Open[];
    nightRepo(repo: string): NightRepo;
    addItem(projectId: string, contentId: string): string;
    setField(projectId: string, itemId: string, field: Field, value: Value): void;
    clearField(projectId: string, itemId: string, field: Field): void;
    createLabel(repo: string, name: string, color: string, description: string): void;
    createIssue(repo: string, i: {
        title: string;
        body: string;
        labels: string[];
        type?: string;
    }): {
        number: number;
        nodeId: string;
    };
    editIssue(repo: string, number: number, e: {
        body?: string;
        state?: 'open';
    }): void;
    comment(repo: string, number: number, body: string): void;
    pin(issueId: string): void;
    /** set a single-select issue field (Priority) on an issue */
    setIssueField(issueId: string, fieldId: string, optionId: string): void;
    /** post the project's status update */
    statusUpdate(projectId: string, status: string, body: string): void;
};
/** a read that failed: the run stops before any write */
export declare class ReadError extends Error {
}
export declare const PROJECT_QUERY = "query TowerProject($owner: String!, $number: Int!, $endCursor: String) {\n  user(login: $owner) {\n    projectV2(number: $number) {\n      id title\n      statusUpdates(first: 1, orderBy: { field: CREATED_AT, direction: DESC }) { nodes { status body } }\n      fields(first: 50) { nodes { ... on ProjectV2FieldCommon { id name dataType } ... on ProjectV2SingleSelectField { options { id name } } } }\n      items(first: 100, after: $endCursor) {\n        pageInfo { hasNextPage endCursor }\n        nodes {\n          id\n          content { __typename ... on Issue { id number state repository { nameWithOwner } } ... on PullRequest { id number state repository { nameWithOwner } } }\n          fieldValues(first: 30) { nodes { __typename\n            ... on ProjectV2ItemFieldSingleSelectValue { name field { ... on ProjectV2FieldCommon { name } } }\n            ... on ProjectV2ItemFieldDateValue { date field { ... on ProjectV2FieldCommon { name } } }\n            ... on ProjectV2ItemFieldNumberValue { number field { ... on ProjectV2FieldCommon { name } } }\n            ... on ProjectV2ItemFieldTextValue { text field { ... on ProjectV2FieldCommon { name } } } } }\n        }\n      }\n    }\n  }\n}";
/** the project's answer pages (gh --paginate --slurp) → Project; drafts and items without content are skipped */
export declare function parseProject(pages: unknown): Project;
/** a repo's open issues and pull requests (both from the issues list; reviewers from the pulls list) */
export declare function parseOpen(repo: string, issuePages: unknown, pullPages: unknown): Open[];
export declare const NIGHT_QUERY = "query TowerNights($owner: String!, $name: String!) {\n  repository(owner: $owner, name: $name) {\n    label(name: \"nightly\") { id }\n    pinnedIssues(first: 10) { nodes { issue { number } } }\n    open: issues(first: 100, labels: [\"nightly\"], states: [OPEN], orderBy: { field: UPDATED_AT, direction: DESC }) { nodes { ...TowerNightIssue } }\n    closed: issues(first: 30, labels: [\"nightly\"], states: [CLOSED], orderBy: { field: UPDATED_AT, direction: DESC }) { nodes { ...TowerNightIssue } }\n    issueFields(first: 50) { nodes { ... on IssueFieldSingleSelect { id name options { id name } } } }\n  }\n}\nfragment TowerNightIssue on Issue {\n  number id state title body\n  comments(last: 30) { nodes { body } }\n  issueFieldValues(first: 10) { nodes { ... on IssueFieldSingleSelectValue { name field { ... on IssueFieldSingleSelect { name } } } } }\n}";
export declare function parseNightRepo(j: unknown): NightRepo;
export declare const CLEAR_FIELD = "mutation TowerClearField($project: ID!, $item: ID!, $field: ID!) {\n  clearProjectV2ItemFieldValue(input: { projectId: $project, itemId: $item, fieldId: $field }) { projectV2Item { id } }\n}";
export declare const SET_ISSUE_FIELD = "mutation TowerSetIssueField($issue: ID!, $field: ID!, $option: ID!) {\n  setIssueFieldValue(input: { issueId: $issue, issueFields: [{ fieldId: $field, singleSelectOptionId: $option }] }) { issue { number } }\n}";
export declare const STATUS_UPDATE = "mutation TowerStatusUpdate($project: ID!, $status: ProjectV2StatusUpdateStatus!, $body: String!) {\n  createProjectV2StatusUpdate(input: { projectId: $project, status: $status, body: $body }) { statusUpdate { id } }\n}";
export declare const PIN = "mutation TowerPin($id: ID!) { pinIssue(input: { issueId: $id }) { issue { id } } }";
export declare const ADD_ITEM = "mutation TowerAddItem($project: ID!, $content: ID!) {\n  addProjectV2ItemById(input: { projectId: $project, contentId: $content }) { item { id } }\n}";
export declare const setFieldMutation: (fieldType: string) => string;
export declare function githubTower(run?: Run): TowerHost;
