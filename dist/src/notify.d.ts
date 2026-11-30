import type { Config } from './config.ts';
export type Send = (title: string, body: string) => Promise<void>;
export declare const notifier: (cfg: Pick<Config, "notify">, o?: {
    platform?: string;
    post?: typeof fetch;
}) => Send;
