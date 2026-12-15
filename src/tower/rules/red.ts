/**
 * "Nuit rouge" issues (smor/workbench#12, point 4): each red test of the last night, when that night is less than
 * 36 h old, has one open issue the owner sees, in P0.
 *
 * - Title `Nuit rouge : ‹test›` (cut to 240 characters), matched exactly among the repo's open `nightly` issues. A
 *   closed one does not count: a test red again after its fix opens a new issue, the old one stays as history.
 * - New: opened in the job's repo with label `nightly` and type Bug, Priority P0 (the owner's issue field), added to
 *   the project as Nuit. Its body names the job, the night, the commit and the job's night issue.
 * - Already open: one comment per night ("Encore rouge…"), carrying the night's marker, so a second run the same night
 *   finds it and says nothing.
 * - A night with no red test name (an older history line, a file that did not load) names its red files instead.
 * - More than 20 red tests in one night (a broken setup turns everything red): one issue for the job,
 *   `Nuit rouge : ‹n› tests (‹job›)`, with the list; the next flooded night comments it (whatever its count).
 * - An open one without a Priority (its P0 write failed) gets P0 again; a Priority the owner changed is kept.
 * - Nothing closes them: the fix's PR does (`Fixes #n`).
 */
import type { Night } from '../host.ts';
import type { Change, Snapshot } from '../plan.ts';
import { NEXT_STEP } from './follow.ts';
import { MARK, STALE_MS } from './nights.ts';

export const FLOOD = 20;
const TITLE_MAX = 240;

export const redTitle = (name: string) => {
  const t = `Nuit rouge : ${name}`.replace(/\s+/g, ' ').trim();
  const cps = [...t]; // by code point: a cut never splits a surrogate pair
  return cps.length > TITLE_MAX ? `${cps.slice(0, TITLE_MAX - 1).join('').trimEnd()}…` : t;
};

/** a night with too many red tests: one issue per job, its title keeps the count, matched whatever the count */
export const floodTitle = (n: number, job: string) => `Nuit rouge : ${n} tests (${job})`;
// job names are a-z, 0-9 and - (config.ts refuses others): nothing to escape in the pattern
const isFlood = (title: string, job: string) => new RegExp(`^Nuit rouge : \\d+ tests \\(${job.replace(/[^a-z0-9-]/g, '')}\\)$`).test(title);
export const nightMarker = (job: string, at: string) => `<!-- wb-night: ${job} ${at} -->`;

const date = (at: string, timeZone: string) => new Date(at).toLocaleDateString('sv-SE', { timeZone });

/** the night's red names: its red tests, else its red files */
export function redNames(n: Night): string[] {
  const l = n.history.at(-1);
  if (!l || l.green) return [];
  if (l.redTests?.length) return l.redTests;
  return (l.red ?? []).map((f) => `${f} (fichier rouge)`);
}

export function red(s: Snapshot): Change[] {
  const out: Change[] = [];
  const seen = new Set<string>();
  for (const n of s.nights) {
    const l = n.history.at(-1);
    if (!l || l.green || s.now.getTime() - Date.parse(l.at) > STALE_MS) continue;
    const names = redNames(n);
    if (!names.length) continue;
    const night = date(l.at, s.timeZone);
    const marker = nightMarker(n.job, l.at);
    const commit = l.tip ? `[${l.tip}](https://github.com/${n.repo}/commit/${l.tip})` : 'un commit inconnu';
    const nightIssue = n.at.issues.find((i) => i.body.includes(MARK(n.job)));
    const where = `le job de nuit \`${n.job}\` de ${n.repo}${nightIssue ? ` (#${nightIssue.number})` : ''}`;
    const flood = names.length > FLOOD;
    const items: { title: string; body: string; flood?: boolean }[] = flood
      ? [{ flood: true, title: floodTitle(names.length, n.job), body: `${names.length} tests rouges la nuit du ${night}, sur ${commit}, dans ${where}. Trop pour une issue chacun : une installation cassée rend souvent tout rouge.\n\n${names.map((x) => `- \`${x}\``).join('\n')}` }]
      : names.map((x) => ({ title: redTitle(x), body: `Rouge la nuit du ${night}, sur ${commit}, dans ${where}.\n\nLe test : \`${x}\`\n\nOuverte par \`wb tower\` ; la PR qui le répare la ferme (\`Fixes #…\`).` }));
    for (const it of items) {
      if (seen.has(`${n.repo}\0${it.title}`)) continue;
      seen.add(`${n.repo}\0${it.title}`);
      const open = n.at.issues.find((i) => i.state === 'open' && (it.flood ? isFlood(i.title, n.job) : i.title === it.title));
      if (open) {
        const content = `${n.repo}#${open.number}`;
        if (!open.body.includes(marker) && !open.comments.some((c) => c.includes(marker))) {
          out.push({ kind: 'comment', content, body: `Encore rouge la nuit du ${night}, sur ${commit}${it.flood ? ` : ${names.length} tests` : ''}.\n\n${marker}` });
        }
        const p0 = n.at.priority?.options.P0;
        if (!open.priority && n.at.priority && p0) out.push({ kind: 'set-issue-field', content, field: 'Priority', fieldId: n.at.priority.id, to: 'P0', optionId: p0 });
        continue;
      }
      const content = `${n.repo} red ${it.title}`;
      out.push({ kind: 'create-issue', content, repo: n.repo, title: it.title, body: `${it.body}\n\n${marker}`, labels: ['nightly'], type: 'Bug' });
      const p0 = n.at.priority?.options.P0;
      if (n.at.priority && p0) out.push({ kind: 'set-issue-field', content, field: 'Priority', fieldId: n.at.priority.id, to: 'P0', optionId: p0 });
      out.push({ kind: 'add-item', content }, { kind: 'set-field', content, field: NEXT_STEP, to: 'Nuit' });
    }
  }
  return out;
}
