/**
 * The forge adapter: the little workbench asks of the code host, behind one interface, so a Gitea remote (or another
 * host) can be added without touching its callers. Today: GitHub through `gh` (REST through `gh api`, plus `gh pr
 * merge --auto` for auto-merge), conditional on `gh` being installed and signed in.
 */
import { spawnSync } from 'node:child_process';

export type IssueState = 'OPEN' | 'CLOSED';
export type MergeMethod = 'rebase' | 'merge' | 'squash';
export type PullState = { state: 'open' | 'closed'; merged: boolean; head: string; url: string; behind: boolean };

export type Forge = {
  /** every issue's state in these repos (`owner/name`), keyed `owner/name#n`; undefined when the host can't be reached */
  issueStates(repos: string[]): Record<string, IssueState> | undefined;
  /** open a pull request; its number and page, or why not */
  openPull(repo: string, p: { head: string; base: string; title: string; body: string }): { number: number; url: string } | { error: string };
  /** a pull request's state; undefined when the host can't be reached */
  pull(repo: string, n: number): PullState | undefined;
  /** merge it now if the host allows (its required checks passed); why not otherwise */
  merge(repo: string, n: number, o: { method: MergeMethod; sha: string }): { ok: true } | { ok: false; why: string };
  /** ask the host to merge it once its checks pass; false when the repo doesn't allow auto-merge */
  autoMerge(repo: string, n: number, method: MergeMethod): boolean;
  /** close it unmerged, with a comment, and delete its branch */
  close(repo: string, n: number, branch: string, comment: string): void;
};

export type Run = (args: string[]) => { status: number | null; stdout: string; stderr?: string };
export const gh: Run = (args) => { const r = spawnSync('gh', args, { encoding: 'utf8', timeout: 60_000, maxBuffer: 64 << 20 }); return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }; };

/** the host's message out of a failed `gh api` call (its JSON body on stdout, or gh's own line on stderr) */
export const why = (r: { stdout: string; stderr?: string }) => {
  try { const j = JSON.parse(r.stdout) as { message?: string }; if (j.message) return j.message; } catch { /* not JSON */ }
  return `${r.stderr ?? ''}${r.stdout}`.trim().split('\n').at(-1)?.replace(/^gh: /, '') || 'gh failed';
};

export function github(run: Run = gh): Forge {
  return {
    issueStates(repos) {
      const out: Record<string, IssueState> = {};
      for (const repo of repos) {
        // pull requests are issues too in this API: kept, a watch can name one
        const r = run(['api', '--paginate', `repos/${repo}/issues?state=all&per_page=100`, '--jq', '.[] | "\\(.number) \\(.state)"']);
        if (r.status !== 0) return undefined;
        for (const line of r.stdout.split('\n').filter(Boolean)) {
          const [n, state] = line.split(' ');
          out[`${repo}#${n}`] = state === 'closed' ? 'CLOSED' : 'OPEN';
        }
      }
      return out;
    },
    openPull(repo, p) {
      const r = run(['api', '-X', 'POST', `repos/${repo}/pulls`, '-f', `head=${p.head}`, '-f', `base=${p.base}`, '-f', `title=${p.title}`, '-f', `body=${p.body}`, '--jq', '"\\(.number) \\(.html_url)"']);
      if (r.status !== 0) return { error: why(r) };
      const [n, url] = r.stdout.trim().split(' ');
      return { number: Number(n), url: url ?? '' };
    },
    pull(repo, n) {
      const r = run(['api', `repos/${repo}/pulls/${n}`, '--jq', '"\\(.state) \\(.merged) \\(.head.sha) \\(.mergeable_state) \\(.html_url)"']);
      if (r.status !== 0) return undefined;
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
