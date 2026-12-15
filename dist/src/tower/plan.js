const short = (s) => (s.length > 80 ? `${s.slice(0, 77)}…` : s).replace(/\n/g, ' ');
/** one line per change, as --dry and a real run print it */
export function describe(c) {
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
const slug = (content) => {
    const m = /^(.+)#(\d+)$/.exec(content);
    if (!m)
        throw new Error('no such issue yet');
    return { repo: m[1], number: Number(m[2]) };
};
/** run every change; a failed one is reported and the others still run (those that need it fail too, saying why) */
export function apply(host, project, changes, known = []) {
    const items = new Map(project.items.map((i) => [i.content, i.itemId]));
    const ids = new Map(known.map((k) => [k.content, k.contentId]));
    const alias = new Map();
    const real = (content) => alias.get(content) ?? content;
    const failed = [];
    /** placeholders whose issue could not be opened: what follows on them says so */
    const failedNew = new Set();
    let done = 0;
    for (const c of changes) {
        try {
            if ('content' in c && c.kind !== 'create-issue' && failedNew.has(c.content))
                throw new Error('the issue was not opened');
            switch (c.kind) {
                case 'add-item': {
                    const content = real(c.content);
                    const id = c.contentId ?? ids.get(content);
                    if (!id)
                        throw new Error('no such issue');
                    items.set(content, host.addItem(project.id, id));
                    break;
                }
                case 'set-field': {
                    const itemId = items.get(real(c.content));
                    if (!itemId)
                        throw new Error('not in the project');
                    const field = project.fields[c.field];
                    if (!field)
                        throw new Error(`the project has no field "${c.field}"`);
                    if (Object.keys(field.options).length && !(String(c.to) in field.options))
                        throw new Error(`"${c.field}" has no option "${c.to}"`);
                    host.setField(project.id, itemId, field, c.to);
                    break;
                }
                case 'clear-field': {
                    const itemId = items.get(real(c.content));
                    const field = project.fields[c.field];
                    if (!itemId || !field)
                        throw new Error('not in the project');
                    host.clearField(project.id, itemId, field);
                    break;
                }
                case 'ensure-label':
                    host.createLabel(c.repo, c.name, c.color, c.description);
                    break;
                case 'create-issue': {
                    failedNew.add(c.content);
                    const made = host.createIssue(c.repo, { title: c.title, body: c.body, labels: c.labels, ...(c.type ? { type: c.type } : {}) });
                    const content = `${c.repo}#${made.number}`;
                    alias.set(c.content, content);
                    ids.set(content, made.nodeId);
                    failedNew.delete(c.content);
                    break;
                }
                case 'edit-issue': {
                    const { repo, number } = slug(real(c.content));
                    host.editIssue(repo, number, { ...(c.body !== undefined ? { body: c.body } : {}), ...(c.reopen ? { state: 'open' } : {}) });
                    break;
                }
                case 'pin': {
                    const id = ids.get(real(c.content));
                    if (!id)
                        throw new Error('no such issue');
                    host.pin(id);
                    break;
                }
                case 'comment': {
                    const { repo, number } = slug(real(c.content));
                    host.comment(repo, number, c.body);
                    break;
                }
                case 'status-update':
                    host.statusUpdate(project.id, c.status, c.body);
                    break;
                case 'set-issue-field': {
                    const id = ids.get(real(c.content));
                    if (!id)
                        throw new Error('no such issue');
                    host.setIssueField(id, c.fieldId, c.optionId);
                    break;
                }
            }
            done++;
        }
        catch (e) {
            failed.push({ change: c, error: e instanceof Error ? e.message : String(e) });
        }
    }
    return { done, failed };
}
