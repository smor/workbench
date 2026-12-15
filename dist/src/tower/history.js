/** A night job's history file: one JSON line per night, appended by the job (wb nightly writes `NightLine`). */
import { existsSync, readFileSync } from 'node:fs';
/** the last `n` nights, oldest first; a missing file is no night yet, a line that doesn't parse is skipped */
export function readHistory(path, n = 14) {
    if (!existsSync(path))
        return [];
    const out = [];
    for (const line of readFileSync(path, 'utf8').split('\n')) {
        if (!line.trim())
            continue;
        try {
            const j = JSON.parse(line);
            if (typeof j.at === 'string' && typeof j.green === 'boolean' && !Number.isNaN(Date.parse(j.at)))
                out.push({ tip: null, minutes: null, ...j });
        }
        catch { /* a torn last line, a hand edit */ }
    }
    return out.slice(-n);
}
