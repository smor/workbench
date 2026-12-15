/**
 * What `wb tower` asks of GitHub, behind one port (`TowerHost`), so the rules never touch `gh` and the tests replay
 * answers (test/fake-github.ts). Reads: the project (GraphQL, its items paginated by 100) and each repo's open issues
 * and pull requests (REST). Writes (GraphQL mutations) are added by the phase that first needs each
 * (.planning/ROADMAP.md): adding an item and setting a field come with phase 2.
 *
 * The project is read as a user's project (`user(login).projectV2`): the repos' owner is a user today.
 */
import { gh, why, type Run } from '../forge.ts';

/** a field value as the project holds it: a single select's option name, a date (YYYY-MM-DD), a number, a text */
export type Value = string | number;

export type Field = { id: string; name: string; type: string; options: Record<string, string> };

export type Item = {
  /** the project item's id */
  itemId: string;
  /** `owner/name#n` */
  content: string;
  /** the issue's or pull request's node id */
  contentId: string;
  kind: 'issue' | 'pull';
  state: 'open' | 'closed' | 'merged';
  /** field name → value, for the fields that have one */
  values: Record<string, Value>;
};

/** the project's last status update */
export type ProjectStatus = { status: string; body: string };
export type Project = { id: string; title: string; fields: Record<string, Field>; items: Item[]; status?: ProjectStatus };

/** an open issue or pull request of a repo, as the rules read it */
export type Open = {
  /** `owner/name#n` */
  content: string;
  contentId: string;
  repo: string;
  number: number;
  kind: 'issue' | 'pull';
  title: string;
  labels: string[];
  /** the issue type's name (Task, Bug, Feature, Nightly); undefined for none and for pull requests */
  type?: string;
  author: string;
  created: string;
  /** pull requests: the logins asked for a review */
  reviewers: string[];
  /** pull requests: a draft (still being built) */
  draft?: boolean;
};

/** one night as its job appends it to its history file (wb nightly's line; older lines lack the counts) */
export type NightLine = {
  at: string;
  ref?: string;
  tip: string | null;
  green: boolean;
  minutes: number | null;
  files?: number | null;
  red?: string[] | null;
  tests?: number | null;
  failures?: number | null;
  redTests?: string[] | null;
  report?: string;
  error?: string;
};

/** an issue labelled `nightly`, open or closed, with its last comments and its Priority */
export type NightIssue = { number: number; nodeId: string; state: 'open' | 'closed'; title: string; body: string; comments: string[]; priority?: string };

/** an issue field of the repo's owner (Priority): its id and its options' ids by name */
export type IssueField = { id: string; options: Record<string, string> };

/**
 * what a repo holds for its night jobs: whether the `nightly` label exists, its pinned issues, its `nightly` issues
 * (the 100 open ones updated last: a night issue is updated every night; and the 30 closed ones updated last: a closed night issue to reopen), its Priority field
 */
export type NightRepo = { label: boolean; pinned: number[]; issues: NightIssue[]; priority?: IssueField };

/** a night job's state for the rules: its config, its last nights (oldest first), its repo's night issues */
export type Night = { repo: string; job: string; historyPath: string; history: NightLine[]; at: NightRepo };

export type TowerHost = {
  project(owner: string, number: number): Project;
  openItems(repo: string): Open[];
  nightRepo(repo: string): NightRepo;
  addItem(projectId: string, contentId: string): string;
  setField(projectId: string, itemId: string, field: Field, value: Value): void;
  clearField(projectId: string, itemId: string, field: Field): void;
  createLabel(repo: string, name: string, color: string, description: string): void;
  createIssue(repo: string, i: { title: string; body: string; labels: string[]; type?: string }): { number: number; nodeId: string };
  editIssue(repo: string, number: number, e: { body?: string; state?: 'open' }): void;
  comment(repo: string, number: number, body: string): void;
  pin(issueId: string): void;
  /** set a single-select issue field (Priority) on an issue */
  setIssueField(issueId: string, fieldId: string, optionId: string): void;
  /** post the project's status update */
  statusUpdate(projectId: string, status: string, body: string): void;
};

