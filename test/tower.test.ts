import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { loadConfig, problems, type Tower } from '../src/config.ts';
import { githubTower, nextStep, tower, type Change, type Item, type Open, type Rule, type TowerHost } from '../src/tower/index.ts';
import { fakeGh, projectPages, Raw, repoAnswers } from './fake-github.ts';
import { tmp } from './helpers.ts';

const TOWER: Tower = {
  repos: ['smor/a', 'smor/b'],
  project: { owner: 'smor', number: 3 },
  owner: 'smor',
  nights: [{ repo: 'smor/a', job: 'nightly', history: '/x/history.jsonl' }],
};

/** a fake GitHub with project items over two pages and open issues and pulls in two repos */
function github() {
  const items = [
    ...Array.from({ length: 120 }, (_, i) => ({ repo: 'smor/a', number: i + 1, values: { 'Prochain pas': 'Rien' } })),
    { repo: 'smor/b', number: 7, kind: 'pull' as const, values: { Status: 'In review', Tests: 12, 'Dernière nuit': '2026-12-14' } },
    { repo: 'smor/b', number: 8, state: 'MERGED' as const, kind: 'pull' as const },
  ];
  return fakeGh({
    TowerProject: projectPages(items, { perPage: 100 }),
    ...repoAnswers('smor/a', [{ number: 1, labels: ['ready-for-agent', 'go'], type: 'Task' }, { number: 121 }]),
    ...repoAnswers('smor/b', [{ number: 7, kind: 'pull', reviewers: ['smor'], labels: ['enhancement'] }]),
  });
}

const log = () => { const lines: string[] = []; return { lines, log: (s: string) => { lines.push(s); } }; };

describe('wb tower: the config', () => {
  it('takes a tower section and expands ~ in the night histories', () => {
    const r = tmp('wb-repo-');
    mkdirSync(join(r, '.git'));
    writeFileSync(join(r, 'workbench.json'), JSON.stringify({ name: 't', tower: { ...TOWER, nights: [{ repo: 'smor/a', job: 'nightly', history: '~/x/history.jsonl' }] } }));
    const c = loadConfig(r);
    assert.deepEqual(c.tower?.repos, ['smor/a', 'smor/b']);
    assert.equal(c.tower?.nights[0]?.history, join(homedir(), 'x/history.jsonl'));
  });
  it('a repo without one has none', () => {
    const r = tmp('wb-repo-');
    mkdirSync(join(r, '.git'));
    assert.equal(loadConfig(r).tower, undefined);
  });
  it('refuses a typo, a repo that is not owner/name, a night of another repo, a missing owner', () => {
    assert.deepEqual(problems({ tower: { ...TOWER, repo: 'x' } }), ['tower: unknown key "repo"']);
    assert.deepEqual(problems({ tower: { ...TOWER, repos: ['smor/a', 'b'], nights: [] } }), ['tower.repos: "b" is not owner/name']);
    assert.deepEqual(problems({ tower: { ...TOWER, nights: [{ repo: 'smor/c', job: 'nightly', history: 'h' }] } }), ['tower.nights[0].repo: one of tower.repos']);
    assert.deepEqual(problems({ tower: { repos: ['smor/a'], project: { owner: 'smor', number: 3, x: 1 } } }), ['tower.project: unknown key "x"', 'tower.owner: a login']);
    assert.deepEqual(problems({ tower: [] }), ['tower: an object']);
    assert.deepEqual(problems({ tower: { ...TOWER, repos: ['smor/a', 'smor/A'], nights: [] } }), ['tower.repos: a repo is listed twice']);
  });
  it('an answer of an unexpected shape is a failed read, exit 2', () => {
    const gh = fakeGh({ TowerProject: projectPages([]), ...repoAnswers('smor/a', []), 'repos/smor/b/issues?state=open&per_page=100': { message: 'not a list' }, 'repos/smor/b/pulls?state=open&per_page=100': [[]] });
    const out = log();
    assert.equal(tower({ tower: TOWER }, { host: githubTower(gh.run), log: out.log }), 2);
    assert.match(out.lines[0] ?? '', /^wb tower: could not read GitHub, nothing changed: smor\/b issues: unexpected answer/);
  });
  it('the fake sees every kind of write', () => {
    const gh = fakeGh({ 'repos/o/r/issues': {}, M: {}, 'repos/o/r/labels': {} });
    gh.run(['api', 'repos/o/r/issues', '-f', 'title=x']);
    gh.run(['api', '--method', 'PATCH', 'repos/o/r/issues']);
    gh.run(['api', 'graphql', '-f', 'query=mutation M { x }']);
    gh.run(['api', '-X', 'GET', 'repos/o/r/labels', '-f', 'per_page=100']);
    assert.equal(gh.writes.length, 3);
  });
});

