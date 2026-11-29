/**
 * The repo's gates, as workbench.json's `gate` names them, run on a checkout: the typecheck, then the tests a change
 * against `onto` can reach. A commit and a landing use the verdict; green is the `Tested-Affected` trailer.
 *
 * The trailer's summary comes from the affected command's output: a line `wb-summary: <text>` if it prints one, else
 * the test-file count most runners print (`12 test file(s)`, `Test Files  12 passed`), else "passed".
 */
import { fill, gitIn, sh } from "./git.js";
/** what the run says it covered */
export function summaryOf(out) {
    const own = /^wb-summary: (.+)$/m.exec(out)?.[1]?.trim();
    if (own)
        return own;
    if (/every test/.test(out))
        return 'every test';
    if (/nothing changed/.test(out))
        return 'nothing changed';
    const n = /(\d+) test files?(?:\(s\))?/i.exec(out)?.[1] ?? /Test Files\s+(\d+) passed/.exec(out)?.[1];
    return n ? `${n} test file(s)` : 'passed';
}
/** the gates in `dir` against `onto`; `main` is the main checkout (the `{main}` hole) */
export function runGate(cfg, dir, onto, main = dir) {
    const vars = { onto, main, root: dir };
    const base = gitIn(dir)('rev-parse', '--short', onto).stdout.trim() || onto;
    if (cfg.gate.typecheck) {
        const t = sh(fill(cfg.gate.typecheck, vars), dir);
        if (t.status !== 0)
            return { ok: false, summary: 'typecheck failed', output: t.output };
    }
    if (!cfg.gate.affected)
        return { ok: false, summary: 'no gate', output: 'workbench.json has no gate.affected: nothing says the change is tested' };
    const r = sh(fill(cfg.gate.affected, vars), dir);
    return { ok: r.status === 0, summary: `${summaryOf(r.output)} vs ${onto} ${base}`, ...(r.status === 0 ? {} : { output: r.output }) };
}
