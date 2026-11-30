/**
 * `wb status [--offline] [--hook] [--strict]`: every repo on this machine at a glance, from the manifest. What it
 * catches is what went wrong on 2026-11-29: a landing left unpushed on main (af99ad1), and a kernel checkout that was
 * dirty and behind while 507 read it live.
 *
 * The manifest (`~/.config/workbench/repos.json`, or WB_MANIFEST) says which repos this machine has, and where:
 *
 *   { "repos": [ { "name": "507", "path": "~/dev/507" }, { "name": "verb-nurbs-ts", "path": "~/dev/verb-nurbs-ts" } ] }
 *
 * For each repo: its branch; uncommitted changes (tracked, and untracked files); commits on main not on origin
 * (unpushed) and on origin not here (behind, after a fetch unless --offline); extra worktrees; and its pins:
 * - a dependency pinned to a commit or tag of another repo (`github:owner/repo#ref`, `git+https://…#ref`): how far that
 *   repo's main has moved past the pin, when the manifest has its clone (pin drift);
 * - a dependency linked from a folder outside the repo (`link:../x`): read live, the thing a pin replaces.
 *
 * `--hook` prints only the problems (nothing when all is well), for a session-start hook; `--strict` exits 1 on a problem.
 */
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { env } from './config.ts';
import { gitIn, lines } from './git.ts';
import { outsideLinks } from './links.ts';

export type ManifestRepo = { name: string; path: string };
export type Pin = { dep: string; repo: string; ref: string; behind?: number; known: boolean };
export type RepoStatus = {
  name: string; path: string; exists: boolean;
  branch?: string; dirty: number; untracked: number; unpushed: number; behind?: number; worktrees: number;
  pins: Pin[]; links: string[];
  problems: string[];
};

export const manifestPath = () => (env('MANIFEST') ?? join(homedir(), '.config/workbench/repos.json')).replace(/^~(?=\/)/, homedir());

export function loadManifest(file = manifestPath()): ManifestRepo[] {
  if (!existsSync(file)) return [];
  const raw = JSON.parse(readFileSync(file, 'utf8')) as { repos?: ManifestRepo[] };
  return (raw.repos ?? []).map((r) => ({ name: r.name, path: resolve(r.path.replace(/^~(?=\/)/, homedir())) }));
}

