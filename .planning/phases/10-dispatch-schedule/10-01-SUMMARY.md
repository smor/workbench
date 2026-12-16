# Phase 10, plan 01: Every 10 minutes — summary

**Built 2026-12-16** on `wb/dispatch-10-schedule`, on top of phase 9 (#29). The phase's CONTEXT is on the plan branch (#25).

- `wb schedule` learns `at: "*/N"` (every N minutes, 1 to 59): launchd `StartInterval` N×60, systemd
  `OnCalendar=*-*-* *:00/N:00`; config.ts accepts it.
- workbench.json `night` gets `dispatch`, `*/10`, `node bin/wb.ts dispatch --take`, its log in
  `.cache/workbench/dispatch/launchd.log`.
- README: the Dispatch section says how it runs and how to install it.
- Not done here, on purpose: installing the agent (`wb schedule dispatch --install`) starts unattended agents on the
  Mac, so it waits for the owner's merge of PRs 25 to 30 and the owner's word. Then the end-to-end check (#12, "How
  you'll check it", 2 and 3): a throwaway P0 issue in smor/workbench labelled `ready-for-agent` and `go` from the
  phone, then `go` removed and put back on a running one.
- Tests: the plist and timer for `*/10` from this repo's workbench.json; `*/0` and `*/60` refused; the config
  message. Gate: 164 tests.
