/**
 * flags before `--` (`--x` → true, `--x v` → v when x takes a value; a flag given twice keeps each value in `many`),
 * positionals, and everything after `--`
 */
export declare function parse(argv: string[], valued?: string[]): {
    flags: Record<string, string | true>;
    pos: string[];
    rest: string[];
    many: Record<string, string[]>;
};
export declare function main(argv: string[], cwd?: string): Promise<number>;
