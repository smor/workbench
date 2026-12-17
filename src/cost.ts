/**
 * What agent jobs cost (smor/workbench#41): measure before cutting.
 *
 * - Each headless agent `wb dispatch` runs (`claude -p --output-format json`) reports its tokens, the cost the CLI
 *   computes and its time; `usageOf` reads them, per model.
 * - The job keeps them in `.cache/workbench/jobs/<key>/cost.jsonl` of the main checkout, one line per agent run, so a
 *   job that spans several dispatch runs keeps every agent's use.
 * - Its commit carries them as trailers, one per role and model, with the job's kind of work (from the files it
 *   changes, `cost.kinds` in workbench.json):
 *   `Agent-Cost: builder opus in=1200 out=3400 cache-read=50000 cache-write=8000 usd=1.234 min=12.5 kind=docs`.
 * - `wb cost [--month YYYY-MM] [--ref main]` sums the trailers on main's history for one month: per issue (`Task:`),
 *   per kind, per model and per merged PR.
 *
 * Limits, said in the report too: it is a floor of the bill.
 * - Only jobs workbench runs are measured: work done in an interactive or a cloud session leaves no trailer.
 * - Only jobs that reach a commit on main are summed. A research job, a failed job and a job whose PR is closed unmerged
 *   end without one: their use is written in their issue comment (`costNote`), which the report does not read.
 * - A session killed at its time limit returns no answer, so its use is unknown.
 * - "Per merged PR" knows a PR from its merge commit (`Merge pull request #n`) or a squash's `(#n)`; a commit merged by
 *   rebase shows as "(not merged by a PR)".
 */
import { appendFileSync, mkdirSync, readFileSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gitIn } from './git.ts';

export type Usage = { model: string; in: number; out: number; cacheRead: number; cacheWrite: number; usd: number; ms: number };
export type CostLine = Usage & { role: string };

const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : 0);

/**
 * The use one `claude -p --output-format json` answer reports: one entry per model in `modelUsage` (its tokens and
 * `costUSD`), the run's wall time (`duration_ms`) given to the first; with no `modelUsage`, the totals of `usage` and
 * `total_cost_usd` under the model asked for. Nothing used (no tokens, no cost): no entry.
 */
export function usageOf(out: unknown, asked: string): Usage[] {
  const o = (out ?? {}) as { usage?: Record<string, unknown>; modelUsage?: Record<string, Record<string, unknown>>; total_cost_usd?: unknown; duration_ms?: unknown };
  const ms = num(o.duration_ms);
  const per = Object.entries(o.modelUsage ?? {}).map(([model, u]) => ({
    model, in: num(u.inputTokens), out: num(u.outputTokens), cacheRead: num(u.cacheReadInputTokens), cacheWrite: num(u.cacheCreationInputTokens), usd: num(u.costUSD), ms: 0,
  }));
  const all = per.length ? per : [{
    model: asked, in: num(o.usage?.input_tokens), out: num(o.usage?.output_tokens), cacheRead: num(o.usage?.cache_read_input_tokens),
    cacheWrite: num(o.usage?.cache_creation_input_tokens), usd: num(o.total_cost_usd), ms: 0,
  }];
  const used = all.filter((u) => u.in + u.out + u.cacheRead + u.cacheWrite > 0 || u.usd > 0);
  if (used[0]) used[0].ms = ms;
  return used;
}

export const costFile = (root: string, key: string) => join(root, '.cache/workbench/jobs', key, 'cost.jsonl');

/** one agent run's use, appended to its job's file */
export function recordCost(root: string, key: string, role: string, use: Usage[]): void {
  if (!use.length) return;
  const f = costFile(root, key);
  mkdirSync(dirname(f), { recursive: true });
  appendFileSync(f, use.map((u) => JSON.stringify({ role, ...u })).join('\n') + '\n');
}

export function readCost(root: string, key: string): CostLine[] {
  let text = '';
  try { text = readFileSync(costFile(root, key), 'utf8'); } catch { return []; }
  return text.split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l) as CostLine]; } catch { return []; } });
}

const add = (a: Usage, b: Usage): Usage => ({ model: a.model, in: a.in + b.in, out: a.out + b.out, cacheRead: a.cacheRead + b.cacheRead, cacheWrite: a.cacheWrite + b.cacheWrite, usd: a.usd + b.usd, ms: a.ms + b.ms });
const zero = (model: string): Usage => ({ model, in: 0, out: 0, cacheRead: 0, cacheWrite: 0, usd: 0, ms: 0 });

