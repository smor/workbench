/**
 * One permanent issue per night job (smor/workbench#12, points 3 and 6), so the project's "Nuits" view shows how the
 * nights went without asking:
 *
 * - found by a marker in its body (`<!-- wb-night-job: <job> -->`), open or closed, among the repo's `nightly`
 *   issues: its title is free, the owner can rename it;
 * - missing: opened with type Nightly and label `nightly` (the label created if the repo lacks it), pinned, added to
 *   the project with Prochain pas Nuit; found closed: reopened (never closed);
 * - its fields from the last line of the job's history: Résultat Vert or Rouge, Dernière nuit (the night's date where
 *   the Mac is), Tests, Échecs (emptied when the line has no count: a run that failed before its suite, an older
 *   line); Résultat "Pas tourné" when the last night is more than 36 h old, or there is none;
 * - its body, between two markers, a table of the last 14 nights; text outside the markers is the owner's and kept;
 * - a comment only when Résultat changes from the value the project holds (a new issue starts without one).
 */
import type { Item, Night } from '../host.ts';
import type { Change, Snapshot } from '../plan.ts';
import { NEXT_STEP } from './follow.ts';

export const MARK = (job: string) => `<!-- wb-night-job: ${job} -->`;
export const BODY_START = '<!-- wb-night-body -->';
export const BODY_END = '<!-- /wb-night-body -->';
/** a night older than this did not run */
export const STALE_MS = 36 * 3600_000;

export type Result = 'Vert' | 'Rouge' | 'Pas tourné';

const date = (at: string, timeZone: string) => new Date(at).toLocaleDateString('sv-SE', { timeZone });
const home = (p: string) => (process.env.HOME && p.startsWith(`${process.env.HOME}/`) ? `~${p.slice(process.env.HOME.length)}` : p);
/** the report: only the last night's is kept (`latest.md` is rewritten every night), next to the history file */
const nightReport = (n: Night) => `\`${home(n.historyPath.replace(/history\.jsonl$/, 'latest.md'))}\``;

export function result(n: Night, now: Date): Result {
  const last = n.history.at(-1);
  if (!last || now.getTime() - Date.parse(last.at) > STALE_MS) return 'Pas tourné';
  return last.green ? 'Vert' : 'Rouge';
}

/** the body's generated part: what the issue is, then the last 14 nights, newest first */
export function nightBody(n: Night, timeZone: string): string {
  const rows = [...n.history].reverse().map((l, i) => {
    const tip = l.tip ? `[${l.tip}](https://github.com/${n.repo}/commit/${l.tip})` : '—';
    const res = l.green ? '🟢 Vert' : `🔴 Rouge${l.error ? ` (${l.error.replace(/\|/g, '/').slice(0, 80)})` : ''}`;
    return `| ${date(l.at, timeZone)} | ${tip} | ${res} | ${l.tests ?? '—'} | ${l.failures ?? '—'} | ${l.minutes ?? '—'} min | ${i === 0 ? nightReport(n) : '—'} |`;
  });
  return [
    BODY_START,
    `Le job de nuit \`${n.job}\` de ${n.repo}, sur le Mac. \`wb tower\` réécrit ce qui est entre ces deux marques après chaque nuit ; le reste de la description est à toi.`,
    '',
    ...(rows.length
      ? ['| Nuit | Commit | Résultat | Tests | Échecs | Durée | Rapport |', '| --- | --- | --- | --- | --- | --- | --- |', ...rows]
      : [`Aucune nuit dans \`${home(n.historyPath)}\` pour l'instant.`]),
    BODY_END,
  ].join('\n');
}

/** the issue's body with its generated part replaced (or added at the end), the rest kept */
export function withBody(current: string, generated: string): string {
  const a = current.indexOf(BODY_START), b = current.indexOf(BODY_END);
  if (a >= 0 && b > a) return `${current.slice(0, a)}${generated}${current.slice(b + BODY_END.length)}`;
  return `${current.trimEnd()}${current.trim() ? '\n\n' : ''}${generated}`;
}

function comment(r: Result, n: Night, timeZone: string): string {
  const l = n.history.at(-1);
  const night = l ? `la nuit du ${date(l.at, timeZone)}${l.tip ? ` (${l.tip})` : ''}` : '';
  switch (r) {
    case 'Vert': return `🟢 Vert ${night}.`;
    case 'Rouge': return `🔴 Rouge ${night}${typeof l?.failures === 'number' ? ` : ${l.failures} échec${l.failures === 1 ? '' : 's'}` : l?.error ? ` : ${l.error}` : ''}.`;
    case 'Pas tourné': return l ? `⚪ Pas tourné : la dernière nuit date du ${date(l.at, timeZone)}, il y a plus de 36 h.` : `⚪ Pas tourné : aucune nuit dans \`${home(n.historyPath)}\`.`;
  }
}

export function nights(s: Snapshot): Change[] {
  const out: Change[] = [];
  const items = new Map(s.project.items.map((i) => [i.content, i]));
  const labelled = new Set<string>();
  for (const n of s.nights) {
    const r = result(n, s.now);
    const last = n.history.at(-1);
    const fields: [string, string | number | undefined][] = [
      ['Résultat', r],
      ['Dernière nuit', last ? date(last.at, s.timeZone) : undefined],
      ['Tests', typeof last?.tests === 'number' ? last.tests : undefined],
      ['Échecs', typeof last?.failures === 'number' ? last.failures : undefined],
    ];
    const body = nightBody(n, s.timeZone);
    const issue = n.at.issues.find((i) => i.body.includes(MARK(n.job)));
    if (!issue) {
      if (!n.at.label && !labelled.has(n.repo)) { out.push({ kind: 'ensure-label', repo: n.repo, name: 'nightly', color: '5319e7', description: 'A night job, its result or what it found' }); labelled.add(n.repo); }
      const content = `${n.repo} night ${n.job}`;
      out.push(
        { kind: 'create-issue', content, repo: n.repo, title: `Nuit : ${n.job} (${n.repo.split('/')[1]})`, body: `${MARK(n.job)}\n${body}`, labels: ['nightly'], type: 'Nightly' },
        { kind: 'pin', content },
        { kind: 'add-item', content },
        { kind: 'set-field', content, field: NEXT_STEP, to: 'Nuit' },
        ...fields.flatMap(([field, to]): Change[] => (to === undefined ? [] : [{ kind: 'set-field', content, field, to }])),
      );
      continue;
    }
    const content = `${n.repo}#${issue.number}`;
    const item: Item | undefined = items.get(content);
    const next = withBody(issue.body, body);
    if (issue.state === 'closed' || next !== issue.body) out.push({ kind: 'edit-issue', content, ...(next !== issue.body ? { body: next } : {}), ...(issue.state === 'closed' ? { reopen: true } : {}) });
    if (!n.at.pinned.includes(issue.number)) out.push({ kind: 'pin', content });
    // an open issue missing from the project is added by the follow rule; a closed one (reopened here) is not seen there
    if (!item && issue.state === 'closed') out.push({ kind: 'add-item', content }, { kind: 'set-field', content, field: NEXT_STEP, to: 'Nuit' });
    for (const [field, to] of fields) {
      const from = item?.values[field];
      if (to === undefined) { if (from !== undefined && field !== 'Dernière nuit') out.push({ kind: 'clear-field', content, field, from }); }
      else if (from !== to) out.push({ kind: 'set-field', content, field, ...(from !== undefined ? { from } : {}), to });
    }
    const before = item?.values['Résultat'];
    if (before !== undefined && before !== r) out.push({ kind: 'comment', content, body: comment(r, n, s.timeZone) });
  }
  return out;
}
