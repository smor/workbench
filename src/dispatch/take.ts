/**
 * Taking an issue (smor/workbench#12, phase 2, point 12, first half): the lock, the job in the repo's own line, one
 * comment. Nothing builds yet (phase 8).
 *
 * 1. `taken:local` first: it is the lock, so a second dispatcher run sees the issue as running.
 * 2. The job, in that repo's line, run by that repo's own wb (`dispatch.repos`): `line add issue-<n> --kind issue`
 *    (`research` for a research issue) with the title and a note naming the issue.
 * 3. One comment on the issue: where, when, the job, how to stop it.
 * If 2 or 3 fails, the lock is removed again (and the job, if it was added, is left for the owner to see in the
 * line: removing it could drop work), and the failure is returned.
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import type { Dispatch } from '../config.ts';
import type { DispatchHost } from './host.ts';
import { loadConfig } from '../config.ts';
import * as L from '../line.ts';
import { ref, type Candidate } from './queue.ts';

/** runs a command line in a directory, in a login shell (each repo's own pnpm/node setup) */
export type ShellResult = { status: number | null; stdout: string; stderr: string; timedOut?: boolean };
export type Shell = (dir: string, command: string, o?: { timeoutMs?: number }) => ShellResult;
/** a command's default time limit: enough for git and gh, not for a command that runs a gate (give those their own) */
export const SHELL_MS = 120_000;
export const zsh: Shell = (dir, command, o = {}) => {
  // a login shell, for the PATH the owner's tools are on; /bin/sh where there is no zsh (a Linux box, CI)
  const timeout = o.timeoutMs ?? SHELL_MS;
  const r = spawnSync(existsSync('/bin/zsh') ? '/bin/zsh' : '/bin/sh', ['-lc', command], { cwd: dir, encoding: 'utf8', timeout, maxBuffer: 64 << 20 });
  const timedOut = (r.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT';
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', ...(timedOut ? { timedOut } : {}) };
};

/**
 * Why a command failed, in one line for a comment: killed at its time limit (still running, not failing), or its exit
 * status; then its last `lines` lines (stderr, else stdout), so a gate's failure shows more than its last test.
 */
export function failure(r: ShellResult, o: { limitMs?: number; lines?: number } = {}): string {
  const out = (r.stderr.trim() ? r.stderr : r.stdout).trim().split('\n').filter((x) => x.trim()).slice(-(o.lines ?? 5)).map((x) => x.trim());
  const why = r.timedOut ? `stopped after ${Math.round((o.limitMs ?? SHELL_MS) / 60_000)} min, its time limit, while it was still running` : `exit ${r.status ?? 'by a signal'}`;
  return `${why}${out.length ? `; its last lines: ${out.join(' | ').slice(-1500)}` : ''}`;
}

/** a word for a POSIX shell: single-quoted */
export const sq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

export const jobKey = (c: Pick<Candidate, 'number'>) => `issue-${c.number}`;
export const kindOf = (c: Pick<Candidate, 'labels'>) => (c.labels.includes('research') ? 'research' : 'issue');

export function lineAdd(c: Candidate, wb: string): string {
  return `${wb} line add ${jobKey(c)} --kind ${kindOf(c)} --title ${sq(c.title)} --note ${sq(`${ref(c)}, taken by wb dispatch`)}`;
}

export function takenComment(c: Candidate, machine: string, at: Date, timeZone: string): string {
  const when = at.toLocaleString('fr-FR', { timeZone, dateStyle: 'long', timeStyle: 'short' });
  return [
    `Pris par \`wb dispatch\` sur ${machine}, le ${when} : le job \`${jobKey(c)}\` (${kindOf(c) === 'research' ? 'une recherche, sans code' : 'construit jusqu’à une PR'}) est dans la ligne de ${c.repo}.`,
    '',
    'Retirer `go` le met en pause à sa prochaine étape ; le remettre le reprend.',
  ].join('\n');
}

export type TakeResult = { ok: true } | { ok: false; error: string };

const wasParked = (dir: string, key: string) => {
  try { const j = [...L.loadLine(loadConfig(dir)).jobs].reverse().find((x) => x.key === key); return j?.stage === 'parked' && !j.question?.startsWith('PR '); } catch { return false; }
};

export function take(c: Candidate, o: { host: DispatchHost; dispatch: Dispatch; shell?: Shell; now: Date; timeZone: string }): TakeResult {
  const where = o.dispatch.repos[c.repo];
  if (!where) return { ok: false, error: `${c.repo} is not in dispatch.repos (its checkout and its wb)` };
  try { o.host.addLabel(c.repo, c.number, 'taken:local'); } catch (e) { return { ok: false, error: msg(e) }; }
  const undo = (error: string): TakeResult => {
    try { o.host.removeLabel(c.repo, c.number, 'taken:local'); } catch (e) { return { ok: false, error: `${error}; and the lock stays: ${msg(e)}` }; }
    return { ok: false, error };
  };
  const r = (o.shell ?? zsh)(where.dir, lineAdd(c, where.wb));
  if (r.status !== 0) return undo(`line add in ${where.dir}: ${(r.stderr || r.stdout).trim().split('\n').at(-1) || `exit ${r.status}`}`);
  // a job parked by a pause or a failure, whose labels are back: the same job resumes (drive.ts re-queues it)
  const again = wasParked(where.dir, jobKey(c));
  try { o.host.comment(c.repo, c.number, again ? `Repris par \`wb dispatch\` sur ${o.dispatch.machine} : le job \`${jobKey(c)}\` repart là où il s'était arrêté.` : takenComment(c, o.dispatch.machine, o.now, o.timeZone)); } catch (e) { return undo(msg(e)); }
  return { ok: true };
}

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