/** a word in a trailer: no space, no `=` */
const word = (s: string) => s.replace(/[\s=]+/g, '-') || '-';

/** the job's `Agent-Cost:` trailers: one per role and model, in the order first used */
export function costTrailers(lines: CostLine[], kind: string): string[] {
  const by = new Map<string, { role: string; u: Usage }>();
  for (const l of lines) {
    const k = `${l.role}\0${l.model}`;
    const cur = by.get(k) ?? { role: l.role, u: zero(l.model) };
    by.set(k, { role: cur.role, u: add(cur.u, l) });
  }
  return [...by.values()].map(({ role, u }) => `Agent-Cost: ${word(role)} ${word(u.model)} in=${u.in} out=${u.out} cache-read=${u.cacheRead} cache-write=${u.cacheWrite} usd=${u.usd.toFixed(3)} min=${(u.ms / 60000).toFixed(1)} kind=${word(kind)}`);
}

/** a job's cost so far, for an issue comment: the same lines as its trailers, for the jobs that end without a commit */
export function costNote(lines: CostLine[], kind: string): string {
  const t = costTrailers(lines, kind);
  return t.length ? `\n\nCe que ses agents ont utilisé jusqu'ici :\n\n\`\`\`\n${t.join('\n')}\n\`\`\`` : '';
}

/** the job's use is carried (by its commit or its comment): set aside, so a later job of the same issue starts at 0 */
export function closeCost(root: string, key: string, at = new Date()): void {
  const f = costFile(root, key);
  try { renameSync(f, f.replace(/\.jsonl$/, `.${at.toISOString().replace(/[:.]/g, '-')}.jsonl`)); } catch { /* none */ }
}

export type Cost = { role: string; model: string; kind: string; in: number; out: number; cacheRead: number; cacheWrite: number; usd: number; min: number };

/** one `Agent-Cost:` value read back, or undefined when it is not one */
export function parseCost(value: string): Cost | undefined {
  const m = value.trim().match(/^(\S+) (\S+) (.*)$/);
  if (!m) return undefined;
  const kv = Object.fromEntries(m[3]!.split(/\s+/).map((p) => p.split('=', 2) as [string, string]));
  const n = (k: string) => Number(kv[k]);
  if (!['in', 'out', 'cache-read', 'cache-write', 'usd', 'min'].every((k) => Number.isFinite(n(k)))) return undefined;
  return { role: m[1]!, model: m[2]!, kind: kv.kind ?? 'other', in: n('in'), out: n('out'), cacheRead: n('cache-read'), cacheWrite: n('cache-write'), usd: n('usd'), min: n('min') };
}

/** the default kinds of work, by the paths a job changes; a repo sets its own in `cost.kinds` (its order breaks ties) */
export const KINDS: Record<string, string[]> = {
  docs: ['^docs/', '\\.md$'],
  line: ['^workbench\\.json$', '^\\.githooks/', '^\\.claude/', '^\\.github/'],
  tooling: ['^scripts/', '^tools/', '^bin/'],
};

/** the job's kind: the kind most of its changed files belong to; none: `code` */
export function kindOf(files: string[], kinds: Record<string, string[]> = KINDS): string {
  const res = Object.entries(kinds).map(([k, ps]) => [k, ps.map((p) => new RegExp(p))] as const);
  const count = new Map<string, number>();
  for (const f of files) {
    const k = res.find(([, rs]) => rs.some((r) => r.test(f)))?.[0] ?? 'code';
    count.set(k, (count.get(k) ?? 0) + 1);
  }
  const order = [...res.map(([k]) => k), 'code'];
  return [...count.entries()].sort((a, b) => b[1] - a[1] || order.indexOf(a[0]) - order.indexOf(b[0]))[0]?.[0] ?? 'code';
}

export type Commit = { sha: string; date: string; task?: string; pr?: number; costs: Cost[] };

const SEP = '\u001e';

/**
 * The commits of `ref` in one month (`YYYY-MM`, by committer date, UTC) that carry `Agent-Cost:` trailers, each with its
 * task (`Task:`, else the issue its subject names) and the PR that merged it (the merge commit's `Merge pull request #n`,
 * else a squash's `(#n)` at the end of the subject).
 */
