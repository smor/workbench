import type { Config, NightJob } from './config.ts';
export type Platform = 'launchd' | 'systemd';
export declare const platformOf: (p?: NodeJS.Platform) => Platform | undefined;
export declare const command: (j: NightJob) => string;
export declare const logOf: (root: string, j: NightJob) => string;
export declare const launchdLabel: (name: string, j: NightJob) => string;
export declare const systemdUnit: (name: string, j: NightJob) => string;
/** "every day at 07:00" or "every hour at :05" */
export declare const when: (at: string) => string;
/** the launchd agent: a login shell in the repo root runs the command at the hour, low priority, logged */
export declare function plist(root: string, name: string, j: NightJob): string;
/** the systemd user service and timer */
export declare function systemdUnits(root: string, name: string, j: NightJob): {
    service: string;
    timer: string;
};
type Run = (cmd: string, args: string[]) => {
    status: number | null;
    stdout: string;
    stderr: string;
};
type Opts = {
    platform?: Platform;
    dir?: string;
    run?: Run;
    uid?: number;
    user?: string;
    log?: (s: string) => void;
};
/** what `--print` shows: the files `--install` would write, by path */
export declare function render(cfg: Pick<Config, 'root' | 'name'>, j: NightJob, o?: Opts): Record<string, string>;
/** install the job: returns the files written. Throws, leaving the old agent alone, when a plist doesn't lint */
export declare function install(cfg: Pick<Config, 'root' | 'name'>, j: NightJob, o?: Opts): string[];
/** uninstall the job: the agent or timer stopped and its files removed; returns the files removed */
export declare function remove(cfg: Pick<Config, 'root' | 'name'>, j: NightJob, o?: Opts): string[];
export {};
