/**
 * The forge adapter: the little workbench asks of the code host, behind one interface, so a Gitea remote (or another
 * host) can be added without touching its callers. Today: GitHub through `gh api` (REST only, conditional on `gh`
 * being installed and signed in).
 */
import { spawnSync } from 'node:child_process';
const gh = (args) => { const r = spawnSync('gh', args, { encoding: 'utf8', timeout: 30_000, maxBuffer: 64 << 20 }); return { status: r.status, stdout: r.stdout ?? '' }; };
export function github(run = gh) {
    return {
        issueStates(repos) {
            const out = {};
            for (const repo of repos) {
                // pull requests are issues too in this API: kept, a watch can name one
                const r = run(['api', '--paginate', `repos/${repo}/issues?state=all&per_page=100`, '--jq', '.[] | "\\(.number) \\(.state)"']);
                if (r.status !== 0)
                    return undefined;
                for (const line of r.stdout.split('\n').filter(Boolean)) {
                    const [n, state] = line.split(' ');
                    out[`${repo}#${n}`] = state === 'closed' ? 'CLOSED' : 'OPEN';
                }
            }
            return out;
        },
    };
}
