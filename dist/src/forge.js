/**
 * The forge adapter: the little workbench asks of the code host, behind one interface, so a Gitea remote (or another
 * host) can be added without touching its callers. Today: GitHub through `gh` (REST through `gh api`, plus `gh pr
 * merge --auto` for auto-merge), conditional on `gh` being installed and signed in.
 */
import { spawnSync } from 'node:child_process';
const gh = (args) => { const r = spawnSync('gh', args, { encoding: 'utf8', timeout: 60_000, maxBuffer: 64 << 20 }); return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }; };
/** the host's message out of a failed `gh api` call (its JSON body on stdout, or gh's own line on stderr) */
const why = (r) => {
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
            const r = run(['api', `repos/${repo}/pulls/${n}`, '--jq', '"\\(.state) \\(.merged) \\(.head.sha) \\(.mergeable_state) \\(.html_url) \\(.user.login)"']);
            if (r.status !== 0)
                return undefined;
            const [state, merged, head, ms, url, author] = r.stdout.trim().split(' ');
            return { state: state === 'closed' ? 'closed' : 'open', merged: merged === 'true', head: head ?? '', url: url ?? '', behind: ms === 'behind', ...(author ? { author } : {}) };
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
        findPull(repo, branch) {
            const owner = repo.split('/')[0];
            const r = run(['api', `repos/${repo}/pulls?state=open&head=${owner}:${branch}`, '--jq', '.[0] | select(.) | "\\(.number) \\(.html_url)"']);
            const [n, url] = r.stdout.trim().split(' ');
            return r.status === 0 && n ? { number: Number(n), url: url ?? '' } : undefined;
        },
        updatePull(repo, n, p) {
            return run(['api', '-X', 'PATCH', `repos/${repo}/pulls/${n}`, '-f', `body=${p.body}`, ...(p.title ? ['-f', `title=${p.title}`] : [])]).status === 0;
        },
        comment(repo, n, body) {
            return run(['api', '-X', 'POST', `repos/${repo}/issues/${n}/comments`, '-f', `body=${body}`]).status === 0;
        },
        feedback(repo, n, since) {
            const get = (path) => {
                const r = run(['api', '--paginate', '--slurp', path]);
                if (r.status !== 0)
                    return undefined;
                try {
                    return JSON.parse(r.stdout).flat();
                }
                catch {
                    return undefined;
                }
            };
            const reviews = get(`repos/${repo}/pulls/${n}/reviews?per_page=100`);
            const lineComments = get(`repos/${repo}/pulls/${n}/comments?per_page=100`);
            const comments = get(`repos/${repo}/issues/${n}/comments?per_page=100&since=${since}`);
            if (!reviews || !lineComments || !comments)
                return undefined;
            const login = (x) => (x.user?.login ?? '');
            const out = [
                ...reviews.map((x) => ({ id: `review-${x.id}`, kind: 'review', author: login(x), at: String(x.submitted_at ?? ''), body: String(x.body ?? ''), state: String(x.state ?? ''), url: String(x.html_url ?? '') })),
                ...lineComments.map((x) => ({ id: `line-${x.id}`, kind: 'line', author: login(x), at: String(x.created_at ?? ''), body: String(x.body ?? ''), ...(x.path ? { path: String(x.path) } : {}), ...(typeof (x.line ?? x.original_line) === 'number' ? { line: Number(x.line ?? x.original_line) } : {}), url: String(x.html_url ?? '') })),
                ...comments.map((x) => ({ id: `comment-${x.id}`, kind: 'comment', author: login(x), at: String(x.created_at ?? ''), body: String(x.body ?? ''), url: String(x.html_url ?? '') })),
            ];
            return out.filter((f) => f.at > since).sort((a, b) => a.at.localeCompare(b.at));
        },
    };
}
