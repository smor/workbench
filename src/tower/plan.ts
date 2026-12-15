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

export type Change =
  | { kind: 'add-item'; content: string; contentId?: string }
  | { kind: 'set-field'; content: string; field: string; from?: Value; to: Value }
  | { kind: 'clear-field'; content: string; field: string; from: Value }
  | { kind: 'ensure-label'; repo: string; name: string; color: string; description: string }
  | { kind: 'create-issue'; content: string; repo: string; title: string; body: string; labels: string[]; type?: string }
  | { kind: 'edit-issue'; content: string; body?: string; reopen?: boolean }
  | { kind: 'pin'; content: string }
  | { kind: 'status-update'; status: Status; body: string }
  | { kind: 'set-issue-field'; content: string; field: string; fieldId: string; to: string; optionId: string }
  | { kind: 'comment'; content: string; body: string };

/**
 * what a rule reads: the project, every open issue and pull request of the tower's repos, each night job's state
 * (its history and its issue), `now`, and the time zone a night's date is told in
 */
export type Snapshot = { project: Project; open: Open[]; nights: Night[]; now: Date; timeZone: string };

export type Rule = (s: Snapshot) => Change[];

const short = (s: string) => (s.length > 80 ? `${s.slice(0, 77)}…` : s).replace(/\n/g, ' ');

/** one line per change, as --dry and a real run print it */
export function describe(c: Change): string {
  switch (c.kind) {
    case 'add-item': return `${c.content}: add to the project`;
    case 'set-field': return `${c.content} ${c.field}: ${c.from ?? '—'} → ${c.to}`;
    case 'clear-field': return `${c.content} ${c.field}: ${c.from} → —`;
    case 'ensure-label': return `${c.repo}: create the label ${c.name}`;
    case 'create-issue': return `${c.repo}: open "${c.title}" (${[...c.labels, ...(c.type ? [`type ${c.type}`] : [])].join(', ')})`;
    case 'edit-issue': return `${c.content}: ${[c.reopen ? 'reopen' : '', c.body !== undefined ? 'rewrite its body' : ''].filter(Boolean).join(', ')}`;
    case 'pin': return `${c.content}: pin`;
    case 'status-update': return `project status: ${c.status} "${c.body}"`;
    case 'set-issue-field': return `${c.content} ${c.field}: ${c.to}`;
    case 'comment': return `${c.content}: comment "${short(c.body)}"`;
  }
}

const slug = (content: string) => {
  const m = /^(.+)#(\d+)$/.exec(content);
  if (!m) throw new Error('no such issue yet');
  return { repo: m[1]!, number: Number(m[2]) };
};

/** run every change; a failed one is reported and the others still run (those that need it fail too, saying why) */
export function apply(host: TowerHost, project: Project, changes: Change[], known: { content: string; contentId: string }[] = []): { done: number; failed: { change: Change; error: string }[] } {
  const items = new Map(project.items.map((i) => [i.content, i.itemId]));
  const ids = new Map(known.map((k) => [k.content, k.contentId]));
  const alias = new Map<string, string>();
  const real = (content: string) => alias.get(content) ?? content;
  const failed: { change: Change; error: string }[] = [];
  /** placeholders whose issue could not be opened: what follows on them says so */
  const failedNew = new Set<string>();
  let done = 0;
  for (const c of changes) {
    try {
      if ('content' in c && c.kind !== 'create-issue' && failedNew.has(c.content)) throw new Error('the issue was not opened');
      switch (c.kind) {
        case 'add-item': {
          const content = real(c.content);
          const id = c.contentId ?? ids.get(content);
          if (!id) throw new Error('no such issue');
          items.set(content, host.addItem(project.id, id));
          break;
        }
        case 'set-field': {
          const itemId = items.get(real(c.content));
          if (!itemId) throw new Error('not in the project');
          const field = project.fields[c.field];
          if (!field) throw new Error(`the project has no field "${c.field}"`);
          if (Object.keys(field.options).length && !(String(c.to) in field.options)) throw new Error(`"${c.field}" has no option "${c.to}"`);
          host.setField(project.id, itemId, field, c.to);
          break;
        }
        case 'clear-field': {
          const itemId = items.get(real(c.content));
          const field = project.fields[c.field];
          if (!itemId || !field) throw new Error('not in the project');
          host.clearField(project.id, itemId, field);
          break;
        }
    case 'ensure-label': host.createLabel(c.repo, c.name, c.color, c.description); break;
        case 'create-issue': {
          failedNew.add(c.content);
          const made = host.createIssue(c.repo, { title: c.title, body: c.body, labels: c.labels, ...(c.type ? { type: c.type } : {}) });
          const content = `${c.repo}#${made.number}`;
          alias.set(c.content, content);
          ids.set(content, made.nodeId);
          failedNew.delete(c.content);
          break;
        }
        case 'edit-issue': { const { repo, number } = slug(real(c.content)); host.editIssue(repo, number, { ...(c.body !== undefined ? { body: c.body } : {}), ...(c.reopen ? { state: 'open' as const } : {}) }); break; }
        case 'pin': {
          const id = ids.get(real(c.content));
          if (!id) throw new Error('no such issue');
          host.pin(id);
          break;
        }
        case 'comment': { const { repo, number } = slug(real(c.content)); host.comment(repo, number, c.body); break; }
        case 'status-update': host.statusUpdate(project.id, c.status, c.body); break;
        case 'set-issue-field': {
          const id = ids.get(real(c.content));
          if (!id) throw new Error('no such issue');
          host.setIssueField(id, c.fieldId, c.optionId);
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