describe('wb tower: reading GitHub', () => {
  it('reads the project over its pages, skipping drafts, with each item\'s field values', () => {
    const gh = github();
    const p = githubTower(gh.run).project('smor', 3);
    assert.equal(p.title, 'Tour de contrôle');
    assert.equal(p.items.length, 122);
    assert.deepEqual(p.fields['Prochain pas']?.options, { Moi: 'O_Moi', Agent: 'O_Agent', 'Autre dépôt': 'O_Autre dépôt', Nuit: 'O_Nuit', Rien: 'O_Rien' });
    const pr = p.items.find((i) => i.content === 'smor/b#7');
    assert.deepEqual(pr && { kind: pr.kind, state: pr.state, values: pr.values }, { kind: 'pull', state: 'open', values: { Title: 'Item 7', Status: 'In review', Tests: 12, 'Dernière nuit': '2026-12-14' } });
    assert.equal(p.items.find((i) => i.content === 'smor/b#8')?.state, 'merged');
    assert.equal(p.items.find((i) => i.content === 'smor/a#120')?.values['Prochain pas'], 'Rien');
  });
  it('reads a repo\'s open issues and pulls: labels, type, the reviewers asked', () => {
    const gh = github();
    const host = githubTower(gh.run);
    const [i1, i121] = host.openItems('smor/a');
    assert.deepEqual(i1 && { content: i1.content, kind: i1.kind, labels: i1.labels, type: i1.type, reviewers: i1.reviewers }, { content: 'smor/a#1', kind: 'issue', labels: ['ready-for-agent', 'go'], type: 'Task', reviewers: [] });
    assert.equal(i121?.type, undefined);
    const [p7] = host.openItems('smor/b');
    assert.deepEqual(p7 && { kind: p7.kind, reviewers: p7.reviewers, type: p7.type }, { kind: 'pull', reviewers: ['smor'], type: undefined });
  });
  it('a call the fake was not given fails loudly', () => {
    const gh = fakeGh({});
    assert.throws(() => githubTower(gh.run).openItems('smor/z'), /no answer for repos\/smor\/z\/issues/);
  });
});

/** a rule that adds one item and sets a field on it and on another */
const rule: Rule = (s) => [
  { kind: 'add-item', content: 'smor/a#121', contentId: s.open.find((o) => o.content === 'smor/a#121')!.contentId },
  { kind: 'set-field', content: 'smor/a#121', field: 'Prochain pas', to: 'Rien' },
  { kind: 'set-field', content: 'smor/a#1', field: 'Prochain pas', from: 'Rien', to: 'Agent' },
];

/** the reads of the fake GitHub, and writes recorded instead of made */
function recording(failOn?: string) {
  const gh = github();
  const real = githubTower(gh.run);
  const writes: string[] = [];
  const host: TowerHost = {
    ...real,
    addItem: (_p, contentId) => { writes.push(`add ${contentId}`); return 'PVTI_new'; },
    setField: (_p, itemId, field, value) => {
      if (itemId === failOn) throw new Error('refused');
      writes.push(`set ${itemId} ${field.name}=${value}`);
    },
  };
  return { gh, host, writes };
}

