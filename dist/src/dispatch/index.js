import { holders } from "../governor.js";
import { ReadError } from "../tower/host.js";
import { githubDispatch } from "./host.js";
import { describeQueue, queue } from "./queue.js";
export * from "./queue.js";
export { githubDispatch, labelledBy, parseCandidates, CANDIDATES_QUERY } from "./host.js";
export function readQueue(cfg, host, slotsFree) {
    const t = cfg.tower;
    const candidates = [];
    const running = [];
    for (const repo of t.repos) {
        const r = host.read(repo);
        candidates.push(...r.candidates);
        running.push(...r.running.map((n) => `${repo}#${n}`));
    }
    // read only when a heavy issue is reached: holders() also clears stale slot files
    const free = slotsFree ?? (() => holders(cfg.governor.dir).length < cfg.governor.slots);
    return { q: queue(candidates, { owner: t.owner, repos: t.repos, slotsFree: free, running }), n: candidates.length };
}
export function dispatch(cfg, o = {}) {
    const log = o.log ?? console.log;
    if (!cfg.tower) {
        (o.log ?? console.error)('wb dispatch: workbench.json has no tower section (its repos and owner)');
        return 2;
    }
    let r;
    try {
        r = readQueue(cfg, o.host ?? githubDispatch(), o.slotsFree);
    }
    catch (e) {
        if (!(e instanceof ReadError))
            throw e;
        log(`wb dispatch: could not read GitHub, nothing taken: ${e.message}`);
        return 2;
    }
    if (!r.n)
        return 0;
    log(`Dispatch: ${r.n} candidate${r.n === 1 ? '' : 's'} in ${cfg.tower.repos.length} repos${r.q.busy ? `, the Mac runs ${r.q.busy}` : ''}${o.dry ? ' (dry run: nothing taken)' : ''}`);
    for (const l of describeQueue(r.q))
        log(l);
    if (!o.dry && r.q.take)
        log('  (taking comes in the next step of #12 phase 2: nothing taken)');
    return 0;
}
