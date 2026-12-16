# Phase 10: Every 10 minutes, and the check — context

## Decisions

- **Schedule:** `wb schedule` learns `*/10` (every 10 minutes: launchd `StartInterval` 600, systemd
  `OnCalendar=*:0/10`). workbench.json `night` gets `{ "job": "dispatch", "at": "*/10", "run": "node bin/wb.ts
  dispatch --take" }`. launchd never starts a second copy while one runs, so a long job simply holds the next runs.
- **Quiet:** no output and exit 0 when there is nothing to take and nothing running.
- **README:** a "Dispatch" section (the labels, the order, the lock, park/resume, the comment).
- **The check (#12, "How you'll check it", 2 and 3):** a throwaway issue in smor/workbench, P0, `ready-for-agent`
  and `go` from the phone; then `go` removed and added back on a running one.
