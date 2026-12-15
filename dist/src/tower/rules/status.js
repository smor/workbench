import { result } from "./nights.js";
const name = (n) => `${n.repo.split('/')[1]} ${n.job}`;
const failures = (k) => (typeof k === 'number' && k > 0 ? ` (${k} échec${k > 1 ? 's' : ''})` : '');
/** a job's word in the line, and what it weighs: 2 off track, 1 at risk, 0 on track */
const day = (at, timeZone) => new Date(at).toLocaleDateString('sv-SE', { timeZone });
const dayBefore = (d) => { const t = new Date(`${d}T12:00:00Z`); t.setUTCDate(t.getUTCDate() - 1); return t.toISOString().slice(0, 10); };
export function jobState(n, now, timeZone) {
    const r = result(n, now);
    if (r === 'Pas tourné')
        return { text: `${name(n)} : pas tourné`, weight: 2 };
    if (r === 'Vert')
        return { text: `${name(n)} : vert`, weight: 0 };
    const last = n.history.at(-1), before = n.history.at(-2);
    // red the night before too: the line before is red and dated the previous day (a gap or a rerun the same night is not)
    const twice = !!last && !!before && !before.green && day(before.at, timeZone) === dayBefore(day(last.at, timeZone));
    return { text: `${name(n)} : rouge${twice ? ' 2 nuits de suite' : ''}${failures(last?.failures ?? last?.red?.length)}`, weight: twice ? 2 : 1 };
}
export function projectStatus(s) {
    if (!s.nights.length)
        return undefined;
    const states = s.nights.map((n) => jobState(n, s.now, s.timeZone));
    // the worst first, so the line starts with what needs looking at
    const body = [...states].sort((a, b) => b.weight - a.weight).map((x) => x.text).join(' · ');
    const worst = Math.max(...states.map((x) => x.weight));
    return { status: worst === 2 ? 'OFF_TRACK' : worst === 1 ? 'AT_RISK' : 'ON_TRACK', body };
}
export function status(s) {
    const now = projectStatus(s);
    if (!now)
        return [];
    const last = s.project.status;
    if (last && last.status === now.status && last.body.trim() === now.body)
        return [];
    return [{ kind: 'status-update', ...now }];
}
