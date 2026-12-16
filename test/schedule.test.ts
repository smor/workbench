import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { install, plist, remove, render, systemdUnits } from '../src/schedule.ts';
import { tmp } from './helpers.ts';
import { loadConfig } from '../src/config.ts';
import { fileURLToPath } from 'node:url';

// the agent 507's launchd.ts wrote for its shadow run, byte for byte
const shadowPlist = (root: string) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>local.507.shadow</string>
  <key>ProgramArguments</key>
  <array><string>/bin/zsh</string><string>-lc</string><string>cd "${root}" &amp;&amp; pnpm 507 shadow</string></array>
  <key>StartCalendarInterval</key><dict><key>Hour</key><integer>0</integer><key>Minute</key><integer>30</integer></dict>
  <key>StandardOutPath</key><string>${root}/.cache/shadow/launchd.log</string>
  <key>StandardErrorPath</key><string>${root}/.cache/shadow/launchd.log</string>
  <key>LowPriorityIO</key><true/>
  <key>Nice</key><integer>10</integer>
</dict>
</plist>
`;
const shadow = { job: 'shadow', at: '00:30', run: 'pnpm 507 shadow', log: '.cache/shadow/launchd.log' };

describe('night jobs: launchd', () => {
  it("workbench's own wb tower runs every hour, from this repo's workbench.json", () => {
    const root = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
    const cfg = loadConfig(root);
    const job = cfg.night.find((j) => j.job === 'tower')!;
    const text = plist(cfg.root, cfg.name, job);
    assert.match(text, /<string>local\.workbench\.tower<\/string>/);
    assert.match(text, /&amp;&amp; node bin\/wb\.ts tower<\/string>/);
    assert.match(text, /<key>StartCalendarInterval<\/key><dict><key>Minute<\/key><integer>0<\/integer><\/dict>/);
  });
  it('*:MM: every hour at that minute (launchd without an Hour, systemd *:MM); a bad one refused', () => {
    const j = { job: 'tower', at: '*:05', run: 'wb tower' };
    assert.match(plist('/r', 'x', j), /<key>StartCalendarInterval<\/key><dict><key>Minute<\/key><integer>5<\/integer><\/dict>/);
    const { timer } = systemdUnits('/r', 'x', j);
    assert.match(timer, /^OnCalendar=\*-\*-\* \*:05:00$/m);
    assert.match(timer, /^Description=x: tower every hour at :05 \(workbench\)$/m);
    assert.match(systemdUnits('/r', 'x', { ...j, at: '7:00' }).timer, /^OnCalendar=\*-\*-\* 07:00:00$/m);
    assert.match(systemdUnits('/r', 'x', { ...j, at: '7:00' }).timer, /^Description=x: tower every day at 07:00 \(workbench\)$/m);
    assert.throws(() => plist('/r', 'x', { ...j, at: '*:60' }), /\*:MM/);
    assert.throws(() => plist('/r', 'x', { ...j, at: '**:05' }), /HH:MM/);
  });
  it("*/N: every N minutes (launchd StartInterval, systemd *:00/N); workbench's own wb dispatch every 10 minutes", () => {
    const root = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
    const cfg = loadConfig(root);
    const job = cfg.night.find((j) => j.job === 'dispatch')!;
    const text = plist(cfg.root, cfg.name, job);
    assert.match(text, /<string>local\.workbench\.dispatch<\/string>/);
    assert.match(text, /&amp;&amp; node bin\/wb\.ts dispatch --take<\/string>/);
    assert.match(text, /<key>StartInterval<\/key><integer>600<\/integer>/);
    assert.doesNotMatch(text, /StartCalendarInterval/);
    const { timer } = systemdUnits('/r', 'x', job);
    assert.match(timer, /^OnCalendar=\*-\*-\* \*:00\/10:00$/m);
    assert.match(timer, /^Description=x: dispatch every 10 minutes \(workbench\)$/m);
    assert.throws(() => plist('/r', 'x', { ...job, at: '*/0' }), /1 to 59/);
    assert.throws(() => plist('/r', 'x', { ...job, at: '*/60' }), /1 to 59/);
  });
  it("507's shadow agent, byte for byte, from its workbench.json entry", () => {
    assert.equal(plist('/Users/me/dev/507', '507', shadow), shadowPlist('/Users/me/dev/507'));
    assert.throws(() => plist('/r', '507', { ...shadow, at: '7' }), /HH:MM/);
  });
  it('install: writes the plist itself, lints it, boots out the loaded one, bootstraps the new one', () => {
    const dir = tmp('wb-agents-'), root = tmp('wb-root-');
    writeFileSync(join(dir, 'local.507.shadow.plist'), 'the hand-written one');
    const calls: string[] = [];
    const run = (cmd: string, args: string[]) => { calls.push([cmd, ...args.map((a) => a.replace(dir, '<dir>'))].join(' ')); return { status: 0, stdout: '', stderr: '' }; };
    const [file] = install({ root, name: '507' }, shadow, { platform: 'launchd', dir, run, uid: 501, log: () => {} });
    assert.equal(file, join(dir, 'local.507.shadow.plist'));
    assert.equal(readFileSync(file!, 'utf8'), shadowPlist(root));
    assert.match(calls[0]!, /^plutil -lint <dir>\/local\.507\.shadow\.plist\.\d+\.tmp$/);
    assert.deepEqual(calls.slice(1), ['launchctl bootout gui/501/local.507.shadow', 'launchctl bootstrap gui/501 <dir>/local.507.shadow.plist']);
    assert.ok(existsSync(join(root, '.cache/shadow')));
  });
  it('install: a plist that does not lint replaces nothing and loads nothing', () => {
    const dir = tmp('wb-agents-');
    writeFileSync(join(dir, 'local.507.nightly.plist'), 'the old one');
    const calls: string[] = [];
    const run = (cmd: string) => { calls.push(cmd); return { status: cmd === 'plutil' ? 1 : 0, stdout: 'bad', stderr: '' }; };
    assert.throws(() => install({ root: tmp(), name: '507' }, { job: 'nightly', at: '03:30' }, { platform: 'launchd', dir, run, log: () => {} }), /does not lint/);
    assert.deepEqual(calls, ['plutil']);
    assert.equal(readFileSync(join(dir, 'local.507.nightly.plist'), 'utf8'), 'the old one');
  });
});

describe('night jobs: systemd', () => {
  it('a oneshot service in the repo, low priority, logged; a persistent daily timer', () => {
    const { service, timer } = systemdUnits('/home/me/dev/507', '507', { job: 'nightly', at: '3:05' });
    assert.match(service, /^WorkingDirectory=\/home\/me\/dev\/507$/m);
    assert.match(service, /^ExecStart=\/bin\/bash -lc "cd \\"\/home\/me\/dev\/507\\" && wb nightly"$/m);
    assert.match(service, /^StandardOutput=append:\/home\/me\/dev\/507\/\.cache\/workbench\/night\/nightly\.log$/m);
    assert.match(service, /^Nice=10$/m);
    assert.match(timer, /^OnCalendar=\*-\*-\* 03:05:00$/m);
    assert.match(timer, /^Persistent=true$/m);
    assert.match(timer, /^Unit=wb-507-nightly\.service$/m);
  });
  it('a command with $ and % keeps them (systemd would expand them)', () => {
    const { service } = systemdUnits('/r', 'x', { job: 'j', at: '01:00', run: 'echo $HOME 100%' });
    assert.match(service, /echo \$\$HOME 100%%"$/m);
  });
  it('install and remove: the two units written, the timer enabled; then disabled and gone', () => {
    const dir = tmp('wb-units-'), root = tmp('wb-root-'), calls: string[] = [];
    const run = (cmd: string, args: string[]) => { calls.push([cmd, ...args].join(' ')); return { status: 0, stdout: cmd === 'loginctl' ? 'Linger=yes' : '', stderr: '' }; };
    const logs: string[] = [];
    const files = install({ root, name: 'atelier' }, { job: 'gate', at: '02:00', run: 'node scripts/gate.cjs' }, { platform: 'systemd', dir, run, user: 'me', log: (s) => logs.push(s) });
    assert.deepEqual(files, [join(dir, 'wb-atelier-gate.service'), join(dir, 'wb-atelier-gate.timer')]);
    assert.deepEqual(calls, ['systemctl --user daemon-reload', 'systemctl --user enable --now wb-atelier-gate.timer', 'loginctl show-user me --property=Linger']);
    assert.ok(!logs.some((l) => l.includes('enable-linger')));
    assert.deepEqual(Object.keys(render({ root, name: 'atelier' }, { job: 'gate', at: '02:00' }, { platform: 'systemd', dir })), files);
    calls.length = 0;
    assert.deepEqual(remove({ root, name: 'atelier' }, { job: 'gate', at: '02:00' }, { platform: 'systemd', dir, run, log: () => {} }), files);
    assert.deepEqual(calls, ['systemctl --user disable --now wb-atelier-gate.timer', 'systemctl --user daemon-reload']);
    for (const f of files) assert.equal(existsSync(f), false);
  });
});