/** a read that failed: the run stops before any write */
export class ReadError extends Error {}

const json = (r: ReturnType<Run>, what: string): unknown => {
  if (r.status !== 0) throw new ReadError(`${what}: ${why(r)}`);
  try { return JSON.parse(r.stdout); } catch { throw new ReadError(`${what}: not JSON`); }
};

export const PROJECT_QUERY = `query TowerProject($owner: String!, $number: Int!, $endCursor: String) {
  user(login: $owner) {
    projectV2(number: $number) {
      id title
      statusUpdates(first: 1, orderBy: { field: CREATED_AT, direction: DESC }) { nodes { status body } }
      fields(first: 50) { nodes { ... on ProjectV2FieldCommon { id name dataType } ... on ProjectV2SingleSelectField { options { id name } } } }
      items(first: 100, after: $endCursor) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id
          content { __typename ... on Issue { id number state repository { nameWithOwner } } ... on PullRequest { id number state repository { nameWithOwner } } }
          fieldValues(first: 30) { nodes { __typename
            ... on ProjectV2ItemFieldSingleSelectValue { name field { ... on ProjectV2FieldCommon { name } } }
            ... on ProjectV2ItemFieldDateValue { date field { ... on ProjectV2FieldCommon { name } } }
            ... on ProjectV2ItemFieldNumberValue { number field { ... on ProjectV2FieldCommon { name } } }
            ... on ProjectV2ItemFieldTextValue { text field { ... on ProjectV2FieldCommon { name } } } } }
        }
      }
    }
  }
}`;

type GqlProject = {
  id: string; title: string;
  statusUpdates?: { nodes: { status: string | null; body: string | null }[] };
  fields: { nodes: ({ id?: string; name?: string; dataType?: string; options?: { id: string; name: string }[] })[] };
  items: { nodes: {
    id: string;
    content: { __typename: string; id?: string; number?: number; state?: string; repository?: { nameWithOwner: string } } | null;
    fieldValues: { nodes: { __typename: string; name?: string; date?: string; number?: number; text?: string; field?: { name?: string } }[] };
  }[] };
};

/** the project's answer pages (gh --paginate --slurp) → Project; drafts and items without content are skipped */
export function parseProject(pages: unknown): Project {
  const ps = (pages as { data?: { user?: { projectV2?: GqlProject | null } }; errors?: { message: string }[] }[]);
  if (!Array.isArray(ps) || !ps.length) throw new ReadError('project: no answer');
  const err = ps.find((p) => p.errors?.length)?.errors?.[0]?.message;
  if (err) throw new ReadError(`project: ${err}`);
  const first = ps[0]!.data?.user?.projectV2;
  if (!first) throw new ReadError('project: not found');
  const fields: Record<string, Field> = {};
  for (const f of first.fields.nodes) if (f.id && f.name) {
    fields[f.name] = { id: f.id, name: f.name, type: f.dataType ?? '', options: Object.fromEntries((f.options ?? []).map((o) => [o.name, o.id])) };
  }
  const items: Item[] = [];
  for (const p of ps) for (const n of p.data?.user?.projectV2?.items.nodes ?? []) {
    const c = n.content;
    if (!c?.id || !c.repository || c.number === undefined || (c.__typename !== 'Issue' && c.__typename !== 'PullRequest')) continue;
    const values: Record<string, Value> = {};
    for (const v of n.fieldValues.nodes) {
      const name = v.field?.name;
      if (!name) continue;
      const val = v.name ?? v.date ?? v.number ?? v.text;
      if (val !== undefined) values[name] = val;
    }
    items.push({
      itemId: n.id, content: `${c.repository.nameWithOwner}#${c.number}`, contentId: c.id,
      kind: c.__typename === 'Issue' ? 'issue' : 'pull',
      state: c.state === 'MERGED' ? 'merged' : c.state === 'CLOSED' ? 'closed' : 'open',
      values,
    });
  }
  const st = first.statusUpdates?.nodes[0];
  return { id: first.id, title: first.title, fields, items, ...(st ? { status: { status: st.status ?? '', body: st.body ?? '' } } : {}) };
}

