import type { NightLine } from './host.ts';
/** the last `n` nights, oldest first; a missing file is no night yet, a line that doesn't parse is skipped */
export declare function readHistory(path: string, n?: number): NightLine[];
