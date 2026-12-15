/**
 * What `wb tower` asks of GitHub, behind one port (`TowerHost`), so the rules never touch `gh` and the tests replay
 * answers (test/fake-github.ts). Reads: the project (GraphQL, its items paginated by 100) and each repo's open issues
 * and pull requests (REST). Writes (GraphQL mutations) are added by the phase that first needs each
 * (.planning/ROADMAP.md): adding an item and setting a field come with phase 2.
 *
 * The project is read as a user's project (`user(login).projectV2`): the repos' owner is a user today.
 */
import { gh, why } from "../forge.js";
/** a read that failed: the run stops before any write */
export class ReadError extends Error {
}
const json = (r, what) => {
    if (r.status !== 0)
        throw new ReadError(`${what}: ${why(r)}`);
    try {
        return JSON.parse(r.stdout);
    }
    catch {
        throw new ReadError(`${what}: not JSON`);
    }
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
/** the project's answer pages (gh --paginate --slurp) → Project; drafts and items without content are skipped */
export function parseProject(pages) {
    const ps = pages;
    if (!Array.isArray(ps) || !ps.length)
        throw new ReadError('project: no answer');
    const err = ps.find((p) => p.errors?.length)?.errors?.[0]?.message;
    if (err)
        throw new ReadError(`project: ${err}`);
    const first = ps[0].data?.user?.projectV2;
    if (!first)
        throw new ReadError('project: not found');
    const fields = {};
    for (const f of first.fields.nodes)
        if (f.id && f.name) {
            fields[f.name] = { id: f.id, name: f.name, type: f.dataType ?? '', options: Object.fromEntries((f.options ?? []).map((o) => [o.name, o.id])) };
        }
    const items = [];
    for (const p of ps)
        for (const n of p.data?.user?.projectV2?.items.nodes ?? []) {
            const c = n.content;
            if (!c?.id || !c.repository || c.number === undefined || (c.__typename !== 'Issue' && c.__typename !== 'PullRequest'))
                continue;
            const values = {};
            for (const v of n.fieldValues.nodes) {
                const name = v.field?.name;
                if (!name)
                    continue;
                const val = v.name ?? v.date ?? v.number ?? v.text;
                if (val !== undefined)
                    values[name] = val;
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
/** a repo's open issues and pull requests (both from the issues list; reviewers from the pulls list) */
export function parseOpen(repo, issuePages, pullPages) {
    const issues = issuePages.flat();
    const pulls = new Map(pullPages.flat().map((p) => [p.number, p]));
    return issues.map((i) => {
        const kind = i.pull_request ? 'pull' : 'issue';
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
const shaped = (what, f) => {
    try {
        return f();
    }
    catch (e) {
        throw e instanceof ReadError ? e : new ReadError(`${what}: unexpected answer (${e instanceof Error ? e.message : String(e)})`);
    }
};
export const ADD_ITEM = `mutation TowerAddItem($project: ID!, $content: ID!) {
  addProjectV2ItemById(input: { projectId: $project, contentId: $content }) { item { id } }
}`;
/** the value's GraphQL shape by the field's type: a single select's option id, a date, a number, a text */
const VALUE = {
    SINGLE_SELECT: { key: 'singleSelectOptionId', type: 'String!' },
    DATE: { key: 'date', type: 'Date!' },
    NUMBER: { key: 'number', type: 'Float!' },
    TEXT: { key: 'text', type: 'String!' },
};
export const setFieldMutation = (fieldType) => {
    const v = VALUE[fieldType];
    if (!v)
        throw new Error(`wb tower: can't set a ${fieldType} field`);
    return `mutation TowerSetField($project: ID!, $item: ID!, $field: ID!, $v: ${v.type}) {
  updateProjectV2ItemFieldValue(input: { projectId: $project, itemId: $item, fieldId: $field, value: { ${v.key}: $v } }) { projectV2Item { id } }
}`;
};
/** a write's answer: its JSON, or an error with GitHub's message */
const wrote = (r, what) => {
    let j;
    try {
        j = JSON.parse(r.stdout);
    }
    catch { /* not JSON */ }
    if (r.status !== 0 || j?.errors?.length)
        throw new Error(`${what}: ${j?.errors?.[0]?.message ?? why(r)}`);
    if (j === undefined)
        throw new Error(`${what}: the answer is not JSON`);
    return j;
};
export function githubTower(run = gh) {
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
            const j = wrote(run(['api', 'graphql', '-f', `query=${ADD_ITEM}`, '-f', `project=${projectId}`, '-f', `content=${contentId}`]), 'adding an item');
            const id = j.data?.addProjectV2ItemById?.item?.id;
            if (!id)
                throw new Error('adding an item: no item id in the answer');
            return id;
        },
        setField(projectId, itemId, field, value) {
            let v;
            if (field.type === 'SINGLE_SELECT') {
                const id = field.options[String(value)];
                if (!id)
                    throw new Error(`"${field.name}" has no option "${value}"`);
                v = id;
            }
            else
                v = String(value);
            // -F types a number (NUMBER is a Float); -f keeps a string a string
            const flag = field.type === 'NUMBER' ? '-F' : '-f';
            wrote(run(['api', 'graphql', '-f', `query=${setFieldMutation(field.type)}`, '-f', `project=${projectId}`, '-f', `item=${itemId}`, '-f', `field=${field.id}`, flag, `v=${v}`]), `setting ${field.name}`);
        },
    };
}