type RestIssue = { number: number; node_id: string; title: string; labels: ({ name: string } | string)[]; type?: { name: string } | null; user?: { login: string } | null; created_at: string; pull_request?: unknown };
type RestPull = { number: number; draft?: boolean; requested_reviewers?: { login: string }[] };

/** a repo's open issues and pull requests (both from the issues list; reviewers from the pulls list) */
export function parseOpen(repo: string, issuePages: unknown, pullPages: unknown): Open[] {
  const issues = (issuePages as RestIssue[][]).flat();
  const pulls = new Map((pullPages as RestPull[][]).flat().map((p) => [p.number, p]));
  return issues.map((i) => {
    const kind = i.pull_request ? 'pull' as const : 'issue' as const;
    return {
      content: `${repo}#${i.number}`, contentId: i.node_id, repo, number: i.number, kind, title: i.title,
      labels: i.labels.map((l) => (typeof l === 'string' ? l : l.name)),
      ...(kind === 'issue' && i.type?.name ? { type: i.type.name } : {}),
      author: i.user?.login ?? '', created: i.created_at, reviewers: kind === 'pull' ? (pulls.get(i.number)?.requested_reviewers ?? []).map((r) => r.login) : [],
      ...(kind === 'pull' ? { draft: pulls.get(i.number)?.draft === true } : {}),
    };
  });
}

/** an answer of an unexpected shape is a failed read too, not a crash */
const shaped = <T>(what: string, f: () => T): T => {
  try { return f(); } catch (e) { throw e instanceof ReadError ? e : new ReadError(`${what}: unexpected answer (${e instanceof Error ? e.message : String(e)})`); }
};

export const NIGHT_QUERY = `query TowerNights($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    label(name: "nightly") { id }
    pinnedIssues(first: 10) { nodes { issue { number } } }
    open: issues(first: 100, labels: ["nightly"], states: [OPEN], orderBy: { field: UPDATED_AT, direction: DESC }) { nodes { ...TowerNightIssue } }
    closed: issues(first: 30, labels: ["nightly"], states: [CLOSED], orderBy: { field: UPDATED_AT, direction: DESC }) { nodes { ...TowerNightIssue } }
    issueFields(first: 50) { nodes { ... on IssueFieldSingleSelect { id name options { id name } } } }
  }
}
fragment TowerNightIssue on Issue {
  number id state title body
  comments(last: 30) { nodes { body } }
  issueFieldValues(first: 10) { nodes { ... on IssueFieldSingleSelectValue { name field { ... on IssueFieldSingleSelect { name } } } } }
}`;

type GqlNightIssue = { number: number; id: string; state: string; title: string; body: string; comments?: { nodes: { body: string }[] }; issueFieldValues?: { nodes: { name?: string; field?: { name?: string } }[] } };
type GqlNights = { data?: { repository?: {
  label: { id: string } | null;
  pinnedIssues: { nodes: { issue: { number: number } }[] };
  open: { nodes: GqlNightIssue[] };
  closed: { nodes: GqlNightIssue[] };
  issueFields?: { nodes: { id?: string; name?: string; options?: { id: string; name: string }[] }[] };
} | null }; errors?: { message: string }[] };

