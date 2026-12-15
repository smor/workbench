import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { loadConfig, problems, type Tower } from '../src/config.ts';
import { githubTower, tower, type Change, type Rule, type TowerHost } from '../src/tower/index.ts';
import { fakeGh, projectPages, repoAnswers } from './fake-github.ts';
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
  it('no rule yet (phase 1): 0 changes; no tower section: exit 2', () => {
    const { host } = recording();
    const out = log();
    assert.equal(tower({ tower: TOWER }, { host, log: out.log }), 0);
    assert.deepEqual(out.lines, ['Tour de contrôle: 122 items, 3 open in 2 repos, 0 changes']);
    const o2 = log();
    assert.equal(tower({}, { log: o2.log }), 2);
    assert.deepEqual(o2.lines, ['wb tower: workbench.json has no tower section']);
  });
});
