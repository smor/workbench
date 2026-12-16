/**
 * `wb schedule [--print|--install|--remove] [<job>] [--at HH:MM|*:MM|*\/N]`: the repo's night jobs (workbench.json
 * `night`; `at` HH:MM every day, *:MM every hour, or *\/N every N minutes) as
 * the machine's own scheduler runs them: a launchd agent on macOS, a systemd user timer on Linux.
 *
 * - launchd: `~/Library/LaunchAgents/local.<name>.<job>.plist`, linted with `plutil` before it replaces the old file;
 *   the agent loaded under that label is booted out first (an older or hand-written one: same label, so replaced,
 *   never doubled). Byte for byte the agents 507's launchd.ts wrote, so installing over them changes nothing.
 * - systemd: `~/.config/systemd/user/wb-<name>-<job>.{service,timer}`, `Persistent=true` (a night missed while the
 *   box was off runs at boot), then `daemon-reload` and `enable --now` the timer. On a headless box the user's
 *   timers run without a login only with `loginctl enable-linger <user>` (said once, at install).
 *
 * Every job runs in a login shell in the repo root, at low CPU and IO priority, its output appended to its log.
 *
 * Ported from 507's launchd.ts; systemd is new (the home Linux box).
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { Config, NightJob } from './config.ts';

export type Platform = 'launchd' | 'systemd';
export const platformOf = (p = process.platform): Platform | undefined => (p === 'darwin' ? 'launchd' : p === 'linux' ? 'systemd' : undefined);

export const command = (j: NightJob) => j.run ?? `wb ${j.job}`;
export const logOf = (root: string, j: NightJob) => resolve(root, j.log ?? `.cache/workbench/night/${j.job}.log`);
export const launchdLabel = (name: string, j: NightJob) => `local.${name}.${j.job}`;
export const systemdUnit = (name: string, j: NightJob) => `wb-${name.replace(/[^A-Za-z0-9_.-]/g, '_')}-${j.job}`;

/** `HH:MM`: every day at that time; `*:MM`: every hour at that minute (the hour is undefined) */
function hm(at: string): [number | undefined, number] {
  const m = /^(\d{1,2}|\*):(\d{2})$/.exec(at);
  const h = m?.[1] === '*' ? undefined : Number(m?.[1]), min = Number(m?.[2]);
  if (!m || !((h === undefined || (h >= 0 && h < 24)) && min >= 0 && min < 60)) throw new Error(`--at ${at}: HH:MM, *:MM for every hour, or */N for every N minutes`);
  return [h, min];
}

/** `*\/N`: every N minutes (1–59), counted from when the agent loads (launchd) or from the hour (systemd) */
export function every(at: string): number | undefined {
  const m = /^\*\/(\d{1,2})$/.exec(at);
  if (!m) return undefined;
  const n = Number(m[1]);
  if (n < 1 || n > 59) throw new Error(`--at ${at}: */N with N from 1 to 59 (minutes)`);
  return n;
}

/** "every day at 07:00", "every hour at :05" or "every 10 minutes" */
export const when = (at: string) => {
  const n = every(at);
  if (n !== undefined) return `every ${n} minute${n === 1 ? '' : 's'}`;
  const [h, m] = hm(at); const p = (x: number) => String(x).padStart(2, '0');
  return h === undefined ? `every hour at :${p(m)}` : `every day at ${p(h)}:${p(m)}`;
};

/** the launchd agent: a login shell in the repo root runs the command at the hour, low priority, logged */
export function plist(root: string, name: string, j: NightJob): string {
  const n = every(j.at);
  // launchd never starts a second copy of an agent still running: a long run holds the next ones
  const start = n !== undefined ? `<key>StartInterval</key><integer>${n * 60}</integer>` : (() => { const [h, m] = hm(j.at); return `<key>StartCalendarInterval</key><dict>${h === undefined ? '' : `<key>Hour</key><integer>${h}</integer>`}<key>Minute</key><integer>${m}</integer></dict>`; })();
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const log = logOf(root, j);
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${esc(launchdLabel(name, j))}</string>
  <key>ProgramArguments</key>
  <array><string>/bin/zsh</string><string>-lc</string><string>cd ${esc(JSON.stringify(root))} &amp;&amp; ${esc(command(j))}</string></array>
  ${start}
  <key>StandardOutPath</key><string>${esc(log)}</string>
  <key>StandardErrorPath</key><string>${esc(log)}</string>
  <key>LowPriorityIO</key><true/>
  <key>Nice</key><integer>10</integer>
</dict>
</plist>
`;
}

/** a word for systemd's ExecStart: double-quoted, `\` and `"` escaped, `%` and `$` doubled (specifiers, variables) */
const sdQuote = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%').replace(/\$/g, '$$$$')}"`;

/** the systemd user service and timer */
export function systemdUnits(root: string, name: string, j: NightJob): { service: string; timer: string } {
  const log = logOf(root, j), unit = systemdUnit(name, j);
  const pad = (n: number) => String(n).padStart(2, '0');
  const n = every(j.at);
  const calendar = n !== undefined ? `*-*-* *:00/${pad(n)}:00` : (() => { const [h, m] = hm(j.at); return `*-*-* ${h === undefined ? '*' : pad(h)}:${pad(m)}:00`; })();
  const service = `[Unit]
Description=${name}: ${j.job} (workbench night job)

[Service]
Type=oneshot
WorkingDirectory=${root}
ExecStart=/bin/bash -lc ${sdQuote(`cd ${JSON.stringify(root)} && ${command(j)}`)}
StandardOutput=append:${log}
StandardError=append:${log}
Nice=10
IOSchedulingClass=idle
`;
  const timer = `[Unit]
Description=${name}: ${j.job} ${when(j.at)} (workbench)

[Timer]
OnCalendar=${calendar}
Persistent=true
Unit=${unit}.service

[Install]
WantedBy=timers.target
`;
  return { service, timer };
}

type Run = (cmd: string, args: string[]) => { status: number | null; stdout: string; stderr: string };
const sh: Run = (cmd, args) => { const r = spawnSync(cmd, args, { encoding: 'utf8' }); return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }; };
type Opts = { platform?: Platform; dir?: string; run?: Run; uid?: number; user?: string; log?: (s: string) => void };

