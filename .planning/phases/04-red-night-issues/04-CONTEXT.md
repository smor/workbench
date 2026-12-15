# Phase 4: "Nuit rouge" issues — context

## Domain

#12 point 4: each red test of the last night becomes, or comments, a P0 issue.

## Decisions

- **From the last history line** of each job (phase 3), only when that line is from the last 36 h: each name in
  `redTests`. An old-shape line with red files only gives "‹file› (the file itself failed)".
- **Title** `Nuit rouge : ‹test›`, cut to 240 characters (GitHub allows 256). Matching is by exact title among the
  repo's **open** issues with label `nightly`. A closed one does not count: a test red again after a fix opens a new
  issue (the closed one stays as history).
- **New issue**: in the job's repo, label `nightly`, type Bug, Priority P0 (issue field, set through the API after
  the issue exists), body: job, night date, commit, the test's full name, the suite command, a link to the job's
  night issue. Added to the project by phase 2's rule on the same run (its Prochain pas: Nuit).
- **Same test red again**: one comment per night on the open issue ("Encore rouge la nuit du ‹date› (‹commit›)"),
  carrying `<!-- wb-night: <job> <at> -->`, so a second run the same night finds the marker and comments nothing.
- **A flood guard**: more than 20 red tests in one night open one issue "Nuit rouge : ‹n› tests (‹job›)" with the
  list, instead of 20+ issues (a broken setup turns everything red). Recommended; the owner can lift it.
- **Nothing closes them by itself**: the fix's PR does (`Fixes #n`), like any issue.

## To check when building

- The write path for the Priority issue field (REST `issue-field-values` or the GraphQL mutation); the read path is
  known (PROJECT.md). If no API sets it, the issue is created without Priority and the night issue's comment says
  so; that would be a question for the owner (STATE.md).

## Canonical refs

- 03-CONTEXT.md (history line, night issue, markers).
