/**
 * The tower's changes: rules compute them from a snapshot (pure, no I/O), `--dry` prints them, a real run prints and
 * applies them. A change names its target by content (`smor/507#58`), not by project item, so a rule can add an item
 * and set its fields in the same run: apply resolves the item id, the new one included. An issue created in the run
 * has no number yet: the rule names it by a placeholder (`smor/507 night nightly`), which apply maps to the issue it
 * created, so the changes after it (pin, add, fields) reach it.
 */
import type { Night, Open, Project, TowerHost, Value } from './host.ts';
/** a project status update's status (GitHub's enum) */
export type Status = 'ON_TRACK' | 'AT_RISK' | 'OFF_TRACK';
export type Change = {
    kind: 'add-item';
    content: string;
    contentId?: string;
} | {
    kind: 'set-field';
    content: string;
    field: string;
    from?: Value;
    to: Value;
} | {
    kind: 'clear-field';
    content: string;
    field: string;
    from: Value;
} | {
    kind: 'ensure-label';
    repo: string;
    name: string;
    color: string;
    description: string;
} | {
    kind: 'create-issue';
    content: string;
    repo: string;
    title: string;
    body: string;
    labels: string[];
    type?: string;
} | {
    kind: 'edit-issue';
    content: string;
    body?: string;
    reopen?: boolean;
} | {
    kind: 'pin';
    content: string;
} | {
    kind: 'status-update';
    status: Status;
    body: string;
} | {
    kind: 'set-issue-field';
    content: string;
    field: string;
    fieldId: string;
    to: string;
    optionId: string;
} | {
    kind: 'comment';
    content: string;
    body: string;
};
/**
 * what a rule reads: the project, every open issue and pull request of the tower's repos, each night job's state
 * (its history and its issue), `now`, and the time zone a night's date is told in
 */
export type Snapshot = {
    project: Project;
    open: Open[];
    nights: Night[];
    now: Date;
    timeZone: string;
};
export type Rule = (s: Snapshot) => Change[];
/** one line per change, as --dry and a real run print it */
export declare function describe(c: Change): string;
/** run every change; a failed one is reported and the others still run (those that need it fail too, saying why) */
export declare function apply(host: TowerHost, project: Project, changes: Change[], known?: {
    content: string;
    contentId: string;
}[]): {
    done: number;
    failed: {
        change: Change;
        error: string;
    }[];
};
