/**
 * What `wb dispatch` reads from GitHub, through `gh` (the owner's user token on the Mac): per repo, the open issues
 * labelled `go` with their labels, Priority and who added each label, the open issues carrying `taken:local`, and the
 * open PRs (to find the one that already carries an issue's work, #36).
 * One GraphQL call per repo (#12 said the REST issue-field API: GraphQL gives the same values in one call).
 */
import { gh, type Run } from '../forge.ts';
import { ReadError } from '../tower/host.ts';
import type { Candidate } from './queue.ts';

export type DispatchHost = {
  /** the repo's open issues labelled `go`, and its open issues carrying `taken:local` */
  read(repo: string): { candidates: Candidate[]; running: number[] };
  addLabel(repo: string, number: number, label: string): void;
  removeLabel(repo: string, number: number, label: string): void;
  comment(repo: string, number: number, body: string): void;
  /** the issue's labels now (read before each step of a job: the owner steers with them) */
  labels(repo: string, number: number): string[];
};

/** a write gh refused: its reason */
const wrote = (r: ReturnType<Run>, what: string) => {
  if (r.status !== 0) throw new Error(`${what}: ${(r.stderr || r.stdout).trim().split('\n').at(-1) || 'gh failed'}`);
};

export const CANDIDATES_QUERY = `query DispatchCandidates($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    go: issues(first: 100, labels: ["go"], states: OPEN, orderBy: { field: CREATED_AT, direction: ASC }) { nodes {
      number title createdAt
      labels(first: 50) { nodes { name } }
      issueFieldValues(first: 10) { nodes { ... on IssueFieldSingleSelectValue { name field { ... on IssueFieldSingleSelect { name } } } } }
      timelineItems(itemTypes: [LABELED_EVENT, UNLABELED_EVENT], last: 100) { nodes {
        __typename
        ... on LabeledEvent { label { name } actor { login } }
        ... on UnlabeledEvent { label { name } actor { login } }
      } }
    } }
    taken: issues(first: 20, labels: ["taken:local"], states: OPEN) { nodes { number } }
    pulls: pullRequests(first: 100, states: OPEN) { nodes { number url headRefName body } }
  }
}`;

type Gql = { data?: { repository?: {
  go: { nodes: { number: number; title: string; createdAt: string; labels: { nodes: { name: string }[] };
    issueFieldValues?: { nodes: { name?: string; field?: { name?: string } }[] };
    timelineItems: { nodes: { __typename: string; label?: { name: string } | null; actor?: { login: string } | null }[] } }[] };
  taken: { nodes: { number: number }[] };
  pulls?: { nodes: OpenPr[] };
} | null }; errors?: { message: string }[] };

export type OpenPr = { number: number; url: string; headRefName: string; body?: string | null };

/**
 * The open PR that carries an issue's work (#36): one whose body closes it (`Fixes #n`, `Closes: #n`, `Resolves owner/repo#n`,
 * any case), or whose head branch is the one dispatch pushes (`issue/<n>-…`) or the one a parked job keeps
 * (`parked/issue-<n>`). A PR opened by hand for a job dispatch parked is found the same way as dispatch's own.
 */
export function prFor(n: number, prs: OpenPr[], repo = ''): { number: number; url: string } | undefined {
  const own = repo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const closes = new RegExp(`\\b(?:fix(?:e[sd])?|close[sd]?|resolve[sd]?):?\\s+(?:${own ? `${own}|` : ''})?#${n}\\b`, 'i');
  const p = prs.find((x) => x.headRefName.startsWith(`issue/${n}-`) || x.headRefName === `parked/issue-${n}` || closes.test(x.body ?? ''));
  return p ? { number: p.number, url: p.url } : undefined;
}

/** who added each label the last time, undefined when it was removed after (or never seen in the last 100 events) */
export function labelledBy(events: { __typename: string; label?: { name: string } | null; actor?: { login: string } | null }[]): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const e of events) {
    if (!e.label) continue;
    if (e.__typename === 'LabeledEvent') out[e.label.name] = e.actor?.login ?? 'ghost';
    else if (e.__typename === 'UnlabeledEvent') out[e.label.name] = undefined;
  }
  return out;
}

export function parseCandidates(repo: string, answer: unknown): { candidates: Candidate[]; running: number[] } {
  const a = answer as Gql;
  if (a.errors?.length) throw new ReadError(`${repo}: ${a.errors[0]!.message}`);
  const r = a.data?.repository;
  if (!r) throw new ReadError(`${repo}: not found`);
  const prs = r.pulls?.nodes ?? [];
  return {
    candidates: r.go.nodes.map((i) => {
      const field = (n: string) => i.issueFieldValues?.nodes.find((v) => v.field?.name === n)?.name;
      const priority = field('Priority'), effort = field('Effort'), pr = prFor(i.number, prs, repo);
      return { repo, number: i.number, title: i.title, created: i.createdAt, labels: i.labels.nodes.map((l) => l.name), labelledBy: labelledBy(i.timelineItems.nodes), ...(priority ? { priority } : {}), ...(effort ? { effort } : {}), ...(pr ? { pr } : {}) };
    }).filter((c) => c.labels.includes('ready-for-agent')),
    running: r.taken.nodes.map((n) => n.number),
  };
}

export function githubDispatch(run: Run = gh): DispatchHost {
  return {
    read(repo) {
      const [owner, name] = repo.split('/');
      const r = run(['api', 'graphql', '-f', `query=${CANDIDATES_QUERY}`, '-f', `owner=${owner}`, '-f', `name=${name}`]);
      if (r.status !== 0) throw new ReadError(`${repo}: ${(r.stderr || r.stdout).trim().split('\n').at(-1) || 'gh failed'}`);
      let answer: unknown;
      try { answer = JSON.parse(r.stdout); } catch { throw new ReadError(`${repo}: not JSON`); }
      try { return parseCandidates(repo, answer); } catch (e) { throw e instanceof ReadError ? e : new ReadError(`${repo}: unexpected answer (${e instanceof Error ? e.message : String(e)})`); }
    },
    labels(repo, number) {
      const r = run(['api', `repos/${repo}/issues/${number}`, '--jq', '[.labels[].name]']);
      if (r.status !== 0) throw new ReadError(`reading the labels of ${repo}#${number}: ${(r.stderr || r.stdout).trim().split('\n').at(-1) || 'gh failed'}`);
      return JSON.parse(r.stdout) as string[];
    },
    addLabel(repo, number, label) {
      wrote(run(['api', '-X', 'POST', `repos/${repo}/issues/${number}/labels`, '-f', `labels[]=${label}`]), `adding ${label}`);
    },
    removeLabel(repo, number, label) {
      wrote(run(['api', '-X', 'DELETE', `repos/${repo}/issues/${number}/labels/${encodeURIComponent(label)}`]), `removing ${label}`);
    },
    comment(repo, number, body) {
      wrote(run(['api', '-X', 'POST', `repos/${repo}/issues/${number}/comments`, '-f', `body=${body}`]), 'commenting');
    },
  };
}
