/**
 * Driving a taken job to a PR with no person in the loop (smor/workbench#12, phase 2, point 12, second half).
 *
 * Code decides the steps, agents only do them (STATE.md, question 5): the job's next step comes from the line's own
 * `nextStep`, run with workbench's library on the repo's line file (so a repo pinning an older wb is driven the same
 * way), and each agent is its own headless Claude Code session in the lane (`claude -p`), the reviewer always a new
 * one.
 *
 * - queued: moved to the top of the repo's line and taken on a free lane.
 * - build / fix: the builder agent works; then code runs the repo's check (`gate.check`, else `gate.typecheck` and
 *   `gate.affected`) and writes the job's verdict (`line.check`) with the lane's tree; a builder that exits 0 is
 *   "built". At most 3 builder rounds.
 * - review / second look: a new session reads the diff against the issue and ends with one JSON line
 *   `{"verdict": "pass" | "blocking", "note": "…"}`. After blocking findings and a green fix, a new reviewer always
 *   looks again (the line itself would commit on green gates alone).
 * - commit: `wb commit` in the lane (the tested commit, rebased on main; when the rebase moved it, `--retest` runs on
 *   the rebased tree, and a red re-test goes back to the builder), then the lane's commit is pushed to
 *   `issue/<n>-<slug>` and a PR `Fixes #n` is opened and assigned to the owner. Never a landing, never a merge: the
 *   owner merges. The job is parked with the PR's link as its question, so the line's own `line next` leaves it;
 *   one comment with the link, and `go` and `taken:local` are removed (the Mac is free, the issue is not taken again).
 * - no free lane, or the repo's line paused: the lock stays and the next run drives the job again.
 * - steering, read before each step: `go` or `ready-for-agent` removed, or `parked` added, parks the job (the agent
 *   at work finishes its step first), one comment, `taken:local` removed. Both labels back: the dispatcher takes the
 *   issue again, and the parked job resumes where it stopped ("Repris"), its lane's work restored by the line.
 * - research: one agent writes its findings to `.cache/workbench/jobs/<key>/findings.md` in the lane; code posts them
 *   as one comment, adds `needs-author`, removes `go` and `taken:local` and parks the job. No branch, no PR.
 * - a failure (an agent that fails or times out, 3 red rounds, a refused commit or push): one comment with the
 *   reason, `needs-author`, `taken:local` removed, the job parked.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { commitJob, retestJob } from "../commit.js";
import { closeCost, costNote, costTrailers, kindOf as workKind, readCost, recordCost, usageOf } from "../cost.js";
import { loadConfig } from "../config.js";
import { fill, gitIn } from "../git.js";
import { lanePath } from "../lanes.js";
import * as L from "../line.js";
import { ref } from "./queue.js";
import { failure, jobKey, kindOf, sq, zsh } from "./take.js";
export const MAX_ROUNDS = 3;
export const AGENT_MS = 90 * 60_000;
/** the repo's check, run by code after each builder round */
export const CHECK_MS = 60 * 60_000;
/**
 * The push's limit. The repo's pre-push hook may run its gate again (507 and nurbs-ts do, when the rebased tree no longer
 * matches `Tested-Tree`), so the push gets the check's limit, not the shell's 2 minutes (nurbs-ts#556, 2026-12-17:
 * a gate:fast of about 5 minutes was killed halfway, and the job parked as if it had failed).
 */
