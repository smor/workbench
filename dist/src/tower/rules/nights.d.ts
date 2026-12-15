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
import type { Night } from '../host.ts';
import type { Change, Snapshot } from '../plan.ts';
export declare const MARK: (job: string) => string;
export declare const BODY_START = "<!-- wb-night-body -->";
export declare const BODY_END = "<!-- /wb-night-body -->";
/** a night older than this did not run */
export declare const STALE_MS: number;
export type Result = 'Vert' | 'Rouge' | 'Pas tourné';
export declare function result(n: Night, now: Date): Result;
/** the body's generated part: what the issue is, then the last 14 nights, newest first */
export declare function nightBody(n: Night, timeZone: string): string;
/** the issue's body with its generated part replaced (or added at the end), the rest kept */
export declare function withBody(current: string, generated: string): string;
export declare function nights(s: Snapshot): Change[];
