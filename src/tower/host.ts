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

export type Project = { id: string; title: string; fields: Record<string, Field>; items: Item[] };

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

export type TowerHost = {
  project(owner: string, number: number): Project;
  openItems(repo: string): Open[];
  // writes, implemented by the phases that use them
  addItem(projectId: string, contentId: string): string;
  setField(projectId: string, itemId: string, field: Field, value: Value): void;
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
  return { id: first.id, title: first.title, fields, items };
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
  };
}