describe('wb tower: plan, then apply', () => {
  it('--dry prints every change and writes nothing', () => {
    const { gh, host, writes } = recording();
    const out = log();
    assert.equal(tower({ tower: TOWER }, { dry: true, host, log: out.log, rules: [rule] }), 0);
    assert.deepEqual(out.lines, [
      'Tour de contrôle: 122 items, 3 open in 2 repos, 3 changes (dry run: nothing written)',
      '  smor/a#121: add to the project',
      '  smor/a#121 Prochain pas: — → Rien',
      '  smor/a#1 Prochain pas: Rien → Agent',
    ]);
    assert.deepEqual(writes, []);
    assert.deepEqual(gh.writes, []);
  });
  it('--dry through gh itself: no write call reaches it', () => {
    const gh = github();
    assert.equal(tower({ tower: TOWER }, { dry: true, host: githubTower(gh.run), log: log().log, rules: [rule] }), 0);
    assert.deepEqual(gh.writes, []);
    assert.deepEqual(gh.calls.map((c) => c.key), ['TowerProject', 'repos/smor/a/issues?state=open&per_page=100', 'repos/smor/a/pulls?state=open&per_page=100', 'repos/smor/b/issues?state=open&per_page=100', 'repos/smor/b/pulls?state=open&per_page=100']);
  });
  it('a real run applies them in order; a new item gets its field in the same run', () => {
    const { host, writes } = recording();
    const out = log();
    assert.equal(tower({ tower: TOWER }, { host, log: out.log, rules: [rule] }), 0);
    assert.deepEqual(writes, ['add I_smor_a_121', 'set PVTI_new Prochain pas=Rien', 'set PVTI_smor_a_1 Prochain pas=Agent']);
    assert.equal(out.lines.at(-1), '3 done');
  });
  it('a failed write is reported, the others still made, exit 1', () => {
    const { host, writes } = recording('PVTI_new');
    const out = log();
    assert.equal(tower({ tower: TOWER }, { host, log: out.log, rules: [rule] }), 1);
    assert.deepEqual(writes, ['add I_smor_a_121', 'set PVTI_smor_a_1 Prochain pas=Agent']);
    assert.ok(out.lines.includes('  FAILED smor/a#121 Prochain pas: — → Rien: refused'));
    assert.equal(out.lines.at(-1), '2 done, 1 failed');
  });
  it('a field or an option the project lacks fails that change only', () => {
    const { host } = recording();
    const out = log();
    const bad: Rule = () => [{ kind: 'set-field', content: 'smor/a#1', field: 'Nope', to: 'x' }, { kind: 'set-field', content: 'smor/a#2', field: 'Prochain pas', to: 'Plus tard' }, { kind: 'set-field', content: 'smor/z#1', field: 'Prochain pas', to: 'Moi' }];
    assert.equal(tower({ tower: TOWER }, { host, log: out.log, rules: [bad] }), 1);
    assert.deepEqual(out.lines.filter((l) => l.includes('FAILED')).map((l) => l.split(': ').at(-1)), ['the project has no field "Nope"', '"Prochain pas" has no option "Plus tard"', 'not in the project']);
  });
  it('a read that fails stops the run before any write, exit 2', () => {
    const gh = fakeGh({ TowerProject: projectPages([]), [`repos/smor/a/issues?state=open&per_page=100`]: new Error('Bad credentials') });
    const out = log();
    const changes: Change[] = [];
    assert.equal(tower({ tower: TOWER }, { host: githubTower(gh.run), log: out.log, rules: [() => { changes.push({ kind: 'add-item', content: 'x', contentId: 'y' }); return changes; }] }), 2);
    assert.deepEqual(changes, []);
    assert.deepEqual(gh.writes, []);
    assert.deepEqual(out.lines, ['wb tower: could not read GitHub, nothing changed: smor/a issues: Bad credentials']);
  });
  it('the project not found is a failed read too', () => {
    const gh = fakeGh({ TowerProject: [{ data: { user: { projectV2: null } } }] });
    const out = log();
    assert.equal(tower({ tower: TOWER }, { host: githubTower(gh.run), log: out.log }), 2);
    assert.deepEqual(out.lines, ['wb tower: could not read GitHub, nothing changed: project: not found']);
  });
  it('no rule: 0 changes; no tower section: exit 2', () => {
    const { host } = recording();
    const out = log();
    assert.equal(tower({ tower: TOWER }, { host, log: out.log, rules: [] }), 0);
    assert.deepEqual(out.lines, ['Tour de contrôle: 122 items, 3 open in 2 repos, 0 changes']);
    const o2 = log();
    assert.equal(tower({}, { log: o2.log }), 2);
    assert.deepEqual(o2.lines, ['wb tower: workbench.json has no tower section']);
  });
});

/** an open issue or pull request as the repos' answers give it, and its project item when it has one */
const open = (o: Partial<Open> & { number: number }): Open => ({ content: `smor/a#${o.number}`, contentId: `I_${o.number}`, repo: 'smor/a', kind: 'issue', title: 't', labels: [], author: 'smor', created: '2026-12-01T10:00:00Z', reviewers: [], ...o });
const item = (values: Item['values']): Item => ({ itemId: 'PVTI_x', content: 'smor/a#1', contentId: 'I_1', kind: 'issue', state: 'open', values });

