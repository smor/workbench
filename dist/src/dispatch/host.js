/**
 * What `wb dispatch` reads from GitHub, through `gh` (the owner's user token on the Mac): per repo, the open issues
 * labelled `go` with their labels, Priority and who added each label, and the open issues carrying `taken:local`.
 * One GraphQL call per repo (#12 said the REST issue-field API: GraphQL gives the same values in one call).
 */
import { gh } from "../forge.js";
import { ReadError } from "../tower/host.js";
/** a write gh refused: its reason */
const wrote = (r, what) => {
    if (r.status !== 0)
        throw new Error(`${what}: ${(r.stderr || r.stdout).trim().split('\n').at(-1) || 'gh failed'}`);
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
  }
}`;
/** who added each label the last time, undefined when it was removed after (or never seen in the last 100 events) */
export function labelledBy(events) {
    const out = {};
    for (const e of events) {
        if (!e.label)
            continue;
        if (e.__typename === 'LabeledEvent')
            out[e.label.name] = e.actor?.login ?? 'ghost';
        else if (e.__typename === 'UnlabeledEvent')
            out[e.label.name] = undefined;
    }
    return out;
}
export function parseCandidates(repo, answer) {
    const a = answer;
    if (a.errors?.length)
        throw new ReadError(`${repo}: ${a.errors[0].message}`);
    const r = a.data?.repository;
    if (!r)
        throw new ReadError(`${repo}: not found`);
    return {
        candidates: r.go.nodes.map((i) => {
            const field = (n) => i.issueFieldValues?.nodes.find((v) => v.field?.name === n)?.name;
            const priority = field('Priority'), effort = field('Effort');
            return { repo, number: i.number, title: i.title, created: i.createdAt, labels: i.labels.nodes.map((l) => l.name), labelledBy: labelledBy(i.timelineItems.nodes), ...(priority ? { priority } : {}), ...(effort ? { effort } : {}) };
        }).filter((c) => c.labels.includes('ready-for-agent')),
        running: r.taken.nodes.map((n) => n.number),
    };
}
export function githubDispatch(run = gh) {
    return {
        read(repo) {
            const [owner, name] = repo.split('/');
            const r = run(['api', 'graphql', '-f', `query=${CANDIDATES_QUERY}`, '-f', `owner=${owner}`, '-f', `name=${name}`]);
            if (r.status !== 0)
                throw new ReadError(`${repo}: ${(r.stderr || r.stdout).trim().split('\n').at(-1) || 'gh failed'}`);
            let answer;
            try {
                answer = JSON.parse(r.stdout);
            }
            catch {
                throw new ReadError(`${repo}: not JSON`);
            }
            try {
                return parseCandidates(repo, answer);
            }
            catch (e) {
                throw e instanceof ReadError ? e : new ReadError(`${repo}: unexpected answer (${e instanceof Error ? e.message : String(e)})`);
            }
        },
        labels(repo, number) {
            const r = run(['api', `repos/${repo}/issues/${number}`, '--jq', '[.labels[].name]']);
            if (r.status !== 0)
                throw new ReadError(`reading the labels of ${repo}#${number}: ${(r.stderr || r.stdout).trim().split('\n').at(-1) || 'gh failed'}`);
            return JSON.parse(r.stdout);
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
