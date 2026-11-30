import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const tmp = (p = 'wb-') => mkdtempSync(join(tmpdir(), p));
export const BIN = join(import.meta.dirname, '../bin/wb.ts');

import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { loadConfig, type Config } from '../src/config.ts';

/** a throwaway repo on main with one commit; its config as workbench.json `raw` makes it */
export function repo(raw: object = {}) {
  const root = tmp('wb-repo-');
  const git = (...a: string[]) => {
    const r = spawnSync('git', a, { cwd: root, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const put = (f: string, s: string) => { mkdirSync(dirname(join(root, f)), { recursive: true }); writeFileSync(join(root, f), s); };
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  put('workbench.json', JSON.stringify({ name: 't', ...raw }));
  put('docs/a.md', 'one\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  const cfg = (): Config => loadConfig(root);
  return { root, git, put, cfg };
}
