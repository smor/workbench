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
export declare const FLOOD = 20;
export declare const redTitle: (name: string) => string;
/** a night with too many red tests: one issue per job, its title keeps the count, matched whatever the count */
export declare const floodTitle: (n: number, job: string) => string;
export declare const nightMarker: (job: string, at: string) => string;
/** the night's red names: its red tests, else its red files */
export declare function redNames(n: Night): string[];
export declare function red(s: Snapshot): Change[];
