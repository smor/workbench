export type Out = {
    status: number | null;
    stdout: string;
    stderr: string;
};
export type Git = (...a: string[]) => Out;
/** git in `cwd`; never throws (the caller reads the status) */
export declare const gitIn: (cwd: string) => Git;
/** git in `cwd`, its stdout; throws with git's own words on a non-zero exit */
export declare const gitOrThrow: (cwd: string) => (...a: string[]) => string;
export declare const lines: (s: string) => string[];
/** `sh -c cmd` in cwd, its output kept (stdout then stderr) */
export declare function sh(cmd: string, cwd: string, env?: NodeJS.ProcessEnv): {
    status: number | null;
    output: string;
};
/** a command template with its `{name}` holes filled; an unknown hole is left as written */
export declare const fill: (t: string, v: Record<string, string>) => string;
/**
 * the paths added to the repository's `info/exclude` (shared by its worktrees) when missing: lanes, scratch
 * worktrees and workbench's state are never committed by accident, whatever the repo's .gitignore says
 */
export declare function ensureExcluded(root: string, patterns: string[]): void;
/** a glob (`**`, `*`, `?`) as a RegExp over repo-relative paths; a pattern with no `/` matches a name at any depth */
export declare function globRe(glob: string): RegExp;
