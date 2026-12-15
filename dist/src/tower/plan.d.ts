/**
 * The tower's changes: rules compute them from a snapshot (pure, no I/O), `--dry` prints them, a real run prints and
 * applies them. A change names its target by content (`smor/507#58`), not by project item, so a rule can add an item
 * and set its fields in the same run: apply resolves the item id, the new one included.
 */
import type { Open, Project, TowerHost, Value } from './host.ts';
export type Change = {
    kind: 'add-item';
    content: string;
    contentId: string;
} | {
    kind: 'set-field';
    content: string;
    field: string;
    from?: Value;
    to: Value;
};
/** what a rule reads: the project and every open issue and pull request of the tower's repos, at `now` */
export type Snapshot = {
    project: Project;
    open: Open[];
    now: Date;
};
export type Rule = (s: Snapshot) => Change[];
/** one line per change, as --dry and a real run print it */
export declare function describe(c: Change): string;
/** run every change; a failed one is reported and the others still run */
export declare function apply(host: TowerHost, project: Project, changes: Change[]): {
    done: number;
    failed: {
        change: Change;
        error: string;
    }[];
};
