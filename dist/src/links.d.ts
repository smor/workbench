/** the `link:` dependencies of the repo's package.json files that point outside it: [package dir, spec] */
export declare function outsideLinks(root: string): {
    dir: string;
    spec: string;
}[];
/** in the worktree `wt`, each outside link resolves where it does from the main checkout `root`; returns links made */
export declare function linkOutside(root: string, wt: string): string[];
