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
export type Project = {
    id: string;
    title: string;
    fields: Record<string, Field>;
    items: Item[];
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
export type TowerHost = {
    project(owner: string, number: number): Project;
    openItems(repo: string): Open[];
    addItem(projectId: string, contentId: string): string;
    setField(projectId: string, itemId: string, field: Field, value: Value): void;
};
/** a read that failed: the run stops before any write */
export declare class ReadError extends Error {
}
export declare const PROJECT_QUERY = "query TowerProject($owner: String!, $number: Int!, $endCursor: String) {\n  user(login: $owner) {\n    projectV2(number: $number) {\n      id title\n      fields(first: 50) { nodes { ... on ProjectV2FieldCommon { id name dataType } ... on ProjectV2SingleSelectField { options { id name } } } }\n      items(first: 100, after: $endCursor) {\n        pageInfo { hasNextPage endCursor }\n        nodes {\n          id\n          content { __typename ... on Issue { id number state repository { nameWithOwner } } ... on PullRequest { id number state repository { nameWithOwner } } }\n          fieldValues(first: 30) { nodes { __typename\n            ... on ProjectV2ItemFieldSingleSelectValue { name field { ... on ProjectV2FieldCommon { name } } }\n            ... on ProjectV2ItemFieldDateValue { date field { ... on ProjectV2FieldCommon { name } } }\n            ... on ProjectV2ItemFieldNumberValue { number field { ... on ProjectV2FieldCommon { name } } }\n            ... on ProjectV2ItemFieldTextValue { text field { ... on ProjectV2FieldCommon { name } } } } }\n        }\n      }\n    }\n  }\n}";
/** the project's answer pages (gh --paginate --slurp) → Project; drafts and items without content are skipped */
export declare function parseProject(pages: unknown): Project;
/** a repo's open issues and pull requests (both from the issues list; reviewers from the pulls list) */
export declare function parseOpen(repo: string, issuePages: unknown, pullPages: unknown): Open[];
export declare const ADD_ITEM = "mutation TowerAddItem($project: ID!, $content: ID!) {\n  addProjectV2ItemById(input: { projectId: $project, contentId: $content }) { item { id } }\n}";
export declare const setFieldMutation: (fieldType: string) => string;
export declare function githubTower(run?: Run): TowerHost;
