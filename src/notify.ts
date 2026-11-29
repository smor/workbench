/**
 * Telling the owner, from plain code (no tokens): a macOS notification on the Mac, and an ntfy push when
 * workbench.json's `notify.ntfy` (or WB_NTFY) names a topic URL, which reaches the phone from any machine.
 */
import { spawnSync } from 'node:child_process';
import type { Config } from './config.ts';

export type Send = (title: string, body: string) => Promise<void>;

export const notifier = (cfg: Pick<Config, 'notify'>, o: { platform?: string; post?: typeof fetch } = {}): Send => async (title, body) => {
  if ((o.platform ?? process.platform) === 'darwin') spawnSync('osascript', ['-e', `display notification ${JSON.stringify(body)} with title ${JSON.stringify(title)}`]);
  if (cfg.notify.ntfy) await (o.post ?? fetch)(cfg.notify.ntfy, { method: 'POST', headers: { Title: title.replace(/[^\x20-\x7e]/g, '?') }, body }).catch(() => {});
};