describe('wb tower: Prochain pas', () => {
  const cases: [string, Open, Item | undefined, string][] = [
    ['needs-author', open({ number: 1, labels: ['needs-author'] }), undefined, 'Moi'],
    ['where:owner', open({ number: 1, labels: ['where:owner'] }), undefined, 'Moi'],
    ['a pull asking the owner for a review', open({ number: 1, kind: 'pull', reviewers: ['bot', 'smor'] }), undefined, 'Moi'],
    ['a draft pull asking someone else', open({ number: 1, kind: 'pull', reviewers: ['bot'], draft: true }), undefined, 'Rien'],
    ['a ready pull, no review asked (opened as the owner)', open({ number: 1, kind: 'pull', draft: false }), undefined, 'Moi'],
    ['a draft pull', open({ number: 1, kind: 'pull', draft: true, labels: ['ready-for-agent'] }), undefined, 'Agent'],
    ['Status In review', open({ number: 1 }), item({ Status: 'In review' }), 'Moi'],
    ['Status In progress', open({ number: 1 }), item({ Status: 'In progress' }), 'Rien'],
    ['ready-for-agent', open({ number: 1, labels: ['ready-for-agent', 'go'] }), undefined, 'Agent'],
    ['blocked', open({ number: 1, labels: ['blocked'] }), undefined, 'Autre dépôt'],
    ['request', open({ number: 1, labels: ['request'] }), undefined, 'Autre dépôt'],
    ['type Nightly', open({ number: 1, type: 'Nightly' }), undefined, 'Nuit'],
    ['label nightly', open({ number: 1, labels: ['nightly'] }), undefined, 'Nuit'],
    ['nothing', open({ number: 1, labels: ['enhancement'], type: 'Task' }), undefined, 'Rien'],
    ['needs-author + ready-for-agent', open({ number: 1, labels: ['ready-for-agent', 'needs-author'] }), undefined, 'Moi'],
    ['ready-for-agent + blocked', open({ number: 1, labels: ['blocked', 'ready-for-agent'] }), undefined, 'Agent'],
    ['nightly + needs-author', open({ number: 1, labels: ['nightly', 'needs-author'] }), undefined, 'Moi'],
    ['request + nightly', open({ number: 1, labels: ['nightly', 'request'] }), undefined, 'Autre dépôt'],
  ];
  for (const [name, o, i, want] of cases) it(`${name} → ${want}`, () => assert.equal(nextStep(o, i, 'smor'), want));
});