/** what `--print` shows: the files `--install` would write, by path */
export function render(cfg: Pick<Config, 'root' | 'name'>, j: NightJob, o: Opts = {}): Record<string, string> {
  const pf = o.platform ?? platformOf();
  if (pf === 'launchd') return { [join(o.dir ?? join(homedir(), 'Library/LaunchAgents'), `${launchdLabel(cfg.name, j)}.plist`)]: plist(cfg.root, cfg.name, j) };
  if (pf === 'systemd') {
    const d = o.dir ?? join(homedir(), '.config/systemd/user'), u = systemdUnits(cfg.root, cfg.name, j), unit = systemdUnit(cfg.name, j);
    return { [join(d, `${unit}.service`)]: u.service, [join(d, `${unit}.timer`)]: u.timer };
  }
  throw new Error(`no scheduler for ${process.platform}: launchd (macOS) and systemd (Linux) only`);
}

/** write each file beside its final path first, then move it in (a reader never sees half a file) */
function writeAll(files: Record<string, string>): void {
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(dirname(f), { recursive: true });
    const tmp = `${f}.${process.pid}.tmp`;
    writeFileSync(tmp, text);
    renameSync(tmp, f);
  }
}

/** install the job: returns the files written. Throws, leaving the old agent alone, when a plist doesn't lint */
export function install(cfg: Pick<Config, 'root' | 'name'>, j: NightJob, o: Opts = {}): string[] {
  const run = o.run ?? sh, log = o.log ?? console.log, pf = o.platform ?? platformOf();
  const files = render(cfg, j, o);
  mkdirSync(dirname(logOf(cfg.root, j)), { recursive: true });
  if (pf === 'launchd') {
    const [file, text] = Object.entries(files)[0]!;
    const label = launchdLabel(cfg.name, j), domain = `gui/${o.uid ?? userInfo().uid}`;
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, text);
    const lint = run('plutil', ['-lint', tmp]);
    if (lint.status !== 0) { rmSync(tmp, { force: true }); throw new Error(`${label}: the plist does not lint (${(lint.stdout + lint.stderr).trim()}); nothing installed`); }
    const out = run('launchctl', ['bootout', `${domain}/${label}`]);
    log(out.status === 0 ? `${label}: the loaded agent booted out` : `${label}: none loaded`);
    renameSync(tmp, file);
    const boot = run('launchctl', ['bootstrap', domain, file]);
    if (boot.status !== 0) throw new Error(`${label}: launchctl bootstrap ${domain} ${file} failed (${(boot.stdout + boot.stderr).trim()})`);
    log(`${label}: installed ${file}, ${command(j)} ${when(j.at)}; log ${logOf(cfg.root, j)}`);
    return [file];
  }
  writeAll(files);
  const unit = systemdUnit(cfg.name, j);
  for (const args of [['--user', 'daemon-reload'], ['--user', 'enable', '--now', `${unit}.timer`]]) {
    const r = run('systemctl', args);
    if (r.status !== 0) throw new Error(`systemctl ${args.join(' ')} failed (${(r.stdout + r.stderr).trim()})`);
  }
  log(`${unit}.timer: installed, ${command(j)} ${when(j.at)}; log ${logOf(cfg.root, j)}`);
  const user = o.user ?? userInfo().username;
  const linger = run('loginctl', ['show-user', user, '--property=Linger']);
  if (!/Linger=yes/.test(linger.stdout)) log(`note: without a login session, user timers run only after: sudo loginctl enable-linger ${user}`);
  return Object.keys(files);
}

/** uninstall the job: the agent or timer stopped and its files removed; returns the files removed */
export function remove(cfg: Pick<Config, 'root' | 'name'>, j: NightJob, o: Opts = {}): string[] {
  const run = o.run ?? sh, log = o.log ?? console.log, pf = o.platform ?? platformOf();
  const files = Object.keys(render(cfg, j, o));
  if (pf === 'launchd') run('launchctl', ['bootout', `gui/${o.uid ?? userInfo().uid}/${launchdLabel(cfg.name, j)}`]);
  else run('systemctl', ['--user', 'disable', '--now', `${systemdUnit(cfg.name, j)}.timer`]);
  const gone = files.filter((f) => existsSync(f));
  for (const f of gone) rmSync(f, { force: true });
  if (pf === 'systemd') run('systemctl', ['--user', 'daemon-reload']);
  log(`${j.job}: ${gone.length ? `removed ${gone.join(', ')}` : 'nothing installed'}`);
  return gone;
}
