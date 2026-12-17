/**
 * A fake GitHub for `wb tower`'s tests: a `Run` (forge.ts) that answers `gh api` calls from canned answers and records
 * every write. Answers have the shape of real ones (recorded from project 3 and the repos on 2026-12-15) but invented
 * contents: smor/507 is private. A call with no answer fails the test, so a read is never silently empty.
 *
 * An answer may be a function of the call's arguments (an issue number that grows with each issue opened).
 *
 * Keys: a GraphQL call by its operation name (`TowerProject`), with `:owner/name` when it names a repo
 * (`TowerNights:smor/a`); a REST call by its endpoint
 * (`repos/o/r/issues?state=open&per_page=100`). Reads are paginated by gh itself (`--paginate --slurp`), so one answer
 * holds every page.
 */
import type { Run } from '../src/forge.ts';

export type Call = { key: string; args: string[] };

export function fakeGh(answers: Record<string, unknown>): { run: Run; calls: Call[]; writes: Call[] } {
  const calls: Call[] = [], writes: Call[] = [];
  const run: Run = (args) => {
    const key = keyOf(args);
    const call = { key, args };
    calls.push(call);
    if (isWrite(args)) writes.push(call);
    if (!(key in answers)) throw new Error(`fake GitHub: no answer for ${key}`);
    const a = answers[key];
    if (a instanceof Error) return { status: 1, stdout: JSON.stringify({ message: a.message }), stderr: '' };
    if (a instanceof Raw) return { status: a.status, stdout: a.stdout, stderr: '' };
    if (typeof a === 'function') return { status: 0, stdout: JSON.stringify((a as (args: string[]) => unknown)(args)), stderr: '' };
    return { status: 0, stdout: JSON.stringify(a), stderr: '' };
  };
  return { run, calls, writes };
}

/** an answer given as is: an exit status and the raw output (GraphQL errors, output that is not JSON) */
export class Raw { readonly status: number; readonly stdout: string; constructor(status: number, stdout: string) { this.status = status; this.stdout = stdout; } }

const arg = (args: string[], name: string) => args.map((a) => a.match(new RegExp(`^${name}=([\\s\\S]*)$`))?.[1]).find((x) => x !== undefined);

