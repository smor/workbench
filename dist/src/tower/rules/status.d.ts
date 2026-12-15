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
export declare function jobState(n: Night, now: Date, timeZone: string): {
    text: string;
    weight: 0 | 1 | 2;
};
export declare function projectStatus(s: Snapshot): {
    status: Status;
    body: string;
} | undefined;
export declare function status(s: Snapshot): Change[];