describe('wb tower: the project follows the issues', () => {
  /** a project and repos where: a#1 is Agent already, a#2 says Rien but asks for the owner, a#3 is not in the project,
   * b#4 (closed in the project, other value) is left alone, c#5 belongs to a repo outside the tower */
  function world(writes: Record<string, unknown> = {}) {
    return fakeGh({
      TowerProject: projectPages([
        { repo: 'smor/a', number: 1, values: { 'Prochain pas': 'Agent' } },
        { repo: 'smor/a', number: 2, values: { 'Prochain pas': 'Rien' } },
        { repo: 'smor/b', number: 4, state: 'CLOSED', values: { 'Prochain pas': 'Moi' } },
        { repo: 'smor/c', number: 5, values: { 'Prochain pas': 'Moi' } },
      ]),
      ...repoAnswers('smor/a', [{ number: 1, labels: ['ready-for-agent'] }, { number: 2, labels: ['needs-author'] }, { number: 3, kind: 'pull', reviewers: ['smor'] }]),
      ...repoAnswers('smor/b', []),
      TowerAddItem: { data: { addProjectV2ItemById: { item: { id: 'PVTI_new' } } } },
      TowerSetField: { data: { updateProjectV2ItemFieldValue: { projectV2Item: { id: 'x' } } } },
      ...writes,
    });
  }
  it('adds what the project lacks and sets Prochain pas where it differs, nothing else', () => {
    const gh = world();
    const out = log();
    assert.equal(tower({ tower: TOWER }, { host: githubTower(gh.run), log: out.log }), 0);
    assert.deepEqual(out.lines, [
      'Tour de contrôle: 4 items, 3 open in 2 repos, 3 changes',
      '  smor/a#2 Prochain pas: Rien → Moi',
      '  smor/a#3: add to the project',
      '  smor/a#3 Prochain pas: — → Moi',
      '3 done',
    ]);
    // the writes gh received: the item, then the option ids of the real field
    const vars = (c: { args: string[] }) => c.args.filter((a) => /^(project|content|item|field|v)=/.test(a));
    assert.deepEqual(gh.writes.map((w) => [w.key, ...vars(w)]), [
      ['TowerSetField', 'project=PVT_fake', 'item=PVTI_smor_a_2', 'field=F_next', 'v=O_Moi'],
      ['TowerAddItem', 'project=PVT_fake', 'content=PR_smor_a_3'],
      ['TowerSetField', 'project=PVT_fake', 'item=PVTI_new', 'field=F_next', 'v=O_Moi'],
    ]);
  });
  it('a second run on the project as the first left it changes nothing', () => {
    const gh = fakeGh({
      TowerProject: projectPages([
        { repo: 'smor/a', number: 1, values: { 'Prochain pas': 'Agent' } },
        { repo: 'smor/a', number: 2, values: { 'Prochain pas': 'Moi' } },
        { repo: 'smor/a', number: 3, kind: 'pull', values: { 'Prochain pas': 'Moi' } },
      ]),
      ...repoAnswers('smor/a', [{ number: 1, labels: ['ready-for-agent'] }, { number: 2, labels: ['needs-author'] }, { number: 3, kind: 'pull', reviewers: ['smor'] }]),
      ...repoAnswers('smor/b', []),
    });
    const out = log();
    assert.equal(tower({ tower: TOWER }, { host: githubTower(gh.run), log: out.log }), 0);
    assert.deepEqual(out.lines, ['Tour de contrôle: 3 items, 3 open in 2 repos, 0 changes']);
    assert.deepEqual(gh.writes, []);
  });
  it('--dry with the real rules: the same lines, no write', () => {
    const gh = world();
    const out = log();
    assert.equal(tower({ tower: TOWER }, { dry: true, host: githubTower(gh.run), log: out.log }), 0);
    assert.equal(out.lines[0], 'Tour de contrôle: 4 items, 3 open in 2 repos, 3 changes (dry run: nothing written)');
    assert.equal(out.lines.length, 4);
    assert.deepEqual(gh.writes, []);
  });
  it('GitHub refusing a write, in each shape gh gives: reported with its message, the others still made, exit 1', () => {
    const graphqlError = (m: string) => JSON.stringify({ data: null, errors: [{ type: 'FORBIDDEN', message: m }] });
    for (const [answer, why] of [
      [new Error('Resource not accessible by integration'), 'Resource not accessible by integration'],
      [new Raw(1, graphqlError('Could not resolve to a node')), 'Could not resolve to a node'],
      [new Raw(0, graphqlError('Field is not writable')), 'Field is not writable'],
      [new Raw(0, 'oops'), 'the answer is not JSON'],
    ] as const) {
      const gh = world({ TowerAddItem: answer });
      const out = log();
      assert.equal(tower({ tower: TOWER }, { host: githubTower(gh.run), log: out.log }), 1, why);
      assert.ok(out.lines.includes(`  FAILED smor/a#3: add to the project: adding an item: ${why}`), why);
      assert.ok(out.lines.includes('  FAILED smor/a#3 Prochain pas: — → Moi: not in the project'), why);
      assert.equal(out.lines.at(-1), '1 done, 2 failed', why);
    }
  });
  it('a field is written with its type: an option id, a number typed by -F, a date and a text as strings', () => {
    const gh = world();
    const host = githubTower(gh.run);
    const f = (type: string) => ({ id: `F_${type}`, name: type, type, options: type === 'SINGLE_SELECT' ? { Vert: 'O_Vert' } : {} });
    host.setField('P', 'I', f('SINGLE_SELECT'), 'Vert');
    host.setField('P', 'I', f('NUMBER'), 12);
    host.setField('P', 'I', f('DATE'), '2026-12-15');
    host.setField('P', 'I', f('TEXT'), 'x');
    assert.deepEqual(gh.writes.map((w) => { const i = w.args.findIndex((a) => a.startsWith('v=')); return [w.args[i - 1], w.args[i], /value: \{ (\w+): \$v \}/.exec(w.args.find((a) => a.startsWith('query='))!)?.[1]]; }), [
      ['-f', 'v=O_Vert', 'singleSelectOptionId'], ['-F', 'v=12', 'number'], ['-f', 'v=2026-12-15', 'date'], ['-f', 'v=x', 'text'],
    ]);
    assert.throws(() => host.setField('P', 'I', f('ITERATION'), 'x'), /can't set a ITERATION field/);
    assert.throws(() => host.setField('P', 'I', f('SINGLE_SELECT'), 'Bleu'), /has no option "Bleu"/);
  });
});