/** `owner/name` of a git remote URL (https, ssh, scp-like), lower-cased; undefined when it isn't one */
export function slugOf(url: string): string | undefined {
  const m = /(?:github\.com|[^/:@]+)[/:]([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(url.trim());
  return m ? `${m[1]}/${m[2]}`.toLowerCase() : undefined;
}

/** a dependency spec pinned to another repo: `github:o/r#ref`, `o/r#ref`, `git+https://host/o/r.git#ref`, `git+ssh://…#ref` */
export function pinOf(spec: string): { repo: string; ref: string } | undefined {
  const m = /^(?:github:)?([\w.-]+)\/([\w.-]+?)(?:\.git)?#(.+)$/.exec(spec) ?? /^git\+(?:https|ssh):\/\/(?:[^@/]+@)?[^/]+\/([\w.-]+)\/([\w.-]+?)(?:\.git)?#(.+)$/.exec(spec);
  return m ? { repo: `${m[1]}/${m[2]}`.toLowerCase(), ref: m[3]!.replace(/^semver:/, '') } : undefined;
}

/** the pinned dependencies of the repo's package.json files */
function pinsIn(root: string): { dep: string; repo: string; ref: string }[] {
  const out: { dep: string; repo: string; ref: string }[] = [];
  const files = lines(gitIn(root)('ls-files', '--', 'package.json', '*/package.json').stdout).filter((f) => !f.includes('node_modules'));
  for (const f of files) {
    let pkg: Record<string, Record<string, string> | undefined>;
    try { pkg = JSON.parse(readFileSync(join(root, f), 'utf8')); } catch { continue; }
    for (const deps of [pkg.dependencies, pkg.devDependencies, pkg.optionalDependencies]) {
      for (const [dep, spec] of Object.entries(deps ?? {})) { const p = typeof spec === 'string' ? pinOf(spec) : undefined; if (p && !out.some((x) => x.dep === dep && x.ref === p.ref)) out.push({ dep, ...p }); }
    }
  }
  return out;
}

export function repoStatus(r: ManifestRepo, all: ManifestRepo[], o: { online?: boolean } = {}): RepoStatus {
  const base: RepoStatus = { name: r.name, path: r.path, exists: existsSync(join(r.path, '.git')), dirty: 0, untracked: 0, unpushed: 0, worktrees: 0, pins: [], links: [], problems: [] };
  if (!base.exists) return { ...base, problems: [`not cloned at ${r.path}`] };
  const git = gitIn(r.path);
  if (o.online) git('fetch', '-q', 'origin');
  const main = git('symbolic-ref', '--short', 'refs/remotes/origin/HEAD').stdout.trim().replace(/^origin\//, '') || 'main';
  const branch = git('branch', '--show-current').stdout.trim() || '(detached)';
  const st = lines(git('status', '--porcelain').stdout);
  const dirty = st.filter((l) => !l.startsWith('??')).length, untracked = st.length - dirty;
  const count = (range: string) => { const c = git('rev-list', '--count', range); return c.status === 0 ? Number(c.stdout.trim()) : undefined; };
  const unpushed = count(`origin/${main}..${main}`) ?? 0;
  const behind = count(`${main}..origin/${main}`);
  const worktrees = Math.max(0, lines(git('worktree', 'list', '--porcelain').stdout).filter((l) => l.startsWith('worktree ')).length - 1);
  // pins: how far each pinned repo's main moved past the pin, from its clone in the manifest
  const bySlug = new Map(all.map((x) => [slugOf(gitIn(x.path)('remote', 'get-url', 'origin').stdout) ?? '', x] as const));
  const pins: Pin[] = pinsIn(r.path).map((p) => {
    const clone = bySlug.get(p.repo);
    if (!clone) return { ...p, known: false };
    const up = gitIn(clone.path);
    const upMain = up('symbolic-ref', '--short', 'refs/remotes/origin/HEAD').stdout.trim() || 'origin/main';
    const c = up('rev-list', '--count', `${p.ref}..${upMain}`);
    return { ...p, known: true, ...(c.status === 0 ? { behind: Number(c.stdout.trim()) } : {}) };
  });
  const links = outsideLinks(r.path).map((l) => relative(r.path, resolve(r.path, l.dir, l.spec)));
  const problems: string[] = [];
  if (dirty) problems.push(`${dirty} uncommitted change(s)`);
  if (unpushed) problems.push(`${unpushed} commit(s) on ${main} not pushed`);
  if (behind) problems.push(`${behind} commit(s) on origin/${main} not pulled`);
  for (const p of pins) {
    if (p.known && p.behind === undefined) problems.push(`pin ${p.dep}#${p.ref.slice(0, 12)}: not in the local clone of ${p.repo} (fetch it)`);
    else if (p.behind) problems.push(`pin ${p.dep}#${p.ref.slice(0, 12)} is ${p.behind} commit(s) behind ${p.repo}'s main`);
  }
  for (const l of links) problems.push(`reads ${l} live (link:), not pinned`);
  return { ...base, branch, dirty, untracked, unpushed, ...(behind !== undefined ? { behind } : {}), worktrees, pins, links, problems };
}

export function status(o: { manifest?: string; online?: boolean } = {}): RepoStatus[] {
  const all = loadManifest(o.manifest);
  return all.map((r) => repoStatus(r, all, o));
}

export function describeStatus(s: RepoStatus[], o: { hook?: boolean; manifest?: string } = {}): string {
  if (!s.length) return o.hook ? '' : `no repos in ${o.manifest ?? manifestPath()}: add { "repos": [ { "name": "…", "path": "~/dev/…" } ] }`;
  const out: string[] = [];
  for (const r of s) {
    if (o.hook && !r.problems.length) continue;
    if (o.hook) { out.push(`${r.name}: ${r.problems.join('; ')}`); continue; }
    const facts = r.exists ? [r.branch, r.dirty ? `${r.dirty} changed` : 'clean', r.untracked ? `${r.untracked} untracked` : '', r.unpushed ? `${r.unpushed} unpushed` : '', r.behind ? `${r.behind} behind` : '', r.worktrees ? `${r.worktrees} worktree(s)` : ''].filter(Boolean).join(' · ') : 'not cloned';
    out.push(`${r.problems.length ? '!' : '✓'} ${r.name.padEnd(16)} ${facts}`);
    for (const p of r.pins) out.push(`    pin ${p.dep} → ${p.repo}#${p.ref.slice(0, 12)}${p.known ? (p.behind === undefined ? ' (not in the local clone)' : p.behind ? `, ${p.behind} behind its main` : ', at its main') : ' (no clone in the manifest)'}`);
    for (const p of r.problems.filter((x) => !x.startsWith('pin ') && !/uncommitted|not pushed|not pulled/.test(x))) out.push(`    ${p}`);
  }
  if (o.hook && out.length) out.unshift('Repos needing attention (wb status): tell the owner before working on top of them.');
  return out.join('\n');
}
