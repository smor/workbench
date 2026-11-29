#!/usr/bin/env node
import { main } from '../src/cli.ts';

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (e) {
  console.error(`wb: ${(e as Error).message}`);
  process.exitCode = 1;
}
