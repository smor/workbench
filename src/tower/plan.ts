/**
 * The tower's changes: rules compute them from a snapshot (pure, no I/O), `--dry` prints them, a real run prints and
 * applies them. A change names its target by content (`smor/507#58`), not by project item, so a rule can add an item
 * and set its fields in the same run: apply resolves the item id, the new one included.
 */
import type { Open, Project, TowerHost, Value } from './host.ts';

export type Change =
  | { kind: 'add-item'; content: string; contentId: string }
  | { kind: 'set-field'; content: string; field: string; from?: Value; to: Value };

/** what a rule reads: the project and every open issue and pull request of the tower's repos, at `now` */
export type Snapshot = { project: Project; open: Open[]; now: Date };

export type Rule = (s: Snapshot) => Change[];

/** one line per change, as --dry and a real run print it */
export function describe(c: Change): string {
  switch (c.kind) {
    case 'add-item': return `${c.content}: add to the project`;
    case 'set-field': return `${c.content} ${c.field}: ${c.from ?? '—'} → ${c.to}`;
  }
}

/** run every change; a failed one is reported and the others still run */
export function apply(host: TowerHost, project: Project, changes: Change[]): { done: number; failed: { change: Change; error: string }[] } {
  const items = new Map(project.items.map((i) => [i.content, i.itemId]));
  const failed: { change: Change; error: string }[] = [];
  let done = 0;
  for (const c of changes) {
    try {
      switch (c.kind) {
        case 'add-item': items.set(c.content, host.addItem(project.id, c.contentId)); break;
        case 'set-field': {
          const itemId = items.get(c.content);
          if (!itemId) throw new Error('not in the project');
          const field = project.fields[c.field];
          if (!field) throw new Error(`the project has no field "${c.field}"`);
          if (Object.keys(field.options).length && typeof c.to === 'string' && !(c.to in field.options)) throw new Error(`"${c.field}" has no option "${c.to}"`);
          host.setField(project.id, itemId, field, c.to);
          break;
        }
      }
      done++;
    } catch (e) {
      failed.push({ change: c, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return { done, failed };
}
