/** one line per change, as --dry and a real run print it */
export function describe(c) {
    switch (c.kind) {
        case 'add-item': return `${c.content}: add to the project`;
        case 'set-field': return `${c.content} ${c.field}: ${c.from ?? '—'} → ${c.to}`;
    }
}
/** run every change; a failed one is reported and the others still run */
export function apply(host, project, changes) {
    const items = new Map(project.items.map((i) => [i.content, i.itemId]));
    const failed = [];
    let done = 0;
    for (const c of changes) {
        try {
            switch (c.kind) {
                case 'add-item':
                    items.set(c.content, host.addItem(project.id, c.contentId));
                    break;
                case 'set-field': {
                    const itemId = items.get(c.content);
                    if (!itemId)
                        throw new Error('not in the project');
                    const field = project.fields[c.field];
                    if (!field)
                        throw new Error(`the project has no field "${c.field}"`);
                    if (Object.keys(field.options).length && typeof c.to === 'string' && !(c.to in field.options))
                        throw new Error(`"${c.field}" has no option "${c.to}"`);
                    host.setField(project.id, itemId, field, c.to);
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
