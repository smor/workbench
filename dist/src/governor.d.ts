import type { Config } from './config.ts';
export type Holder = {
    slot: string;
    pid: number;
    label: string;
    since: string;
    cwd: string;
    repo?: string;
};
type Gov = Pick<Config, 'governor' | 'clean' | 'root' | 'name'>;
/** who holds what (stale slots are left out and removed) */
export declare function holders(dir: string): Holder[];
/** free memory in % of the total: macOS and Linux; undefined elsewhere */
export declare function memoryFree(platform?: NodeJS.Platform, meminfo?: string): number | undefined;
/** MemAvailable / MemTotal of a /proc/meminfo, in % (rounded) */
export declare function linuxFree(text: string): number | undefined;
/** disk and memory guards; throws when the disk is too full to work */
export declare function guard(cfg: Gov, log?: (s: string) => void, o?: {
    free?: (p: string) => number;
    mem?: () => number | undefined;
    sleep?: (ms: number) => Promise<void>;
}): Promise<void>;
/** whether this process already runs under a slot (its parent holds one) */
export declare const underSlot: () => boolean;
/**
 * Run `fn` holding a heavy slot (waiting for one), after the guards. Nested calls, and children of a holder, run at
 * once under the holder's slot.
 */
export declare function withSlot<T>(cfg: Gov, label: string, fn: () => Promise<T>, log?: (s: string) => void): Promise<T>;
/**
 * whether `wb run <cmd…>` takes a slot without being told (`--heavy`): the command starts with one of
 * governor.heavy, word for word (`"pnpm 507 check"` matches `pnpm 507 check 2 --quick`, not `pnpm 507 checkout`)
 */
export declare function isHeavy(cfg: Pick<Config, 'governor'>, argv: string[]): boolean;
export {};
