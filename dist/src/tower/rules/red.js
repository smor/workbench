import { NEXT_STEP } from "./follow.js";
import { MARK, STALE_MS } from "./nights.js";
export const FLOOD = 20;
const TITLE_MAX = 240;
export const redTitle = (name) => {
    const t = `Nuit rouge : ${name}`.replace(/\s+/g, ' ').trim();
    const cps = [...t]; // by code point: a cut never splits a surrogate pair
    return cps.length > TITLE_MAX ? `${cps.slice(0, TITLE_MAX - 1).join('').trimEnd()}…` : t;
};
/** a night with too many red tests: one issue per job, its title keeps the count, matched whatever the count */
export const floodTitle = (n, job) => `Nuit rouge : ${n} tests (${job})`;
// job names are a-z, 0-9 and - (config.ts refuses others): nothing to escape in the pattern
const isFlood = (title, job) => new RegExp(`^Nuit rouge : \\d+ tests \\(${job.replace(/[^a-z0-9-]/g, '')}\\)$`).test(title);
export const nightMarker = (job, at) => `<!-- wb-night: ${job} ${at} -->`;
const date = (at, timeZone) => new Date(at).toLocaleDateString('sv-SE', { timeZone });
/** the night's red names: its red tests, else its red files */
export function redNames(n) {
    const l = n.history.at(-1);
    if (!l || l.green)
        return [];
    if (l.redTests?.length)
        return l.redTests;
    return (l.red ?? []).map((f) => `${f} (fichier rouge)`);
}
export function red(s) {
    const out = [];
    const seen = new Set();
    for (const n of s.nights) {
        const l = n.history.at(-1);
        if (!l || l.green || s.now.getTime() - Date.parse(l.at) > STALE_MS)
            continue;
        const names = redNames(n);
        if (!names.length)
            continue;
        const night = date(l.at, s.timeZone);
        const marker = nightMarker(n.job, l.at);
        const commit = l.tip ? `[${l.tip}](https://github.com/${n.repo}/commit/${l.tip})` : 'un commit inconnu';
        const nightIssue = n.at.issues.find((i) => i.body.includes(MARK(n.job)));
        const where = `le job de nuit \`${n.job}\` de ${n.repo}${nightIssue ? ` (#${nightIssue.number})` : ''}`;
        const flood = names.length > FLOOD;
        const items = flood
            ? [{ flood: true, title: floodTitle(names.length, n.job), body: `${names.length} tests rouges la nuit du ${night}, sur ${commit}, dans ${where}. Trop pour une issue chacun : une installation cassée rend souvent tout rouge.\n\n${names.map((x) => `- \`${x}\``).join('\n')}` }]
            : names.map((x) => ({ title: redTitle(x), body: `Rouge la nuit du ${night}, sur ${commit}, dans ${where}.\n\nLe test : \`${x}\`\n\nOuverte par \`wb tower\` ; la PR qui le répare la ferme (\`Fixes #…\`).` }));
        for (const it of items) {
            if (seen.has(`${n.repo}\0${it.title}`))
                continue;
            seen.add(`${n.repo}\0${it.title}`);
            const open = n.at.issues.find((i) => i.state === 'open' && (it.flood ? isFlood(i.title, n.job) : i.title === it.title));
            if (open) {
                const content = `${n.repo}#${open.number}`;
                if (!open.body.includes(marker) && !open.comments.some((c) => c.includes(marker))) {
                    out.push({ kind: 'comment', content, body: `Encore rouge la nuit du ${night}, sur ${commit}${it.flood ? ` : ${names.length} tests` : ''}.\n\n${marker}` });
                }
                const p0 = n.at.priority?.options.P0;
                if (!open.priority && n.at.priority && p0)
                    out.push({ kind: 'set-issue-field', content, field: 'Priority', fieldId: n.at.priority.id, to: 'P0', optionId: p0 });
                continue;
            }
            const content = `${n.repo} red ${it.title}`;
            out.push({ kind: 'create-issue', content, repo: n.repo, title: it.title, body: `${it.body}\n\n${marker}`, labels: ['nightly'], type: 'Bug' });
            const p0 = n.at.priority?.options.P0;
            if (n.at.priority && p0)
                out.push({ kind: 'set-issue-field', content, field: 'Priority', fieldId: n.at.priority.id, to: 'P0', optionId: p0 });
            out.push({ kind: 'add-item', content }, { kind: 'set-field', content, field: NEXT_STEP, to: 'Nuit' });
        }
    }
    return out;
}