export function costCommits(root: string, month: string, ref = 'main'): Commit[] {
  const [y, mo] = month.split('-').map(Number) as [number, number];
  const since = new Date(Date.UTC(y, mo - 1, 1)).toISOString(), until = new Date(Date.UTC(y, mo, 1)).toISOString();
  const git = gitIn(root);
  const log = git('log', ref, `--since=${since}`, `--until=${until}`, '--grep=^Agent-Cost:', `--format=%H${SEP}%cI${SEP}%s${SEP}%(trailers:key=Agent-Cost,valueonly,separator=%x1f)${SEP}%(trailers:key=Task,valueonly)${SEP}`).stdout;
  const prs = new Map<string, number>();
  for (const line of git('log', ref, '--merges', `--since=${since}`, '--format=%H %P%x1e%s').stdout.split('\n').filter(Boolean)) {
    const [heads, subject] = line.split(SEP) as [string, string];
    const n = subject.match(/^Merge pull request #(\d+)/)?.[1];
    const [, , second] = heads.split(' ');
    if (n && second) for (const sha of git('rev-list', second, `^${heads.split(' ')[1]}`).stdout.split('\n').filter(Boolean)) prs.set(sha, Number(n));
  }
  return `${log}\n`.split(`${SEP}\n`).filter((r) => r.trim()).map((r) => {
    const [sha, date, subject, costs, task] = r.split(SEP) as [string, string, string, string, string];
    const pr = prs.get(sha) ?? (Number(subject.match(/\(#(\d+)\)$/)?.[1]) || undefined);
    const fixes = subject.match(/\bFixes #(\d+)/)?.[1];
    const issue = task.trim().split('\n')[0] || (fixes ? `#${fixes}` : undefined);
    return { sha, date, ...(issue ? { task: issue } : {}), ...(pr ? { pr } : {}), costs: costs.split('\u001f').map(parseCost).filter((c): c is Cost => !!c) };
  });
}

type Sum = { usd: number; tokens: number; min: number; jobs: number };

/** the month's report, in Markdown: the totals, then per issue, kind, model and merged PR, most expensive first */
export function costReport(commits: Commit[], month: string): string {
  const groups: Record<string, Map<string, Sum>> = { issue: new Map(), kind: new Map(), model: new Map(), 'merged PR': new Map() };
  const counted = commits.filter((m) => m.costs.length);
  const total: Sum = { usd: 0, tokens: 0, min: 0, jobs: counted.length };
  const put = (g: Map<string, Sum>, k: string, c: Cost, job: boolean) => {
    const s = g.get(k) ?? { usd: 0, tokens: 0, min: 0, jobs: 0 };
    g.set(k, { usd: s.usd + c.usd, tokens: s.tokens + c.in + c.out + c.cacheRead + c.cacheWrite, min: s.min + c.min, jobs: s.jobs + (job ? 1 : 0) });
  };
  for (const m of counted) {
    const seen = { issue: false, kind: new Set<string>(), model: new Set<string>(), pr: false };
    for (const c of m.costs) {
      total.usd += c.usd; total.tokens += c.in + c.out + c.cacheRead + c.cacheWrite; total.min += c.min;
      put(groups.issue!, m.task ?? '(no issue)', c, !seen.issue); seen.issue = true;
      put(groups.kind!, c.kind, c, !seen.kind.has(c.kind)); seen.kind.add(c.kind);
      put(groups.model!, c.model, c, !seen.model.has(c.model)); seen.model.add(c.model);
      put(groups['merged PR']!, m.pr ? `#${m.pr}` : '(not merged by a PR)', c, !seen.pr); seen.pr = true;
    }
  }
  const usd = (x: number) => `$${x.toFixed(2)}`;
  const out = [`# Agent cost, ${month}`, '', `${total.jobs} job commit${total.jobs === 1 ? '' : 's'} · ${usd(total.usd)} · ${(total.tokens / 1e6).toFixed(2)} M tokens · ${(total.min / 60).toFixed(1)} h of agent time`, '',
    'This is a floor of the bill. Only jobs workbench ran and that reached main carry `Agent-Cost:` trailers: work done in other sessions, research jobs, failed jobs, unmerged PRs and sessions killed at their time limit are not counted. A commit merged by rebase shows as "(not merged by a PR)".', ''];
  for (const [name, g] of Object.entries(groups)) {
    out.push(`## Per ${name}`, '', `| ${name} | cost | tokens | agent time | jobs |`, '|---|---:|---:|---:|---:|');
    for (const [k, s] of [...g.entries()].sort((a, b) => b[1].usd - a[1].usd || a[0].localeCompare(b[0]))) out.push(`| ${k} | ${usd(s.usd)} | ${(s.tokens / 1e6).toFixed(2)} M | ${s.min.toFixed(0)} min | ${s.jobs} |`);
    out.push('');
  }
  return out.join('\n');
}