function keyOf(args: string[]): string {
  if (args[1] === 'graphql') {
    const q = arg(args, 'query') ?? '';
    const op = /^\s*(?:query|mutation)\s+(\w+)/.exec(q)?.[1] ?? '?';
    const owner = arg(args, 'owner'), name = arg(args, 'name');
    return owner && name ? `${op}:${owner}/${name}` : op;
  }
  return args.slice(1).find((a) => /^repos\/|^user|^orgs\//.test(a)) ?? '?';
}

/** a write: an explicit method other than GET, a REST call with fields (gh then POSTs), or a GraphQL mutation */
function isWrite(args: string[]): boolean {
  const m = args.findIndex((a) => a === '-X' || a === '--method');
  const method = m >= 0 ? args[m + 1] : args.find((a) => a.startsWith('--method='))?.slice(9);
  if (method) return method.toUpperCase() !== 'GET';
  if (args[1] === 'graphql') return /^\s*mutation\b/.test(arg(args, 'query') ?? '');
  return args.some((a) => ['-f', '-F', '--raw-field', '--field', '--input'].includes(a));
}

// ---- answers in the real shapes

export type FakeItem = { repo: string; number: number; kind?: 'issue' | 'pull'; state?: 'OPEN' | 'CLOSED' | 'MERGED'; values?: Record<string, string | number> };

const FIELDS = [
  { id: 'F_title', name: 'Title', dataType: 'TITLE' },
  { id: 'F_status', name: 'Status', dataType: 'SINGLE_SELECT', options: ['Backlog', 'Todo', 'In progress', 'In review', 'Done'] },
  { id: 'F_next', name: 'Prochain pas', dataType: 'SINGLE_SELECT', options: ['Moi', 'Agent', 'Autre dépôt', 'Nuit', 'Rien'] },
  { id: 'F_result', name: 'Résultat', dataType: 'SINGLE_SELECT', options: ['Vert', 'Rouge', 'Pas tourné'] },
  { id: 'F_night', name: 'Dernière nuit', dataType: 'DATE' },
  { id: 'F_tests', name: 'Tests', dataType: 'NUMBER' },
  { id: 'F_fails', name: 'Échecs', dataType: 'NUMBER' },
];

const nodeId = (repo: string, n: number, kind: 'issue' | 'pull') => `${kind === 'issue' ? 'I' : 'PR'}_${repo.replace('/', '_')}_${n}`;

/** the project's answer, as gh --paginate --slurp gives it: one page per `perPage` items (a draft item on page 1) */
export function projectPages(items: FakeItem[], o: { title?: string; perPage?: number; status?: { status: string; body: string } } = {}): unknown[] {
  const per = o.perPage ?? 100;
  const pages: unknown[] = [];
  for (let i = 0; i === 0 || i < items.length; i += per) {
    const slice = items.slice(i, i + per);
    const more = i + per < items.length;
    pages.push({ data: { user: { projectV2: {
      id: 'PVT_fake', title: o.title ?? 'Tour de contrôle',
      statusUpdates: { nodes: o.status ? [o.status] : [] },
      fields: { nodes: [...FIELDS.map((f) => ({ id: f.id, name: f.name, dataType: f.dataType, ...(f.options ? { options: f.options.map((n) => ({ id: `O_${n}`, name: n })) } : {}) })), {}] },
      items: {
        pageInfo: { hasNextPage: more, endCursor: more ? `c${i + per}` : null },
        nodes: [
          ...(i === 0 ? [{ id: 'PVTI_draft', content: { __typename: 'DraftIssue' }, fieldValues: { nodes: [] } }] : []),
          ...slice.map((it) => {
            const kind = it.kind ?? 'issue';
            return {
              id: `PVTI_${it.repo.replace('/', '_')}_${it.number}`,
              content: { __typename: kind === 'issue' ? 'Issue' : 'PullRequest', id: nodeId(it.repo, it.number, kind), number: it.number, state: it.state ?? 'OPEN', repository: { nameWithOwner: it.repo } },
              fieldValues: { nodes: [
                { __typename: 'ProjectV2ItemFieldRepositoryValue' },
                { __typename: 'ProjectV2ItemFieldTextValue', text: `Item ${it.number}`, field: { name: 'Title' } },
                ...Object.entries(it.values ?? {}).map(([name, v]) => {
                  const f = FIELDS.find((x) => x.name === name);
                  if (f?.dataType === 'DATE') return { __typename: 'ProjectV2ItemFieldDateValue', date: v, field: { name } };
                  if (f?.dataType === 'NUMBER') return { __typename: 'ProjectV2ItemFieldNumberValue', number: v, field: { name } };
                  return { __typename: 'ProjectV2ItemFieldSingleSelectValue', name: v, field: { name } };
                }),
              ] },
            };
          }),
        ],
      },
    } } } });
  }
  return pages;
}

export type FakeOpen = { number: number; kind?: 'issue' | 'pull'; labels?: string[]; type?: string; author?: string; created?: string; reviewers?: string[]; draft?: boolean };

/** a repo's open issues and pulls, as `repos/<repo>/issues` and `repos/<repo>/pulls` (slurped) give them */
export function repoAnswers(repo: string, open: FakeOpen[]): Record<string, unknown> {
  const issues = open.map((o) => {
    const kind = o.kind ?? 'issue';
    return {
      number: o.number, node_id: nodeId(repo, o.number, kind), title: `Item ${o.number}`, state: 'open',
      labels: (o.labels ?? []).map((name) => ({ id: 1, name, color: 'ededed' })),
      type: kind === 'issue' && o.type ? { id: 1, name: o.type } : null,
      user: { login: o.author ?? 'smor' }, created_at: o.created ?? '2026-12-01T10:00:00Z',
      ...(kind === 'pull' ? { pull_request: { url: `https://api.github.com/repos/${repo}/pulls/${o.number}` } } : {}),
    };
  });
  const pulls = open.filter((o) => o.kind === 'pull').map((o) => ({ number: o.number, draft: o.draft ?? false, requested_reviewers: (o.reviewers ?? []).map((login) => ({ login })) }));
  return {
    [`repos/${repo}/issues?state=open&per_page=100`]: [issues],
    [`repos/${repo}/pulls?state=open&per_page=100`]: [pulls],
  };
}

export type FakeNightIssue = { number: number; state?: 'OPEN' | 'CLOSED'; title?: string; body: string; comments?: string[]; priority?: string };

const node = (repo: string, i: FakeNightIssue) => ({
  number: i.number, id: nodeId(repo, i.number, 'issue'), state: i.state ?? 'OPEN', title: i.title ?? `Item ${i.number}`, body: i.body,
  comments: { nodes: (i.comments ?? []).map((body) => ({ body })) },
  issueFieldValues: { nodes: i.priority ? [{ name: i.priority, field: { name: 'Priority' } }] : [] },
});

/** a repo's night issues, as the TowerNights query gives them */
export function nightAnswers(repo: string, o: { label?: boolean; pinned?: number[]; issues?: FakeNightIssue[]; priority?: Record<string, string> } = {}): Record<string, unknown> {
  return { [`TowerNights:${repo}`]: { data: { repository: {
    label: o.label === false ? null : { id: 'LA_1' },
    pinnedIssues: { nodes: (o.pinned ?? []).map((number) => ({ issue: { number } })) },
    issueFields: { nodes: o.priority ? [{ id: 'IFSS_p', name: 'Priority', options: Object.entries(o.priority).map(([name, id]) => ({ id, name })) }, {}] : [] },
    open: { nodes: (o.issues ?? []).filter((i) => i.state !== 'CLOSED').map((i) => node(repo, i)) },
    closed: { nodes: (o.issues ?? []).filter((i) => i.state === 'CLOSED').map((i) => node(repo, i)) },
  } } } };
}

/** an issue labelled `go` for `wb dispatch`; `by` says who added each label (default: smor added every one) */
export type FakeCandidate = { number: number; title?: string; labels: string[]; priority?: string; effort?: string; created?: string; by?: Record<string, string>; removed?: string[] };

/** the DispatchCandidates answer for a repo: its `go` issues, and the numbers of its open `taken:local` issues */
export function dispatchAnswers(repo: string, issues: FakeCandidate[], taken: number[] = [], pulls: { number: number; headRefName: string; body?: string }[] = []): Record<string, unknown> {
  return { [`DispatchCandidates:${repo}`]: { data: { repository: {
    go: { nodes: issues.map((i) => ({
      number: i.number, title: i.title ?? `Issue ${i.number}`, createdAt: i.created ?? '2026-12-10T09:00:00Z',
      labels: { nodes: i.labels.map((name) => ({ name })) },
      issueFieldValues: { nodes: [...(i.priority ? [{ name: i.priority, field: { name: 'Priority' } }] : []), ...(i.effort ? [{ name: i.effort, field: { name: 'Effort' } }] : []), {}] },
      timelineItems: { nodes: [
        ...i.labels.map((l) => ({ __typename: 'LabeledEvent', label: { name: l }, actor: { login: i.by?.[l] ?? 'smor' } })),
        ...(i.removed ?? []).map((l) => ({ __typename: 'UnlabeledEvent', label: { name: l }, actor: { login: 'smor' } })),
        { __typename: 'LabeledEvent', label: null, actor: null },
      ] },
    })) },
    taken: { nodes: taken.map((number) => ({ number })) },
    pulls: { nodes: pulls.map((p) => ({ url: `https://github.com/${repo}/pull/${p.number}`, body: null, ...p })) },
  } } } };
}
