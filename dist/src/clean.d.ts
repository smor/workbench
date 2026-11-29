import { type CleanRule } from './config.ts';
export type Swept = {
    path: string;
    bytes: number;
    why: string;
};
/** the paths a rule matches now (not yet filtered by age) */
export declare function matches(rule: CleanRule, root: string): string[];
/** what `clean` would remove (and removes unless dry) */
export declare function clean(o: {
    root: string;
    rules: CleanRule[];
    dry?: boolean;
    now?: number;
}): Swept[];
/** free space on the volume holding `path`, bytes */
export declare function freeBytes(path: string): number;
export declare const gb: (b: number) => string;
