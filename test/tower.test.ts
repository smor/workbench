import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { loadConfig, problems, type Tower } from '../src/config.ts';
import { BODY_END, BODY_START, follow, status, githubTower, MARK, nights, nightMarker, red, redTitle, nextStep, nightBody, readHistory, tower, type Change, type Item, type Open, type Rule, type TowerHost } from '../src/tower/index.ts';
import { fakeGh, nightAnswers, projectPages, Raw, repoAnswers } from './fake-github.ts';
import { tmp } from './helpers.ts';

const TOWER: Tower = {
  repos: ['smor/a', 'smor/b'],
  project: { owner: 'smor', number: 3 },
  owner: 'smor',
  nights: [],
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

describe('wb tower: one issue per night job', () => {
  const NOW = new Date('2026-12-15T07:00:00Z');
  const line = (at: string, green: boolean, more: Record<string, unknown> = {}) => JSON.stringify({ at, ref: 'main', tip: 'abc1234', green, minutes: 25.1, files: 3, red: green ? [] : ['t/x.test.ts'], tests: 40, failures: green ? 0 : 2, redTests: green ? [] : ['t/x.test.ts > a', 't/x.test.ts > b'], ...more });
  /** a tower with one night job in smor/a whose history holds `lines` */
  function setup(lines: string[]) {
    const dir = tmp('wb-night-');
    const history = join(dir, 'history.jsonl');
    if (lines.length) writeFileSync(history, `${lines.join('\n')}\n`);
    const t: Tower = { ...TOWER, nights: [{ repo: 'smor/a', job: 'nightly', history }] };
    return { t, history };
  }
  const writes = {
    TowerAddItem: { data: { addProjectV2ItemById: { item: { id: 'PVTI_new' } } } },
    TowerSetField: { data: {} },
    TowerPin: { data: {} },
    TowerClearField: { data: {} },
    'repos/smor/a/issues': { number: 50, node_id: 'I_new50' },
    'repos/smor/a/labels': { id: 1 },
  };
  const world = (night: Parameters<typeof nightAnswers>[1], items: Parameters<typeof projectPages>[0] = [], open: Parameters<typeof repoAnswers>[1] = []) => fakeGh({
    TowerProject: projectPages(items), ...repoAnswers('smor/a', open), ...repoAnswers('smor/b', []), ...nightAnswers('smor/a', night), ...writes,
  });
  const run = (t: Tower, gh: ReturnType<typeof fakeGh>, dry = false) => { const out = log(); const code = tower({ tower: t }, { host: githubTower(gh.run), log: out.log, now: NOW, timeZone: 'Europe/Paris', dry, rules: [follow('smor'), nights] }); return { code, lines: out.lines }; };
  const args = (w: { key: string; args: string[] }) => [w.key, ...w.args.filter((a) => /^(id|item|field|v|content|title|labels\[\]|type|state|name)=/.test(a))];

  it('reads the history: the last 14 nights, oldest first; a missing file, a torn line and a line without a date skipped', () => {
    const { history } = setup([...Array.from({ length: 16 }, (_, i) => line(`2026-11-${String(i + 10).padStart(2, '0')}T02:00:00Z`, true)), '{"at":"nope","green":true}', '{"at":"2026-12-']);
    const h = readHistory(history);
    assert.equal(h.length, 14);
    assert.equal(h[0]?.at, '2026-11-12T02:00:00Z');
    assert.equal(h.at(-1)?.at, '2026-11-25T02:00:00Z');
    assert.deepEqual(readHistory('/no/such/history.jsonl'), []);
  });

  it('no issue yet: the label, the issue (type Nightly), pinned, in the project as Nuit, its fields; --dry writes nothing', () => {
    const { t } = setup([line('2026-12-14T02:30:00Z', true), line('2026-12-15T02:30:00Z', false)]);
    const dry = world({ label: false });
    const d = run(t, dry, true);
    assert.deepEqual(d.lines.slice(1), [
      '  smor/a: create the label nightly',
      '  smor/a: open "Nuit : nightly (a)" (nightly, type Nightly)',
      '  smor/a night nightly: pin',
      '  smor/a night nightly: add to the project',
      '  smor/a night nightly Prochain pas: — → Nuit',
      '  smor/a night nightly Résultat: — → Rouge',
      '  smor/a night nightly Dernière nuit: — → 2026-12-15',
      '  smor/a night nightly Tests: — → 40',
      '  smor/a night nightly Échecs: — → 2',
    ]);
    assert.deepEqual(dry.writes, []);
    const gh = world({ label: false });
    const r = run(t, gh);
    assert.equal(r.code, 0, r.lines.join('\n'));
    assert.deepEqual(gh.writes.map(args), [
      ['repos/smor/a/labels', 'name=nightly'],
      ['repos/smor/a/issues', 'title=Nuit : nightly (a)', 'labels[]=nightly', 'type=Nightly'],
      ['TowerPin', 'id=I_new50'],
      ['TowerAddItem', 'content=I_new50'],
      ['TowerSetField', 'item=PVTI_new', 'field=F_next', 'v=O_Nuit'],
      ['TowerSetField', 'item=PVTI_new', 'field=F_result', 'v=O_Rouge'],
      ['TowerSetField', 'item=PVTI_new', 'field=F_night', 'v=2026-12-15'],
      ['TowerSetField', 'item=PVTI_new', 'field=F_tests', 'v=40'],
      ['TowerSetField', 'item=PVTI_new', 'field=F_fails', 'v=2'],
    ]);
    const body = gh.writes[1]!.args.find((a) => a.startsWith('body='))!;
    assert.ok(body.startsWith(`body=${MARK('nightly')}\n${BODY_START}`));
    assert.match(body, /\| 2026-12-15 \| \[abc1234\]\(https:\/\/github\.com\/smor\/a\/commit\/abc1234\) \| 🔴 Rouge \| 40 \| 2 \| 25\.1 min \|/);
    assert.ok(body.indexOf('2026-12-15') < body.indexOf('2026-12-14'), 'newest first');
  });

  it('the second run, on what the first made, changes nothing', () => {
    const { t, history } = setup([line('2026-12-14T02:30:00Z', true), line('2026-12-15T02:30:00Z', false)]);
    const body = `${MARK('nightly')}\n${nightBody({ repo: 'smor/a', job: 'nightly', historyPath: history, history: readHistory(history), at: { label: true, pinned: [], issues: [] } }, 'Europe/Paris')}`;
    const gh = world({ pinned: [50], issues: [{ number: 50, body }] }, [{ repo: 'smor/a', number: 50, values: { 'Prochain pas': 'Nuit', Résultat: 'Rouge', 'Dernière nuit': '2026-12-15', Tests: 40, Échecs: 2 } }], [{ number: 50, labels: ['nightly'], type: 'Nightly' }]);
    const r = run(t, gh);
    assert.deepEqual(r.lines, ['Tour de contrôle: 1 items, 1 open in 2 repos, 0 changes']);
    assert.deepEqual(gh.writes, []);
  });

  /** the issue as a previous run left it, with Résultat `before`, and the history now `lines` */
  function existing(before: string, lines: string[], o: { state?: 'OPEN' | 'CLOSED'; body?: string } = {}) {
    const { t, history } = setup(lines);
    const body = o.body ?? `${MARK('nightly')}\n${BODY_START}\nold\n${BODY_END}`;
    const gh = world({ pinned: [50], issues: [{ number: 50, body, ...(o.state ? { state: o.state } : {}) }] }, [{ repo: 'smor/a', number: 50, values: { 'Prochain pas': 'Nuit', Résultat: before } }], [{ number: 50, labels: ['nightly'] }]);
    return { r: run(t, gh), gh, history };
  }
  const comments = (gh: ReturnType<typeof fakeGh>) => gh.writes.filter((w) => w.key === 'repos/smor/a/issues/50/comments').map((w) => w.args.find((a) => a.startsWith('body='))!.slice(5));

  it('a comment only when the colour changes', () => {
    assert.deepEqual(comments(existing('Vert', [line('2026-12-15T02:30:00Z', false)]).gh), ['🔴 Rouge la nuit du 2026-12-15 (abc1234) : 2 échecs.']);
    assert.deepEqual(comments(existing('Rouge', [line('2026-12-15T02:30:00Z', false)]).gh), []);
    assert.deepEqual(comments(existing('Rouge', [line('2026-12-15T02:30:00Z', true)]).gh), ['🟢 Vert la nuit du 2026-12-15 (abc1234).']);
    assert.deepEqual(comments(existing('Vert', [line('2026-12-13T18:59:00Z', true)]).gh), ['⚪ Pas tourné : la dernière nuit date du 2026-12-13, il y a plus de 36 h.']);
  });

  it('Pas tourné past 36 h, not before', () => {
    const at = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
    const res = (lines: string[]) => existing('Vert', lines).gh.writes.filter((w) => w.args.includes('field=F_result')).map((w) => w.args.find((a) => a.startsWith('v='))!);
    assert.deepEqual(res([line(at(36 * 3600_000 + 60_000), true)]), ['v=O_Pas tourné']);
    assert.deepEqual(res([line(at(36 * 3600_000 - 60_000), true)]), []); // still Vert, as the project says
    assert.deepEqual(res([]), ['v=O_Pas tourné']);
  });

  it('a closed night issue is reopened; the owner\'s text outside the markers is kept', () => {
    const { gh } = existing('Vert', [line('2026-12-15T02:30:00Z', true)], { state: 'CLOSED', body: `Notes du propriétaire.\n\n${MARK('nightly')}\n${BODY_START}\nold\n${BODY_END}\n\nFin.` });
    const edit = gh.writes.find((w) => w.key === 'repos/smor/a/issues/50')!;
    assert.ok(edit.args.includes('state=open'));
    const body = edit.args.find((a) => a.startsWith('body='))!.slice(5);
    assert.ok(body.startsWith(`Notes du propriétaire.\n\n${MARK('nightly')}\n${BODY_START}\nLe job de nuit`));
    assert.ok(body.endsWith(`${BODY_END}\n\nFin.`));
    assert.ok(!body.includes('\nold\n'));
  });

  it('a line without counts (an older nightly) leaves Tests and Échecs alone', () => {
    const { gh } = existing('Vert', [JSON.stringify({ at: '2026-12-15T02:30:00Z', ref: 'main', tip: 'abc1234', green: true, minutes: 20, files: 3, red: [] })]);
    assert.deepEqual(gh.writes.filter((w) => w.key === 'TowerSetField').map((w) => w.args.find((a) => a.startsWith('field='))), ['field=F_night']);
  });

  it('a night whose run failed before its suite empties Tests and Échecs (no stale count under a red)', () => {
    const { t } = setup([line('2026-12-15T02:30:00Z', false, { tip: null, tests: null, failures: null, redTests: null, error: 'setup failed' })]);
    const gh = world({ pinned: [50], issues: [{ number: 50, body: `${MARK('nightly')}\n${BODY_START}\n${BODY_END}` }] }, [{ repo: 'smor/a', number: 50, values: { 'Prochain pas': 'Nuit', Résultat: 'Vert', 'Dernière nuit': '2026-12-14', Tests: 40, Échecs: 0 } }], [{ number: 50, labels: ['nightly'] }]);
    const r = run(t, gh);
    assert.ok(r.lines.includes('  smor/a#50 Tests: 40 → —'));
    assert.ok(r.lines.includes('  smor/a#50 Échecs: 0 → —'));
    assert.deepEqual(gh.writes.filter((w) => w.key === 'TowerClearField').map((w) => w.args.find((a) => a.startsWith('field='))), ['field=F_tests', 'field=F_fails']);
    assert.deepEqual(comments(gh), ['🔴 Rouge la nuit du 2026-12-15 : setup failed.']);
  });

  it('an open night issue missing from the project is added once (by the follow rule), as Nuit', () => {
    const { t } = setup([line('2026-12-15T02:30:00Z', true)]);
    const gh = world({ pinned: [50], issues: [{ number: 50, body: `${MARK('nightly')}` }] }, [], [{ number: 50, labels: ['nightly'], type: 'Nightly' }]);
    const r = run(t, gh, true);
    assert.equal(r.lines.filter((l) => l === '  smor/a#50: add to the project').length, 1);
    assert.equal(r.lines.filter((l) => l.startsWith('  smor/a#50 Prochain pas')).length, 1);
  });

  it('an issue GitHub refuses to open: what follows on it says so', () => {
    const { t } = setup([line('2026-12-15T02:30:00Z', true)]);
    const gh = fakeGh({ TowerProject: projectPages([]), ...repoAnswers('smor/a', []), ...repoAnswers('smor/b', []), ...nightAnswers('smor/a', {}), 'repos/smor/a/issues': new Error('Issues are disabled') });
    const r = run(t, gh);
    assert.equal(r.code, 1);
    assert.ok(r.lines.includes('  FAILED smor/a: open "Nuit : nightly (a)" (nightly, type Nightly): opening an issue: Issues are disabled'));
    assert.deepEqual(r.lines.filter((l) => l.includes('FAILED smor/a night nightly')).map((l) => l.split(': ').at(-1)), Array(7).fill('the issue was not opened'));
  });

  it('two jobs in a repo without the label: the label created once', () => {
    const { t } = setup([]);
    const t2: Tower = { ...t, nights: [...t.nights, { repo: 'smor/a', job: 'shadow', history: '/no/such/history.jsonl' }] };
    const r = run(t2, world({ label: false }), true);
    assert.equal(r.lines.filter((l) => l.includes('create the label')).length, 1);
    assert.ok(r.lines.includes('  smor/a night shadow Résultat: — → Pas tourné'));
  });
});

describe('wb tower: a Nuit rouge issue per red test', () => {
  const NOW = new Date('2026-12-15T07:00:00Z');
  const PRIORITY = { options: { P0: 'IFSSO_p0', P1: 'IFSSO_p1' } };
  const night = (at: string, redTests: string[] | null, more: Record<string, unknown> = {}) => JSON.stringify({ at, ref: 'main', tip: 'abc1234', green: false, minutes: 20, tests: 40, failures: redTests?.length ?? null, redTests, red: ['t/x.test.ts'], ...more });
  function world(lines: string[], issues: { number: number; title: string; state?: 'OPEN' | 'CLOSED'; body?: string; comments?: string[]; priority?: string }[] = [], o: { priority?: boolean; jobs?: string[] } = {}) {
    const dir = tmp('wb-red-');
    const t: Tower = { ...TOWER, nights: (o.jobs ?? ['nightly']).map((job) => { const history = join(dir, `${job}.jsonl`); writeFileSync(history, `${lines.join('\n')}\n`); return { repo: 'smor/a', job, history }; }) };
    const nightIssues = (o.jobs ?? ['nightly']).map((job, i) => ({ number: 9 - i, body: MARK(job) }));
    let n = 70;
    const gh = fakeGh({
      TowerProject: projectPages(nightIssues.map((i) => ({ repo: 'smor/a', number: i.number, values: { 'Prochain pas': 'Nuit', Résultat: 'Rouge', 'Dernière nuit': '2026-12-15', Tests: 40 } }))),
      ...repoAnswers('smor/a', nightIssues.map((i) => ({ number: i.number, labels: ['nightly'], type: 'Nightly' }))), ...repoAnswers('smor/b', []),
      ...nightAnswers('smor/a', { pinned: nightIssues.map((i) => i.number), issues: [...nightIssues, ...issues.map((i) => ({ ...i, body: i.body ?? '' }))], ...(o.priority !== false ? { priority: PRIORITY.options } : {}) }),
      TowerAddItem: { data: { addProjectV2ItemById: { item: { id: 'PVTI_new' } } } }, TowerSetField: { data: {} }, TowerSetIssueField: { data: {} }, TowerClearField: { data: {} }, TowerStatusUpdate: { data: {} },
      'repos/smor/a/issues/9': {}, 'repos/smor/a/issues/31/comments': {}, 'repos/smor/a/issues/32/comments': {},
      'repos/smor/a/issues': () => { n += 1; return { number: n, node_id: `I_new${n}` }; },
    });
    return { t, gh };
  }
  const go = (w: ReturnType<typeof world>, dry = false) => { const out = log(); const code = tower({ tower: w.t }, { host: githubTower(w.gh.run), log: out.log, now: NOW, timeZone: 'Europe/Paris', dry, rules: [red] }); return { code, lines: out.lines }; };
  const created = (w: ReturnType<typeof world>) => w.gh.writes.filter((x) => x.key === 'repos/smor/a/issues').map((x) => x.args.find((a) => a.startsWith('title='))!.slice(6));

  it('night 1, red A and B: two issues, P0, label nightly, type Bug, in the project as Nuit', () => {
    const w = world([night('2026-12-15T02:30:00Z', ['t/x.test.ts > A', 't/x.test.ts > B'])]);
    const r = go(w);
    assert.equal(r.code, 0, r.lines.join('\n'));
    assert.deepEqual(created(w), ['Nuit rouge : t/x.test.ts > A', 'Nuit rouge : t/x.test.ts > B']);
    const first = w.gh.writes.find((x) => x.key === 'repos/smor/a/issues')!.args;
    assert.ok(first.includes('labels[]=nightly') && first.includes('type=Bug'));
    const body = first.find((a) => a.startsWith('body='))!;
    assert.match(body, /Rouge la nuit du 2026-12-15, sur \[abc1234\]\(https:\/\/github\.com\/smor\/a\/commit\/abc1234\), dans le job de nuit `nightly` de smor\/a \(#9\)\./);
    assert.ok(body.endsWith(nightMarker('nightly', '2026-12-15T02:30:00Z')));
    assert.deepEqual(w.gh.writes.filter((x) => x.key === 'TowerSetIssueField').map((x) => x.args.filter((a) => /^(issue|field|option)=/.test(a))), [['issue=I_new71', 'field=IFSS_p', 'option=IFSSO_p0'], ['issue=I_new72', 'field=IFSS_p', 'option=IFSSO_p0']]);
    assert.equal(w.gh.writes.filter((x) => x.key === 'TowerSetField' && x.args.includes('v=O_Nuit')).length, 2);
  });

  it('night 2, red A and C: a comment on A, an issue for C, nothing on B; the same night again: nothing', () => {
    const at = '2026-12-15T02:30:00Z';
    const w = world([night(at, ['t/x.test.ts > A', 't/x.test.ts > C'])], [
      { number: 31, title: redTitle('t/x.test.ts > A'), body: `…\n${nightMarker('nightly', '2026-12-14T02:30:00Z')}`, priority: 'P0' },
      { number: 32, title: redTitle('t/x.test.ts > B'), body: '…', priority: 'P0' },
    ]);
    const r = go(w);
    assert.deepEqual(r.lines.slice(1, 3), ['  smor/a#31: comment "Encore rouge la nuit du 2026-12-15, sur [abc1234](https://github.com/smor/a/c…"', '  smor/a: open "Nuit rouge : t/x.test.ts > C" (nightly, type Bug)']);
    assert.deepEqual(created(w), ['Nuit rouge : t/x.test.ts > C']);
    assert.ok(!r.lines.some((l) => l.includes('#32')));
    const again = world([night(at, ['t/x.test.ts > A', 't/x.test.ts > C'])], [
      { number: 31, title: redTitle('t/x.test.ts > A'), body: '…', comments: [`Encore rouge…\n\n${nightMarker('nightly', at)}`], priority: 'P0' },
      { number: 33, title: redTitle('t/x.test.ts > C'), body: `…\n${nightMarker('nightly', at)}`, priority: 'P0' },
    ]);
    assert.deepEqual(go(again).lines, ['Tour de contrôle: 1 items, 1 open in 2 repos, 0 changes']);
  });

  it('a closed "Nuit rouge" for the same test: a new issue', () => {
    const w = world([night('2026-12-15T02:30:00Z', ['t/x.test.ts > A'])], [{ number: 31, title: redTitle('t/x.test.ts > A'), state: 'CLOSED' }]);
    go(w);
    assert.deepEqual(created(w), ['Nuit rouge : t/x.test.ts > A']);
  });

  it('more than 20 red tests: one issue for the job, with the list; the next flooded night comments it', () => {
    const names = Array.from({ length: 21 }, (_, i) => `t/x.test.ts > T${i}`);
    const w = world([night('2026-12-15T02:30:00Z', names)]);
    go(w);
    assert.deepEqual(created(w), ['Nuit rouge : 21 tests (nightly)']);
    const next = world([night('2026-12-15T02:30:00Z', [...names, 'x > T21'])], [{ number: 31, title: 'Nuit rouge : 21 tests (nightly)', body: nightMarker('nightly', '2026-12-14T02:30:00Z'), priority: 'P0' }]);
    assert.deepEqual(go(next).lines.slice(1), ['  smor/a#31: comment "Encore rouge la nuit du 2026-12-15, sur [abc1234](https://github.com/smor/a/c…"', '1 done']);
    assert.match(next.gh.writes[0]!.args.find((x) => x.startsWith('body='))!, /: 22 tests\./);
    assert.match(w.gh.writes.find((x) => x.key === 'repos/smor/a/issues')!.args.find((a) => a.startsWith('body='))!, /- `t\/x\.test\.ts > T20`/);
  });

  it('red files only (an older line): the files are named; a green, an old or a missing night: nothing', () => {
    const w = world([night('2026-12-15T02:30:00Z', null)]);
    go(w);
    assert.deepEqual(created(w), ['Nuit rouge : t/x.test.ts (fichier rouge)']);
    for (const lines of [[night('2026-12-15T02:30:00Z', [], { green: true })], [night('2026-12-13T18:59:00Z', ['t/x.test.ts > A'])]]) {
      const q = world(lines);
      assert.deepEqual(go(q).lines.slice(0, 1), ['Tour de contrôle: 1 items, 1 open in 2 repos, 0 changes']);
    }
  });

  it('a long name is cut (by code point, trimmed); no Priority field: the issue opens without it; --dry writes nothing', () => {
    assert.equal([...redTitle('😀'.repeat(300))].length, 240);
    assert.equal(redTitle('t > A  '), 'Nuit rouge : t > A');
    const d = world([night('2026-12-15T02:30:00Z', ['t/x.test.ts > A'])], [], { priority: false });
    assert.ok(!go(d, true).lines.some((l) => l.includes('Priority')));
    assert.deepEqual(d.gh.writes, []);
    const w = world([night('2026-12-15T02:30:00Z', ['t/x.test.ts > A'])], [], { priority: false });
    assert.equal(go(w).code, 0);
    assert.deepEqual(created(w), ['Nuit rouge : t/x.test.ts > A']);
    assert.deepEqual(w.gh.writes.filter((x) => x.key === 'TowerSetIssueField'), []);
  });

  it('an open one whose P0 write failed gets P0 again; a Priority the owner set is kept', () => {
    const at = '2026-12-15T02:30:00Z';
    const w = world([night(at, ['t/x.test.ts > A', 't/x.test.ts > B'])], [
      { number: 31, title: redTitle('t/x.test.ts > A'), body: nightMarker('nightly', at) },
      { number: 32, title: redTitle('t/x.test.ts > B'), body: nightMarker('nightly', at), priority: 'P1' },
    ]);
    assert.deepEqual(go(w).lines.slice(1), ['  smor/a#31 Priority: P0', '1 done']);
  });

  it('two jobs of one repo red on the same test: one issue', () => {
    const w = world([night('2026-12-15T02:30:00Z', ['t/x.test.ts > A'])], [], { jobs: ['nightly', 'shadow'] });
    go(w);
    assert.deepEqual(created(w), ['Nuit rouge : t/x.test.ts > A']);
  });

  it('the default rules on a red night: the night issue and the red issue, once each, then a quiet run', () => {
    const w = world([night('2026-12-15T02:30:00Z', ['t/x.test.ts > A'])]);
    const out = log();
    const code = tower({ tower: w.t }, { host: githubTower(w.gh.run), log: out.log, now: NOW, timeZone: 'Europe/Paris' });
    assert.equal(code, 0, out.lines.join('\n'));
    assert.deepEqual(created(w), ['Nuit rouge : t/x.test.ts > A']);
    assert.equal(out.lines.filter((l) => l.includes('add to the project')).length, 1);
  });
});

describe('wb tower: the project status update', () => {
  const NOW = new Date('2026-12-15T07:00:00Z');
  const ln = (at: string, green: boolean, failures: number | null = green ? 0 : 2) => JSON.stringify({ at, ref: 'main', tip: 'abc1234', green, minutes: 20, tests: 40, failures, redTests: [], red: [] });
  function world(jobs: Record<string, string[]>, last?: { status: string; body: string }) {
    const dir = tmp('wb-status-');
    const t: Tower = { ...TOWER, nights: Object.entries(jobs).map(([job, lines]) => {
      const history = join(dir, `${job}.jsonl`);
      writeFileSync(history, lines.length ? `${lines.join('\n')}\n` : '');
      return { repo: 'smor/a', job, history };
    }) };
    const gh = fakeGh({
      TowerProject: projectPages([], last ? { status: last } : {}), ...repoAnswers('smor/a', []), ...repoAnswers('smor/b', []),
      ...nightAnswers('smor/a', {}), TowerStatusUpdate: { data: { createProjectV2StatusUpdate: { statusUpdate: { id: 'S1' } } } },
    });
    const out = log();
    const code = tower({ tower: t }, { host: githubTower(gh.run), log: out.log, now: NOW, timeZone: 'Europe/Paris', rules: [status] });
    const posted = gh.writes.filter((w) => w.key === 'TowerStatusUpdate').map((w) => [w.args.find((a) => a.startsWith('status='))!.slice(7), w.args.find((a) => a.startsWith('body='))!.slice(5)]);
    return { code, lines: out.lines, posted };
  }
  const n1 = '2026-12-14T02:30:00Z', n2 = '2026-12-15T02:30:00Z';

  it('every job green: On track, the line names each job', () => {
    assert.deepEqual(world({ nightly: [ln(n2, true)], shadow: [ln(n1, false), ln(n2, true)] }).posted, [['ON_TRACK', 'a nightly : vert · a shadow : vert']]);
  });
  it('one red last night: At risk, the red job first, with its failures', () => {
    assert.deepEqual(world({ nightly: [ln(n2, true)], shadow: [ln(n1, true), ln(n2, false, 1)] }).posted, [['AT_RISK', 'a shadow : rouge (1 échec) · a nightly : vert']]);
  });
  it('red two nights running: Off track; a gap or a rerun the same night is not two nights', () => {
    assert.deepEqual(world({ nightly: [ln(n1, false), ln(n2, false)] }).posted, [['OFF_TRACK', 'a nightly : rouge 2 nuits de suite (2 échecs)']]);
    assert.deepEqual(world({ nightly: [ln('2026-11-29T02:30:00Z', false), ln(n2, false)] }).posted, [['AT_RISK', 'a nightly : rouge (2 échecs)']]);
    assert.deepEqual(world({ nightly: [ln('2026-12-15T01:00:00Z', false), ln(n2, false)] }).posted, [['AT_RISK', 'a nightly : rouge (2 échecs)']]);
  });
  it('a line without failures (older wb nightly): its red files are counted', () => {
    const line = JSON.stringify({ at: n2, ref: 'main', tip: 'abc1234', green: false, minutes: 20, files: 9, red: ['t/x.test.ts', 't/y.test.ts'] });
    assert.deepEqual(world({ nightly: [line] }).posted, [['AT_RISK', 'a nightly : rouge (2 échecs)']]);
  });
  it('a job that did not run (no line, or one older than 36 h): Off track', () => {
    assert.deepEqual(world({ nightly: [ln(n2, true)], shadow: [] }).posted, [['OFF_TRACK', 'a shadow : pas tourné · a nightly : vert']]);
    assert.deepEqual(world({ nightly: [ln('2026-12-13T18:59:00Z', true)] }).posted, [['OFF_TRACK', 'a nightly : pas tourné']]);
  });
  it('the same status and line as the last update: nothing; a new line: posted', () => {
    const same = world({ nightly: [ln(n2, true)] }, { status: 'ON_TRACK', body: 'a nightly : vert\n' });
    assert.deepEqual([same.posted, same.lines], [[], ['Tour de contrôle: 0 items, 0 open in 2 repos, 0 changes']]);
    const changed = world({ nightly: [ln(n2, false)] }, { status: 'ON_TRACK', body: 'a nightly : vert' });
    assert.deepEqual(changed.lines.slice(1), ['  project status: AT_RISK "a nightly : rouge (2 échecs)"', '1 done']);
  });
  it('no night job: no status update', () => {
    assert.deepEqual(world({}).posted, []);
  });
});
