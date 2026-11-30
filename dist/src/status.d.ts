export type ManifestRepo = {
    name: string;
    path: string;
};
export type Pin = {
    dep: string;
    repo: string;
    ref: string;
    behind?: number;
    known: boolean;
};
export type RepoStatus = {
    name: string;
    path: string;
    exists: boolean;
    branch?: string;
    dirty: number;
    untracked: number;
    unpushed: number;
    behind?: number;
    worktrees: number;
    pins: Pin[];
    links: string[];
    problems: string[];
};
export declare const manifestPath: () => string;
export declare function loadManifest(file?: string): ManifestRepo[];
/** `owner/name` of a git remote URL (https, ssh, scp-like), lower-cased; undefined when it isn't one */
export declare function slugOf(url: string): string | undefined;
/** a dependency spec pinned to another repo: `github:o/r#ref`, `o/r#ref`, `git+https://host/o/r.git#ref`, `git+ssh://…#ref` */
export declare function pinOf(spec: string): {
    repo: string;
    ref: string;
} | undefined;
export declare function repoStatus(r: ManifestRepo, all: ManifestRepo[], o?: {
    online?: boolean;
}): RepoStatus;
export declare function status(o?: {
    manifest?: string;
    online?: boolean;
}): RepoStatus[];
export declare function describeStatus(s: RepoStatus[], o?: {
    hook?: boolean;
    manifest?: string;
}): string;