export function parseNightRepo(j: unknown): NightRepo {
  const g = j as GqlNights;
  if (g.errors?.length) throw new ReadError(g.errors[0]!.message);
  const r = g.data?.repository;
  if (!r) throw new ReadError('repository not found');
  const p = r.issueFields?.nodes.find((f) => f.name === 'Priority' && f.id);
  return {
    label: r.label !== null,
    pinned: r.pinnedIssues.nodes.map((n) => n.issue.number),
    issues: [...r.open.nodes, ...r.closed.nodes].map((i) => {
      const priority = i.issueFieldValues?.nodes.find((v) => v.field?.name === 'Priority')?.name;
      return { number: i.number, nodeId: i.id, state: i.state === 'CLOSED' ? 'closed' as const : 'open' as const, title: i.title, body: i.body, comments: (i.comments?.nodes ?? []).map((c) => c.body), ...(priority ? { priority } : {}) };
    }),
    ...(p ? { priority: { id: p.id!, options: Object.fromEntries((p.options ?? []).map((o) => [o.name, o.id])) } } : {}),
  };
}

export const CLEAR_FIELD = `mutation TowerClearField($project: ID!, $item: ID!, $field: ID!) {
  clearProjectV2ItemFieldValue(input: { projectId: $project, itemId: $item, fieldId: $field }) { projectV2Item { id } }
}`;

export const SET_ISSUE_FIELD = `mutation TowerSetIssueField($issue: ID!, $field: ID!, $option: ID!) {
  setIssueFieldValue(input: { issueId: $issue, issueFields: [{ fieldId: $field, singleSelectOptionId: $option }] }) { issue { number } }
}`;

export const STATUS_UPDATE = `mutation TowerStatusUpdate($project: ID!, $status: ProjectV2StatusUpdateStatus!, $body: String!) {
  createProjectV2StatusUpdate(input: { projectId: $project, status: $status, body: $body }) { statusUpdate { id } }
}`;

export const PIN = `mutation TowerPin($id: ID!) { pinIssue(input: { issueId: $id }) { issue { id } } }`;

export const ADD_ITEM = `mutation TowerAddItem($project: ID!, $content: ID!) {
  addProjectV2ItemById(input: { projectId: $project, contentId: $content }) { item { id } }
}`;

/** the value's GraphQL shape by the field's type: a single select's option id, a date, a number, a text */
const VALUE: Record<string, { key: string; type: string }> = {
  SINGLE_SELECT: { key: 'singleSelectOptionId', type: 'String!' },
  DATE: { key: 'date', type: 'Date!' },
  NUMBER: { key: 'number', type: 'Float!' },
  TEXT: { key: 'text', type: 'String!' },
};

export const setFieldMutation = (fieldType: string) => {
  const v = VALUE[fieldType];
  if (!v) throw new Error(`wb tower: can't set a ${fieldType} field`);
  return `mutation TowerSetField($project: ID!, $item: ID!, $field: ID!, $v: ${v.type}) {
  updateProjectV2ItemFieldValue(input: { projectId: $project, itemId: $item, fieldId: $field, value: { ${v.key}: $v } }) { projectV2Item { id } }
}`;
};

/** a write's answer: its JSON, or an error with GitHub's message */
const wrote = (r: ReturnType<Run>, what: string): unknown => {
  let j: { errors?: { message: string }[] } | undefined;
  try { j = JSON.parse(r.stdout); } catch { /* not JSON */ }
  if (r.status !== 0 || j?.errors?.length) throw new Error(`${what}: ${j?.errors?.[0]?.message ?? why(r)}`);
  if (j === undefined) throw new Error(`${what}: the answer is not JSON`);
  return j;
};

