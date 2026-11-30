import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const tmp = (p = 'wb-') => mkdtempSync(join(tmpdir(), p));
export const BIN = join(import.meta.dirname, '../bin/wb.ts');
