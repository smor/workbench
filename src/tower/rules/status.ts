/**
 * The project's status update (smor/workbench#12, point 5): one line that says how the nights went, at the top of the
 * project (05-CONTEXT.md).
 *
 * - Off track: a night job did not run (no line, or its last is older than 36 h), or was red two nights running (the
 *   line before is red and dated the day before, where the Mac is).
 * - At risk: a night job was red last night.
 * - On track: every night job was green.
 * - The line names each job: "507 nightly : rouge (2 échecs) · nurbs-ts nightly : vert · 507 shadow : pas tourné".
 * - Posted only when the status or the line differs from the project's last status update, so a run on demand does
 *   not repeat it. No night job configured: nothing.
 */
import type { Night } from '../host.ts';
import type { Change, Snapshot, Status } from '../plan.ts';
import { result } from './nights.ts';

const name = (n: Night) => `${n.repo.split('/')[1]} ${n.job}`;
const failures = (k: number | null | undefined) => (typeof k === 'number' && k > 0 ? ` (${k} échec${k > 1 ? 's' : ''})` : '');

/** a job's word in the line, and what it weighs: 2 off track, 1 at risk, 0 on track */
const day = (at: string, timeZone: string) => new Date(at).toLocaleDateString('sv-SE', { timeZone });
const dayBefore = (d: string) => { const t = new Date(`${d}T12:00:00Z`); t.setUTCDate(t.getUTCDate() - 1); return t.toISOString().slice(0, 10); };

export function jobState(n: Night, now: Date, timeZone: string): { text: string; weight: 0 | 1 | 2 } {
  const r = result(n, now);
  if (r === 'Pas tourné') return { text: `${name(n)} : pas tourné`, weight: 2 };
  if (r === 'Vert') return { text: `${name(n)} : vert`, weight: 0 };
  const last = n.history.at(-1), before = n.history.at(-2);
  // red the night before too: the line before is red and dated the previous day (a gap or a rerun the same night is not)
  const twice = !!last && !!before && !before.green && day(before.at, timeZone) === dayBefore(day(last.at, timeZone));
  return { text: `${name(n)} : rouge${twice ? ' 2 nuits de suite' : ''}${failures(last?.failures ?? last?.red?.length)}`, weight: twice ? 2 : 1 };
}

export function projectStatus(s: Snapshot): { status: Status; body: string } | undefined {
  if (!s.nights.length) return undefined;
  const states = s.nights.map((n) => jobState(n, s.now, s.timeZone));
  // the worst first, so the line starts with what needs looking at
  const body = [...states].sort((a, b) => b.weight - a.weight).map((x) => x.text).join(' · ');
  const worst = Math.max(...states.map((x) => x.weight));
  return { status: worst === 2 ? 'OFF_TRACK' : worst === 1 ? 'AT_RISK' : 'ON_TRACK', body };
}

export function status(s: Snapshot): Change[] {
  const now = projectStatus(s);
  if (!now) return [];
  const last = s.project.status;
  if (last && last.status === now.status && last.body.trim() === now.body) return [];
  return [{ kind: 'status-update', ...now }];
}
