/**
 * The forge adapter: the little workbench asks of the code host, behind one interface, so a Gitea remote (or another
 * host) can be added without touching its callers. Today: GitHub through `gh` (REST through `gh api`, plus `gh pr
 * merge --auto` for auto-merge), conditional on `gh` being installed and signed in.
 */
import { spawnSync } from 'node:child_process';
export const gh = (args) => { const r = spawnSync('gh', args, { encoding: 'utf8', timeout: 60_000, maxBuffer: 64 << 20 }); return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }; };
/** the host's message out of a failed `gh api` call (its JSON body on stdout, or gh's own line on stderr) */
export const why = (r) => {
    try {
        const j = JSON.parse(r.stdout);
        if (j.message)
            return j.message;
    }
    catch { /* not JSON */ }
    return `${r.stderr ?? ''}${r.stdout}`.trim().split('\n').at(-1)?.replace(/^gh: /, '') || 'gh failed';
};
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
        openPull(repo, p) {
            const r = run(['api', '-X', 'POST', `repos/${repo}/pulls`, '-f', `head=${p.head}`, '-f', `base=${p.base}`, '-f', `title=${p.title}`, '-f', `body=${p.body}`, '--jq', '"\\(.number) \\(.html_url)"']);
            if (r.status !== 0)
                return { error: why(r) };
            const [n, url] = r.stdout.trim().split(' ');
            return { number: Number(n), url: url ?? '' };
        },
        pull(repo, n) {
            const r = run(['api', `repos/${repo}/pulls/${n}`, '--jq', '"\\(.state) \\(.merged) \\(.head.sha) \\(.mergeable_state) \\(.html_url)"']);
            if (r.status !== 0)
                return undefined;
            const [state, merged, head, ms, url] = r.stdout.trim().split(' ');
            return { state: state === 'closed' ? 'closed' : 'open', merged: merged === 'true', head: head ?? '', url: url ?? '', behind: ms === 'behind' };
        },
        merge(repo, n, o) {
            const r = run(['api', '-X', 'PUT', `repos/${repo}/pulls/${n}/merge`, '-f', `merge_method=${o.method}`, '-f', `sha=${o.sha}`]);
            return r.status === 0 ? { ok: true } : { ok: false, why: why(r) };
        },
        autoMerge(repo, n, method) {
            return run(['pr', 'merge', String(n), '--auto', `--${method}`, '-R', repo]).status === 0;
        },
        close(repo, n, branch, comment) {
            run(['api', '-X', 'POST', `repos/${repo}/issues/${n}/comments`, '-f', `body=${comment}`]);
            run(['api', '-X', 'PATCH', `repos/${repo}/pulls/${n}`, '-f', 'state=closed']);
            run(['api', '-X', 'DELETE', `repos/${repo}/git/refs/heads/${branch}`]);
        },
    };
}
