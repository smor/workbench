import { githubTower, ReadError } from "./host.js";
import { apply, describe } from "./plan.js";
import { follow } from "./rules/follow.js";
export { describe, apply } from "./plan.js";
export * from "./host.js";
export { follow, nextStep, NEXT_STEP } from "./rules/follow.js";
/** the rules, in the order their changes are applied (each phase of .planning/ROADMAP.md adds one) */
export const rules = (t) => [follow(t.owner)];
export function snapshot(host, tower, now) {
    const project = host.project(tower.project.owner, tower.project.number);
    const open = tower.repos.flatMap((r) => host.openItems(r));
    return { project, open, now };
}
export function tower(cfg, o = {}) {
    const log = o.log ?? console.log;
    if (!cfg.tower) {
        log('wb tower: workbench.json has no tower section');
        return 2;
    }
    const host = o.host ?? githubTower();
    let s;
    try {
        s = snapshot(host, cfg.tower, o.now ?? new Date());
    }
    catch (e) {
        if (!(e instanceof ReadError))
            throw e;
        log(`wb tower: could not read GitHub, nothing changed: ${e.message}`);
        return 2;
    }
    const changes = (o.rules ?? rules(cfg.tower)).flatMap((r) => r(s));
    log(`${s.project.title}: ${s.project.items.length} items, ${s.open.length} open in ${cfg.tower.repos.length} repos, ${changes.length} change${changes.length === 1 ? '' : 's'}${o.dry ? ' (dry run: nothing written)' : ''}`);
    for (const c of changes)
        log(`  ${describe(c)}`);
    if (o.dry || !changes.length)
        return 0;
    const r = apply(host, s.project, changes);
    for (const f of r.failed)
        log(`  FAILED ${describe(f.change)}: ${f.error}`);
    log(`${r.done} done${r.failed.length ? `, ${r.failed.length} failed` : ''}`);
    return r.failed.length ? 1 : 0;
}