export const PUSH_MS = CHECK_MS;
export const claude = ({ dir, prompt, model, timeoutMs }) => {
    const r = spawnSync('claude', ['-p', prompt, '--model', model, '--permission-mode', 'auto', '--output-format', 'json'], { cwd: dir, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 << 20 });
    if (r.error)
        return { ok: false, text: '', error: r.error.message.includes('ETIMEDOUT') ? `no answer after ${timeoutMs / 60_000} min` : r.error.message };
    let out;
    try {
        out = JSON.parse(r.stdout);
    }
    catch {
        return { ok: false, text: r.stdout, error: `claude exited ${r.status}: ${(r.stderr || r.stdout).trim().split('\n').at(-1) || 'no output'}` };
    }
    const ok = r.status === 0 && !out.is_error;
    // what the session used, failed or not (a failed session is paid too): its job's cost (#41)
    return { ok, text: out.result ?? '', use: usageOf(out, model), ...(out.session_id ? { session: out.session_id } : {}), ...(ok ? {} : { error: `claude: ${(out.result ?? '').slice(0, 300) || `exit ${r.status}`}` }) };
};
/** the owner's labels a job keeps running under */
export function steered(labels) {
    if (labels.includes('parked'))
        return '`parked` ajouté';
    const gone = ['go', 'ready-for-agent'].filter((x) => !labels.includes(x));
    return gone.length ? `${gone.map((x) => `\`${x}\``).join(' et ')} retiré${gone.length > 1 ? 's' : ''}` : undefined;
}
export const slug = (title) => title.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40).replace(/-$/, '') || 'work';
export const prBranch = (c) => `issue/${c.number}-${slug(c.title)}`;
const ISSUE = (c) => `${ref(c)}, « ${c.title} » (read it: \`gh issue view ${c.number} --repo ${c.repo} --comments\`)`;
export function prompts(c, check) {
    return {
        build: `You are the builder of ${ISSUE(c)}, in this lane (a git worktree of the repo). Read AGENTS.md and the issue, then make the change the issue asks for, with its tests. Work only in this directory; commit nothing, push nothing, open no PR (code does that after a fresh review). Run the repo's check until it is green: ${check}. When you are done, say in two lines what you changed and how it was tested.`,
        fix: (findings) => `You are the builder of ${ISSUE(c)}, in this lane. A fresh reviewer found blocking problems in your change:\n\n${findings}\n\nFix each one, with a test where it applies. Commit nothing, push nothing. Run the repo's check until it is green: ${check}. Then say in two lines what you fixed.`,
        review: `You are a fresh reviewer of the change in this lane (a git worktree; see \`git diff\` and \`git status\` against the main branch) for ${ISSUE(c)}. Read AGENTS.md and the issue. Your job is to find what is wrong, not to approve: a bug, a missing test, something the issue asks for and the change does not do, a rule of AGENTS.md broken. Change no file. End your answer with exactly one line of JSON: {"verdict": "pass"} or {"verdict": "blocking", "note": "each finding, concrete: file:line and the failing case"}.`,
        research: `You are studying ${ISSUE(c)}: a research issue, so you build no code. Read AGENTS.md and the issue, study the question with its sources, and write your findings in French, with the sources linked, to .cache/workbench/jobs/${jobKey(c)}/findings.md in this directory. Change nothing else, commit nothing.`,
    };
}
/** the reviewer's verdict: the last JSON line of its answer */
export function verdictOf(text) {
    for (const line of text.trim().split('\n').reverse()) {
        const m = line.match(/\{.*"verdict".*\}/);
        if (!m)
            continue;
        try {
            const v = JSON.parse(m[0]);
            if (v.verdict === 'pass' || v.verdict === 'blocking')
                return { verdict: v.verdict, ...(v.note ? { note: v.note } : {}) };
        }
        catch { /* not this line */ }
    }
    return undefined;
}
/** the repo's check command: `gate.check`, else its typecheck and affected tests */
export function checkCommand(cfg) {
    if (cfg.gate.check)
        return cfg.gate.check;
    const parts = [cfg.gate.typecheck, cfg.gate.affected?.replace(/\{onto\}/g, cfg.main)].filter((x) => !!x);
    return parts.length ? parts.join(' && ') : undefined;
}
const lineLog = (cfg, key) => resolve(cfg.root, '.cache/workbench/jobs', key, 'dispatch.log');
/** drives one job; anything that throws ends like a failure (one comment, needs-author, the lock removed) */
export async function drive(c, where, d) {
    const failed = { at: undefined };
    try {
        return await steps(c, where, d, failed);
    }
    catch (e) {
        const error = `stopped by an error: ${(e instanceof Error ? e.message : String(e)).replace(/\s+/g, ' ').slice(0, 500)}`;
        if (failed.at) {
            try {
                return await failed.at(error);
            }
            catch { /* the bare path below */ }
        }
        for (const s of [() => d.host.comment(c.repo, c.number, `Échec de \`wb dispatch\` : ${error}`), () => d.host.addLabel(c.repo, c.number, 'needs-author'), () => d.host.removeLabel(c.repo, c.number, 'taken:local')]) {
            try {
                s();
            }
            catch { /* best effort */ }
        }
        return { state: 'failed', error };
    }
}
async function steps(c, where, d, failed) {
    const cfg = loadConfig(where.dir);
    const key = jobKey(c), agent = d.agent ?? claude, shell = d.shell ?? zsh, log = d.log ?? (() => { });
    const logFile = lineLog(cfg, key);
    mkdirSync(dirname(logFile), { recursive: true });
    const note = (s) => { writeFileSync(logFile, `${new Date().toISOString()} ${s}\n`, { flag: 'a' }); log(`  ${key}: ${s}`); };
    const check = checkCommand(cfg);
    /** this job: the latest with its key (an older one may have landed or failed) */
    const jobIn = (m) => [...m.jobs].reverse().find((x) => x.key === key);
    const P = prompts(c, check ?? 'the gate named in AGENTS.md');
    const fail = async (error) => {
        note(`failed: ${error}`);
        try {
            await L.withLineLock(cfg, () => { const l = L.loadLine(cfg); const j = jobIn(l); if (j) {
                j.question = `wb dispatch: ${error}`;
                L.setStage(j, 'parked', j.question);
            } L.saveLine(cfg, l); });
        }
        catch (e) {
            note(`parking the job: ${e instanceof Error ? e.message : String(e)}`);
        }
        const steps = [
            () => d.host.comment(c.repo, c.number, `Échec de \`wb dispatch\` : ${error}\n\nLe job \`${key}\` est en pause dans la ligne de ${c.repo} ; son journal : \`${logFile}\`.${costNote(readCost(cfg.root, key), 'unfinished')}`),
            () => d.host.addLabel(c.repo, c.number, 'needs-author'),
            () => d.host.removeLabel(c.repo, c.number, 'taken:local'),
        ];
        for (const s of steps) {
            try {
                s();
            }
            catch (e) {
                note(`after the failure: ${e instanceof Error ? e.message : String(e)}`);
            }
        }
        return { state: 'failed', error };
    };
    failed.at = fail;
    const park = async (question) => L.withLineLock(cfg, () => { const m = L.loadLine(cfg); const x = jobIn(m); if (x && x.stage !== 'parked') {
        x.question = question;
        L.setStage(x, 'parked', question);
    } L.saveLine(cfg, m); });
    // a job parked by a pause or a failure, taken again (its labels are back): it resumes where it stopped
    const first = jobIn(L.loadLine(cfg));
    if (first?.stage === 'parked' && first.question?.startsWith('PR ')) {
        // its PR is open: more work goes through the PR (a review comment), not a second run of the same job
        const why = `${first.question.replace(/ waits for the owner's merge$/, '')} est déjà ouverte`;
        note(`not resumed: ${why}`);
        for (const w of [() => d.host.comment(c.repo, c.number, `Pas de reprise : la ${why}. Pour plus de travail, commente la PR ; pour tout refaire, ferme-la et retire le job \`${key}\` de la ligne (\`wb line skip ${key}\`) avant de remettre \`go\`.`), () => d.host.removeLabel(c.repo, c.number, 'go'), () => d.host.removeLabel(c.repo, c.number, 'taken:local')]) {
            try {
                w();
            }
            catch (e) {
                note(`not resumed: ${e instanceof Error ? e.message : String(e)}`);
            }
        }
        return { state: 'paused', why };
    }
    if (first?.stage === 'parked') {
        await L.withLineLock(cfg, () => { const m = L.loadLine(cfg); const x = jobIn(m); if (x?.stage === 'parked')
            L.answer(m, x, 'resumed by wb dispatch: the owner put the labels back'); L.saveLine(cfg, m); });
        note('resumed');
    }
    let rounds = 0, built = '', green = '';
    for (let turn = 0; turn < 3 * MAX_ROUNDS + 4; turn++) {
        // before each step: the owner steers from the phone with the labels (a running agent is never killed)
        const why = steered(d.host.labels(c.repo, c.number));
        if (why) {
            note(`paused: ${why}`);
            await park(`wb dispatch: paused (${why})`);
            for (const [what, w] of [['the comment', () => d.host.comment(c.repo, c.number, `En pause : ${why}. Le job \`${key}\` attend dans la ligne de ${c.repo} ; ${why.includes('parked') ? 'retirer `parked`' : 'remettre `go` et `ready-for-agent`'} le reprend là où il s'est arrêté.`)], ['removing taken:local', () => d.host.removeLabel(c.repo, c.number, 'taken:local')]]) {
                try {
                    w();
                }
                catch (e) {
                    note(`pausing, ${what}: ${e instanceof Error ? e.message : String(e)}`);
                }
            }
            return { state: 'paused', why };
        }
        const l = L.loadLine(cfg);
        let j = jobIn(l);
        if (!j)
            return fail(`no job ${key} in the line of ${c.repo}`);
        if (j.stage === 'queued') {
            const taken = await L.withLineLock(cfg, () => {
                const m = L.loadLine(cfg);
                const busy = new Set(m.jobs.filter((x) => x.lane !== undefined && !['queued', 'landed', 'skipped', 'parked'].includes(x.stage)).map((x) => x.lane));
                const lane = Array.from({ length: m.lanes }, (_, i) => i + 1).find((n) => !busy.has(n));
                if (m.paused)
                    return 'paused';
                if (!lane)
                    return undefined;
                const mine = jobIn(m);
                L.move(m, mine, 1);
                const t = L.take(cfg, m, lane, (s) => note(s));
                L.saveLine(cfg, m);
                return t?.key === key ? lane : undefined;
            });
            // the lock stays: the next run finds this issue running and drives it again (dispatchAndDrive)
            if (taken === 'paused')
                return { state: 'waiting', why: `the line of ${c.repo} is paused` };
            if (!taken)
                return { state: 'waiting', why: `no free lane in the line of ${c.repo}` };
            note(`taken on lane ${taken}`);
            continue;
        }
        if (j.stage === 'parked' || j.stage === 'landed' || j.stage === 'skipped')
            return { state: 'waiting', why: `the job is ${j.stage}` };
        const dir = lanePath(cfg, j.lane);
        if (kindOf(c) === 'research') {
            const findings = resolve(dir, '.cache/workbench/jobs', key, 'findings.md');
            const a = agent({ dir, prompt: P.research, model: L.builderModel(cfg.agents, 'research'), timeoutMs: AGENT_MS });
            recordCost(cfg.root, key, 'research', a.use ?? []);
            note(`research agent${a.session ? ` (session ${a.session})` : ''}: ${a.ok ? 'done' : a.error}`);
            if (!a.ok)
                return fail(`the research agent: ${a.error}`);
            if (!existsSync(findings))
                return fail('the research agent wrote no findings.md');
            const text = readFileSync(findings, 'utf8').trim();
            try {
                d.host.comment(c.repo, c.number, `Résultats de la recherche (\`wb dispatch\`, job \`${key}\`) :\n\n${text.slice(0, 60_000)}${costNote(readCost(cfg.root, key), 'research')}`);
                closeCost(cfg.root, key);
                d.host.addLabel(c.repo, c.number, 'needs-author');
                d.host.removeLabel(c.repo, c.number, 'go');
                d.host.removeLabel(c.repo, c.number, 'taken:local');
            }
            catch (e) {
                return fail(`posting the findings: ${e instanceof Error ? e.message : String(e)}`);
            }
            await L.withLineLock(cfg, () => { const m = L.loadLine(cfg); const x = jobIn(m); if (x) {
                x.question = 'findings posted on the issue';
                L.setStage(x, 'parked', x.question);
            } L.saveLine(cfg, m); });
            return { state: 'research' };
        }
        let s = L.nextStep(j, L.factsOf(cfg, j), cfg.agents);
        // the line commits a fixed job once its gates are green; unattended, the reviewer looks again at what it flagged
        if (s.action === 'commit' && j.review?.verdict === 'blocking')
            s = { ...s, stage: 'reviewing', action: 'second-look', agent: { role: 'second look', model: cfg.agents.reviewer.model, context: 'fresh' }, why: 'fixed and green: the reviewer looks again at its findings' };
        if (s.action === 'build' || s.action === 'fix' || s.action === 'wait') {
            if (++rounds > MAX_ROUNDS)
                return fail(`still not green after ${MAX_ROUNDS} builder rounds (${s.why})`);
            // after blocking findings the check may still be green (wait: not built yet): the builder fixes them
            const prompt = s.action === 'fix' || (j.stage === 'fixing' && j.review?.verdict === 'blocking') ? P.fix(j.review?.note ?? s.why) : P.build;
            const a = agent({ dir, prompt, model: L.builderModel(cfg.agents, j.kind), timeoutMs: AGENT_MS });
            recordCost(cfg.root, key, 'builder', a.use ?? []);
            note(`builder round ${rounds}${a.session ? ` (session ${a.session})` : ''}: ${a.ok ? 'done' : a.error}`);
            if (!a.ok)
                return fail(`the builder: ${a.error}`);
            built = a.text.trim();
            if (!check)
                return fail(`${c.repo} has no check (gate.check, or gate.typecheck and gate.affected, in its workbench.json)`);
            const r = shell(dir, check, { timeoutMs: CHECK_MS });
            const tree = L.worktreeTree(dir);
            const at = new Date().toISOString();
            const file = resolve(dir, fill(cfg.line.check, { key }));
            mkdirSync(dirname(file), { recursive: true });
            writeFileSync(file, `${JSON.stringify({ ok: r.status === 0, at, tree })}\n`);
            if (r.status === 0)
                green = `\`${check}\` green on the tree ${tree}`;
            note(`check: ${r.status === 0 ? 'green' : `red: ${(r.stderr || r.stdout).trim().split('\n').slice(-3).join(' | ')}`}`);
            await L.withLineLock(cfg, () => { const m = L.loadLine(cfg); const x = jobIn(m); if (x) {
                if (x.stage !== s.stage)
                    L.setStage(x, s.stage, s.why);
                x.built = at;
            } L.saveLine(cfg, m); });
            continue;
        }
        if (s.action === 'review' || s.action === 'second-look') {
            const a = agent({ dir, prompt: s.action === 'second-look' && j.review?.note ? `${P.review}\n\nA first review found these blocking problems; check first that each one is fixed:\n${j.review.note}` : P.review, model: s.agent.model, timeoutMs: AGENT_MS });
            recordCost(cfg.root, key, 'reviewer', a.use ?? []);
            const v = a.ok ? verdictOf(a.text) : undefined;
            note(`reviewer${a.session ? ` (session ${a.session})` : ''}: ${v ? v.verdict : a.ok ? 'no verdict line' : a.error}`);
            if (!a.ok)
                return fail(`the reviewer: ${a.error}`);
            if (!v)
                return fail('the reviewer gave no verdict line');
            await L.withLineLock(cfg, () => { const m = L.loadLine(cfg); const x = jobIn(m); if (x)
                L.review(x, v.verdict, v.note ? { note: v.note } : {}); L.saveLine(cfg, m); });
            continue;
        }
        if (s.action === 'commit' || s.action === 'land') {
            j = jobIn(L.loadLine(cfg));
            // what its agents used so far, with its kind of work from the files it changes (#41)
            const g = gitIn(dir), base = g('merge-base', cfg.main, 'HEAD').stdout.trim() || cfg.main;
            const files = [...g('diff', '--name-only', base).stdout.split('\n'), ...g('ls-files', '--others', '--exclude-standard').stdout.split('\n')].filter(Boolean);
            const cost = costTrailers(readCost(cfg.root, key), workKind(files, cfg.cost.kinds));
            const r = commitJob({ cfg, dir, key, title: `${c.title} (Fixes #${c.number})`, body: L.commitBody(j), trailers: [`Workbench-Job: ${key}`, `Task: ${c.repo}#${c.number}`, ...cost] });
            if (!r.ok) {
                if (++rounds > MAX_ROUNDS)
                    return fail(`the commit's gates refused it: ${(r.error ?? '').slice(0, 300)}`);
                await L.withLineLock(cfg, () => { const m = L.loadLine(cfg); const x = jobIn(m); if (x)
                    L.review(x, 'blocking', { note: `the commit's gates refused it: ${(r.error ?? '').slice(0, 1000)}` }); L.saveLine(cfg, m); });
                continue;
            }
            // the commit was tested, then rebased on main: re-test the rebased tree here, under dispatch's eyes, so its
            // Tested-Tree matches and the repo's pre-push hook has no gate to run again inside the push (#32)
            if (r.rebase === 'rebased') {
                const t = retestJob({ cfg, dir, key });
                note(`re-test after the rebase: ${t.ok ? `green (${t.sha})` : `red: ${(t.error ?? '').split('\n').slice(-3).join(' | ')}`}`);
                if (!t.ok) {
                    // red gates on the rebased tree: retestJob leaves the commit unchanged and says so; anything else is a failure
                    const red = t.rebase !== undefined && t.rebase !== 'conflict' && (t.error ?? '').includes('the commit is unchanged');
                    if (!red)
                        return fail(`re-testing after the rebase: ${t.error ?? 'no reason given'}`);
                    // main moved under the change and the gate is red on the result: the builder takes the rebased change back,
                    // uncommitted, as after a refused commit (back to main, so the next commit is one commit again, whatever the
                    // builder committed itself); the fix round that follows counts as the round
                    gitIn(dir)('reset', '-q', cfg.main);
                    await L.withLineLock(cfg, () => { const m = L.loadLine(cfg); const x = jobIn(m); if (x)
                        L.review(x, 'blocking', { note: `rebased on the latest ${cfg.main}, the change fails its gates: ${(t.error ?? '').slice(0, 1000)}` }); L.saveLine(cfg, m); });
                    continue;
                }
            }
            const branch = prBranch(c);
            const push = shell(dir, `git push origin ${sq(`HEAD:refs/heads/${branch}`)}`, { timeoutMs: PUSH_MS });
            if (push.status !== 0) {
                note(`push output, last 200 lines:\n${`${push.stdout}\n${push.stderr}`.trim().split('\n').slice(-200).join('\n')}`);
                return fail(`pushing ${branch}: ${failure(push, { limitMs: PUSH_MS })}`);
            }
            const body = [`Fixes #${c.number}`, `## Changes\n${built.slice(0, 4000) || '(the builder said nothing)'}`,
                `## Tests\n- ${green || 'the check'}, then \`wb commit\`'s own gates (the trailers).\n- ${L.commitBody(j).split('\n\n').slice(1).join(' ') || 'Reviewed by a fresh agent: pass.'}`,
                `Opened by \`wb dispatch\` on ${where.dir} (job \`${key}\`, built and reviewed by headless Claude Code sessions; journal \`${logFile}\`). The owner merges.`].join('\n\n');
            const pr = shell(dir, `gh pr create --repo ${sq(c.repo)} --base ${sq(cfg.main)} --head ${sq(branch)} --title ${sq(c.title)} --body ${sq(body)} --assignee ${sq(d.owner)}`);
            const url = pr.stdout.trim().split('\n').find((x) => x.startsWith('https://'));
            if (pr.status !== 0 || !url)
                return fail(`opening the PR: ${failure(pr, { lines: 3 })}`);
            note(`PR ${url}`);
            closeCost(cfg.root, key);
            // the Mac is free again, and `go` is spent: the issue is not taken twice; the PR waits for the owner
            for (const [what, w] of [['the comment', () => d.host.comment(c.repo, c.number, `\`wb dispatch\` a ouvert ${url} (job \`${key}\`, construit et relu par des agents). À toi de la relire et de la fusionner.`)], ['removing go', () => d.host.removeLabel(c.repo, c.number, 'go')], ['removing taken:local', () => d.host.removeLabel(c.repo, c.number, 'taken:local')]]) {
                try {
                    w();
                }
                catch (e) {
                    note(`after the PR, ${what}: ${e instanceof Error ? e.message : String(e)}`);
                }
            }
            await L.withLineLock(cfg, () => { const m = L.loadLine(cfg); const x = jobIn(m); if (x) {
                x.question = `PR ${url} waits for the owner's merge`;
                L.setStage(x, 'parked', x.question);
            } L.saveLine(cfg, m); });
            return { state: 'pr', url };
        }
    }
    return fail('too many steps without an end');
}