export function githubTower(run: Run = gh): TowerHost {
  return {
    project(owner, number) {
      const r = run(['api', 'graphql', '--paginate', '--slurp', '-f', `query=${PROJECT_QUERY}`, '-f', `owner=${owner}`, '-F', `number=${number}`]);
      return shaped(`project ${owner}/${number}`, () => parseProject(json(r, `project ${owner}/${number}`)));
    },
    openItems(repo) {
      const i = json(run(['api', '--paginate', '--slurp', `repos/${repo}/issues?state=open&per_page=100`]), `${repo} issues`);
      const p = json(run(['api', '--paginate', '--slurp', `repos/${repo}/pulls?state=open&per_page=100`]), `${repo} pulls`);
      return shaped(`${repo} issues`, () => parseOpen(repo, i, p));
    },
    nightRepo(repo) {
      const [owner, name] = repo.split('/');
      const r = run(['api', 'graphql', '-f', `query=${NIGHT_QUERY}`, '-f', `owner=${owner}`, '-f', `name=${name}`]);
      return shaped(`${repo} night issues`, () => parseNightRepo(json(r, `${repo} night issues`)));
    },
    addItem(projectId, contentId) {
      const j = wrote(run(['api', 'graphql', '-f', `query=${ADD_ITEM}`, '-f', `project=${projectId}`, '-f', `content=${contentId}`]), 'adding an item') as { data?: { addProjectV2ItemById?: { item?: { id?: string } } } };
      const id = j.data?.addProjectV2ItemById?.item?.id;
      if (!id) throw new Error('adding an item: no item id in the answer');
      return id;
    },
    setField(projectId, itemId, field, value) {
      let v: string;
      if (field.type === 'SINGLE_SELECT') {
        const id = field.options[String(value)];
        if (!id) throw new Error(`"${field.name}" has no option "${value}"`);
        v = id;
      } else v = String(value);
      // -F types a number (NUMBER is a Float); -f keeps a string a string
      const flag = field.type === 'NUMBER' ? '-F' : '-f';
      wrote(run(['api', 'graphql', '-f', `query=${setFieldMutation(field.type)}`, '-f', `project=${projectId}`, '-f', `item=${itemId}`, '-f', `field=${field.id}`, flag, `v=${v}`]), `setting ${field.name}`);
    },
    clearField(projectId, itemId, field) {
      wrote(run(['api', 'graphql', '-f', `query=${CLEAR_FIELD}`, '-f', `project=${projectId}`, '-f', `item=${itemId}`, '-f', `field=${field.id}`]), `clearing ${field.name}`);
    },
    createLabel(repo, name, color, description) {
      wrote(run(['api', '-X', 'POST', `repos/${repo}/labels`, '-f', `name=${name}`, '-f', `color=${color}`, '-f', `description=${description}`]), `creating the label ${name}`);
    },
    createIssue(repo, i) {
      const j = wrote(run(['api', '-X', 'POST', `repos/${repo}/issues`, '-f', `title=${i.title}`, '-f', `body=${i.body}`, ...i.labels.flatMap((l) => ['-f', `labels[]=${l}`]), ...(i.type ? ['-f', `type=${i.type}`] : [])]), 'opening an issue') as { number?: number; node_id?: string };
      if (!j.number || !j.node_id) throw new Error('opening an issue: no number in the answer');
      return { number: j.number, nodeId: j.node_id };
    },
    editIssue(repo, number, e) {
      wrote(run(['api', '-X', 'PATCH', `repos/${repo}/issues/${number}`, ...(e.body !== undefined ? ['-f', `body=${e.body}`] : []), ...(e.state ? ['-f', `state=${e.state}`] : [])]), `editing #${number}`);
    },
    comment(repo, number, body) {
      wrote(run(['api', '-X', 'POST', `repos/${repo}/issues/${number}/comments`, '-f', `body=${body}`]), `commenting #${number}`);
    },
    setIssueField(issueId, fieldId, optionId) {
      wrote(run(['api', 'graphql', '-f', `query=${SET_ISSUE_FIELD}`, '-f', `issue=${issueId}`, '-f', `field=${fieldId}`, '-f', `option=${optionId}`]), 'setting an issue field');
    },
    statusUpdate(projectId, status, body) {
      wrote(run(['api', 'graphql', '-f', `query=${STATUS_UPDATE}`, '-f', `project=${projectId}`, '-f', `status=${status}`, '-f', `body=${body}`]), 'posting the status update');
    },
    pin(issueId) {
      wrote(run(['api', 'graphql', '-f', `query=${PIN}`, '-f', `id=${issueId}`]), 'pinning');
    },
  };
}
