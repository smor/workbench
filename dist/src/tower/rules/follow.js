export const NEXT_STEP = 'Prochain pas';
export function nextStep(o, item, owner) {
    const has = (...l) => l.some((x) => o.labels.includes(x));
    if (has('needs-author', 'where:owner') || (o.kind === 'pull' && (o.reviewers.includes(owner) || !o.draft)) || item?.values.Status === 'In review')
        return 'Moi';
    if (has('ready-for-agent'))
        return 'Agent';
    if (has('blocked', 'request'))
        return 'Autre dépôt';
    if (o.type === 'Nightly' || has('nightly'))
        return 'Nuit';
    return 'Rien';
}
/** add what the project lacks, then set Prochain pas where it differs */
export const follow = (owner) => (s) => {
    const items = new Map(s.project.items.map((i) => [i.content, i]));
    const out = [];
    for (const o of s.open) {
        const item = items.get(o.content);
        if (!item)
            out.push({ kind: 'add-item', content: o.content, contentId: o.contentId });
        const to = nextStep(o, item, owner);
        const from = item?.values[NEXT_STEP];
        if (from !== to)
            out.push({ kind: 'set-field', content: o.content, field: NEXT_STEP, ...(from !== undefined ? { from } : {}), to });
    }
    return out;
};
