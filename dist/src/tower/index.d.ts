/**
 * `wb tower [--dry]`: GitHub project 3 ("Tour de contrôle") follows the issues of the repos in workbench.json's
 * `tower` (smor/workbench#12, phase 1, built in the steps of .planning/ROADMAP.md). It reads a snapshot (the project and every open issue
 * and pull request), runs the rules over it, prints one line per change, and applies them unless `--dry`.
 *
 * Exit codes: 0 when every change was made (or --dry); 1 when a write failed (the others were still made); 2 when a
 * read failed, before any write, so a half-read snapshot never drives writes.
 */
import type { Config } from '../config.ts';
import { type TowerHost } from './host.ts';
import { type Rule, type Snapshot } from './plan.ts';
export { describe, apply } from './plan.ts';
export type { Change, Rule, Snapshot } from './plan.ts';
export * from './host.ts';
export { follow, nextStep, NEXT_STEP, type NextStep } from './rules/follow.ts';
export { nights, nightBody, MARK, BODY_START, BODY_END } from './rules/nights.ts';
export { readHistory } from './history.ts';
export { status, projectStatus, jobState } from './rules/status.ts';
export { red, redTitle, redNames, nightMarker, FLOOD } from './rules/red.ts';
/** the rules, in the order their changes are applied (each phase of .planning/ROADMAP.md adds one) */
export declare const rules: (t: NonNullable<Config["tower"]>) => Rule[];
export declare function snapshot(host: TowerHost, tower: NonNullable<Config['tower']>, now: Date, timeZone: string): Snapshot;
export type TowerOptions = {
    dry?: boolean;
    now?: Date;
    timeZone?: string;
    host?: TowerHost;
    log?: (s: string) => void;
    rules?: Rule[];
};
export declare function tower(cfg: Pick<Config, 'tower'>, o?: TowerOptions): number;
