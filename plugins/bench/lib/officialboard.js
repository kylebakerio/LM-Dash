'use strict';
// OFFICIAL BOARD (2026-11-22). Kyle: "The second is an 'official' board with curated run collections. We may occasionally
// do an official run where we do a big set for a specific configs that go on the official table." Of the preliminary rows:
// "These will stand in lieu of and be superceded by official runs when we have them." And of the first set: "don't several
// of these have pre existing data to leverage, and just need fill in?"
//
// THE DEFINITION is a file beside the strength bootstrap's cache, logs/official-board.json (never in the public repo;
// OFFICIAL_BOARD_FILE overrides the path):
//   { "current": "official-v1",
//     "sets": { "official-v1": { "status": "current", "problems": ["T", "T@L3", ...], "attempts": 3, "cap_s": 7200,
//                                "harness_change_at": "<ISO time>", "harness_change": "<what changed then>", "note": "..." } },
//     "entries": [ { "set": "official-v1", "id": "maya-s24", "label": "...", "row": "<curated row key>",
//                    "fresh_prefix": "official-v1-<config slug>-",
//                    "filter": { "model_path_like": ["%pack/full"], "battery_like": ["maya-s24%", "official-v1-maya-s24%"],
//                                "n_ctx": 262144 | [lo, hi] | null, "kv": "q8_0" | null, "engine": "<regex>" | null } } ] }
//   A CLOUD entry (2026-11-25, Gemini 4 Carbon on agy) names no weights: its filter is { "runner": "agy",
//   "runner_model_like": ["gemini-4-carbon-high"] } (runs.runner and runs.runner_model; the effort is in agy's model id).
// The filters are sweeps/official-set-1122/official-fill.py's CONFIGS, written as data (no SQL text is read from the file).
// SEVERAL OFFICIAL SETS (2026-11-29; Kyle 11-29 approved a new problem set, official-v1.1 = "hybrid A'", for the 8 official rows and
// the 9th only, the other entries staying on official-v1): every set with status "current" is official, and each entry is judged on
// its OWN set (compute below, as always: problems, needed attempts, completeness) -- by the Leaderboard (ui/shared/curated.js
// curatedPrepare), the grid's strengths (ui/shared/officialfit.js gridFit) and the grid (lib/officialgrid.js gridSetId) too.
// `current` names the set the Leaderboard lists first and a grid with no set of its own (and no rows on the board) falls back
// to; it filters nothing. An entry's queued items keep their label prefix whatever its set (official-v1-<slug>-: fresh_prefix).
// ENGINE (Kyle 11-22: "In this new board, engine version DOES count"): `engine` is official-fill.py's regex, matched against
// the battery's queue item launch_cmd + env (LAPTOP_LANE_BIN names the laptop's build), the result's launch_command and its
// build_info; a run it does not match -- or whose engine nothing records -- does not count. Kyle 11-22: "you can build an
// official entry on an older engine" -- each entry sits on the engine version with the most data (official-fill.py).
//
// WHAT COUNTS (computed from the runs table, bench.sqlite, read-only): an entry's attempts are the stored SCORED runs with
// its QUALITY identity -- the filter (model + quant, context, KV type) at a plain L2 / L3 prompt; speed tags (engine
// version, cards) do not matter. Excluded runs and INVALID- batteries never count. The cap is judged at `cap_s` (2 h): a
// run under a shorter cap does not count; under a longer one (3 h), a run that finished within the cap keeps its status
// and a longer one counts as a FAIL at 2 h -- for a SINGLE-BUG problem. A COMPOSITE attempt counts by its own result,
// whatever its wall time (Kyle 2026-11-25: "That cap is more of a sanity-check, not a hard limit. I'm more interested in
// whether they can pass, then looking at how long they took, not grading based on the time limit."): its standard cap is
// 8 h (harness/status.py COMPOSITE_CAP), a composite TIMEOUT under 8 h is CAP_TOO_LOW (excluded, never here), and one AT
// 8 h counts its own cases (at most bugs - 1), so a model that never finishes still fails. Per problem, the EARLIEST `attempts` (3) such runs count, so later repeats picked
// on an outcome cannot be cherry-picked. An entry is COMPLETE once every problem has its attempts; until then it is
// "official in progress (n / problems x attempts)". Every counted attempt is marked LEVERAGED (an earlier run) or FRESH
// (a battery whose dir starts with the entry's `fresh_prefix`), and those started before `harness_change_at` are counted.
// PLAIN ROW ONLY (2026-11-25): a run of another harness (runs.runner not opencode -- or, for a cloud entry, not its own
// `filter.runner`: tau, opencode2) or of a variant row (its
// battery's queue item sets one of PLAIN_ONLY_ENV: task driver, row variant, task file, plugins, another runner) never counts
// -- as official-fill.py. The laptop 27B Q4_K_XL entry's earliest three on multi-clubapp-tewaza9-L3 were a tau run and the
// subagents / taskfile variants; FN IQ3_XXS's included a transcript-ctl variant (Kyle 10-29: its own row).
// THE AGENT'S WINDOW (2026-11-25): the entry's context is the window the AGENT ran with -- the result's recorded
// agent_window.effective_ctx (harness/agent_window.py; lib/models.js files every run under it) -- not only the server's
// n_ctx. A run whose recorded window is outside the entry's n_ctx never counts; one with none recorded (before 10-25) is
// judged by the server's n_ctx as before. FN IQ3_XXS's window128 runs (items 1525 / 1527: CODEBENCH_AGENT_WINDOW=as-asked,
// local-128k on the 262k server; effective_ctx 131072) had held 6 of its earliest-3 slots. The Ornith-style runs the laptop
// entries keep (a 128k window on a 262k server, inside a [131072, 262144] filter) still count.
// COMPOSITES BY BUGS FIXED (2026-11-25; Kyle 11-24: "scored by bugs fixed (member-level pass/fail), not all-or-nothing"): an
// attempt on a composite (task.yaml `members`) is worth bugs fixed / bugs (lib/composites.js attemptBugs: a pass is every
// bug, any other run its own cases at most bugs - 1, no case record 0), whatever its wall time (above). A single-bug problem
// stays pass/fail (1 / 0). The problem's `credit` (the sum over its attempts) and
// `bugs` ({ fixed, of, runs: [[fixed, of], ...] }, counts only) ride on it; `score` = summed credit / (problems x attempts).
// PER-BATTERY OVERRIDES (2026-11-29; Kyle 11-29, of run 4049 -- Inkling 262K upgraded, pw-checkout-always-500@L3, finished at
// 262K just before the Inkling rows moved to 131K: "Actually count it as run 2/3 on the 131k row"): `filter.include_batteries`
// names battery dirs whose runs count for the entry WHATEVER THEIR CONTEXT (the n_ctx filter and the recorded agent window are
// not applied to them; every other check is); `filter.exclude_batteries` names battery dirs whose runs never count for it.
// Exact names only, for a decision about one run; an entry's context filter is never loosened in general. official-fill.py
// CONFIGS carry the same two keys.
// A VARIANT ENTRY (2026-11-27; Kyle 11-27: "let's move all tests and her kit to 1.2 + 4.2"; 11-26: "official rows will get the
// upgraded v1.1 and 4.1 (or 4.2, etc.); we want them the strongest they can be"): `filter.level_suffix` + `filter.variant_env`
// (e.g. "+sysprompt-v1-2+taskdriver-v4.2" + { CODEBENCH_SYSPROMPT: "v1-2", CODEBENCH_TASK_DRIVER: "v4.2" }) make an entry count
// ONLY runs at L2 / L3 + exactly that suffix (what codebench run.py writes for those switches), whose battery's queue item -- when
// it has one -- sets exactly those values; the rest of PLAIN_ONLY_ENV still excludes. Its `row` names a model key of its own
// ("local|<family>|<quant>~sysprompt-v1-2+taskdriver-v4.2|<engine>"), so it is its own entry (never
// pooled with the plain one); since 2026-11-30 the Leaderboard shows the strongest ready entry of a quant in one row. A plain entry is unchanged: it never counts
// such a run. One without both fields, or with a suffix not starting "+", is no entry (never "any prompt").
// FRESH: `fresh_prefix` may be a list (2026-11-27): the official-fill items' prefix and the floor's (floor-<config>-).
// SPEED: only from the FRESH runs' own requests (the leveraged ones span engine versions): logged requests completed
// inside a fresh run's window on the entry's model, by context depth; none yet -> no speed.
// ONE CARD (2026-11-29): an entry whose passes run on two cards (Bonsai pass 1 on the laptop 3060, passes 2-3 on its 4090;
// Inkling the reverse; fresh_prefix lists both) must never pool them -- speed only ever comes from one exact serving config.
// Each fresh run's card: its queue item's CODEBENCH_DEVICES (the physical card: "ROCm1", "LAPTOP3060"), else its result's
// server -- a remote lane ("laptop-3060"), else the devices the server was given (inside a lane that hides the other card that is
// "ROCm0" whichever card it is, so it is the last resort); never a host name (public data). Two spellings of one card
// ("LAPTOP3060", "laptop-3060") are one card. A request counts for a run when the run's own server logged it (csv_run_id
// "log:queue/<item>-<battery>:<line>" or "rec:<battery>:<n>"), or, logged by no run's server, when it fell inside the windows
// of one card's runs only. `speed` is the first prefix's card's figure (else the card with the most requests), named in
// `card` and `config`; `cards` lists every card's own figure.
// The catalog carries the computed board as `officialBoard` (no filters, no paths); ui/shared/curated.js lays it out.
const fs = require('fs');
const path = require('path');

const FILE = process.env.OFFICIAL_BOARD_FILE || path.join(require('./core').ROOT_DIR, 'logs', 'official-board.json');
const STATUSES = new Set(['draft', 'current', 'retired']);
const SET_ID = /^[a-z0-9][a-z0-9_.-]{0,31}$/i;
const str = (v, n = 400) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null);
const strs = (v) => [...new Set((Array.isArray(v) ? v : [v]).filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()))];

/** A parsed file -> { current, sets, entries } with every field checked; null when nothing usable is in it. */
function normalise(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const sets = {};
    for (const [id, s] of Object.entries(raw.sets && typeof raw.sets === 'object' ? raw.sets : {})) {
        if (!SET_ID.test(id) || !s || typeof s !== 'object') continue;
        sets[id] = {
            status: STATUSES.has(s.status) ? s.status : 'draft',
            problems: strs(s.problems),
            attempts: Number.isInteger(s.attempts) && s.attempts > 0 ? s.attempts : 1,
            cap_s: Number.isFinite(s.cap_s) && s.cap_s > 0 ? s.cap_s : 7200,
            harness_change_at: str(s.harness_change_at, 40),
            harness_change: str(s.harness_change),
            note: str(s.note, 2000),
        };
    }
    const current = typeof raw.current === 'string' && sets[raw.current] ? raw.current : null;
    if (current) sets[current].status = 'current';   // the one the pages use is current, whatever the file says
    const entries = [];
    for (const e of Array.isArray(raw.entries) ? raw.entries : []) {
        if (!e || typeof e !== 'object' || !sets[e.set] || !str(e.id, 80) || !str(e.row, 200)) continue;
        const f = e.filter && typeof e.filter === 'object' ? e.filter : {};
        const nctx = Number.isInteger(f.n_ctx) ? f.n_ctx
            : Array.isArray(f.n_ctx) && f.n_ctx.length === 2 && f.n_ctx.every(Number.isInteger) ? [Math.min(...f.n_ctx), Math.max(...f.n_ctx)] : null;
        const engine = str(f.engine, 200);
        if (engine) { try { new RegExp(engine); } catch { continue; } }   // an unreadable engine pattern: no entry (never "any engine")
        const filter = { model_path_like: strs(f.model_path_like), battery_like: strs(f.battery_like), n_ctx: nctx, kv: str(f.kv, 40), engine };
        // per-battery overrides (2026-11-29): exact battery dirs, kept off an entry that has none
        const inc = strs(f.include_batteries).map((x) => x.slice(0, 300)), exc = strs(f.exclude_batteries).map((x) => x.slice(0, 300));
        if (inc.length) filter.include_batteries = inc;
        if (exc.length) filter.exclude_batteries = exc;
        // a variant entry (2026-11-27): both its prompt-level suffix and the env values that make it, or no entry at all
        if (f.level_suffix != null || f.variant_env != null) {
            const suf = str(f.level_suffix, 120);
            const ve = f.variant_env && typeof f.variant_env === 'object' && !Array.isArray(f.variant_env) ? Object.entries(f.variant_env) : [];
            // a declared row variant at a PLAIN prompt (2026-11-30: the Inkling UD-IQ4_XS pilot's plain arm): variant_env alone, CODEBENCH_ROW_VARIANT only --
            // a system prompt or driver still needs its suffix, so no entry ever means "any prompt"
            const rowOnly = !suf && ve.length && ve.every(([k]) => k === 'CODEBENCH_ROW_VARIANT');
            if (!((suf && suf.startsWith('+')) || rowOnly) || !ve.length || ve.some(([k, v]) => !/^[A-Z][A-Z0-9_]*$/.test(k) || typeof v !== 'string' || !v)) continue;
            filter.level_suffix = suf || ''; filter.variant_env = Object.fromEntries(ve);
        }
        // a cloud entry (2026-11-25): its runner and the runner's model id (kept off a local entry's filter, which is unchanged)
        const runner = str(f.runner, 40), runnerModels = strs(f.runner_model_like);
        if (runner) filter.runner = runner;
        if (runnerModels.length) filter.runner_model_like = runnerModels;
        // an entry must name its weights -- or, a cloud entry, its runner and the runner's model id (no weights file)
        if (!filter.model_path_like.length && !(filter.runner && filter.runner_model_like)) continue;
        const fresh = strs(e.fresh_prefix).map((x) => x.slice(0, 200));   // one prefix, or a list (2026-11-27)
        entries.push({ set: e.set, id: str(e.id, 80), label: str(e.label, 200) || str(e.id, 80), row: str(e.row, 200),
            fresh_prefix: fresh[0] || `${e.set}-`, fresh_prefixes: fresh.length ? fresh : [`${e.set}-`], filter, note: str(e.note, 2000) });
    }
    if (!Object.keys(sets).length) return null;
    return { current, sets, entries };
}

let memo = { key: null, value: null };
/** The board definition, or null (no file, unreadable, nothing usable). Re-read only when the file's mtime / size change. */
function load(file = FILE) {
    let st;
    try { st = fs.statSync(file); } catch { return null; }
    const key = `${file}:${st.mtimeMs}:${st.size}`;
    if (memo.key === key) return memo.value;
    let value = null;
    try { value = normalise(JSON.parse(fs.readFileSync(file, 'utf8'))); } catch { value = null; }
    memo = { key, value };
    return value;
}

// B4 released as v4.4 (2026-12-08): the run's prompt parts and the item's env, spelled the candidate's way (one row)
// v4.4b's item set v4.4b: its pre-edge battery (level +taskdriver-v4.4) is the B4 row's run; its own battery's level (+taskdriver-v4.4b) is
// another suffix, so the env alias never lets the final grade into a B4 entry
const ENV_ALIAS = Object.freeze({ CODEBENCH_SYSPROMPT: { 'v1-3b': 'cand-1201b2' }, CODEBENCH_TASK_DRIVER: { 'v4.4': 'cand-1203b4', 'v4.4b': 'cand-1203b4', 'v4.4c': 'cand-1203b4' } });   // v4.4c: its clean pre-edge twin is B4's too
const canonLevel = (lvl) => String(lvl || '').split('+').map((b) => require('./models').PROMPT_BIT_ALIAS[b.trim()] || b).join('+');
const canonEnv = (env) => Object.fromEntries(Object.entries(env || {}).map(([k, v]) => [k, (ENV_ALIAS[k] && ENV_ALIAS[k][v]) || v]));
const median = (xs) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const SPEED_BANDS = [['32k', 24576, 40960], ['8k', 4096, 12288], ['64k', 32768, 98304]];
const SPEED_MIN = 5;
const PLAIN_ONLY_ENV = ['CODEBENCH_TASK_DRIVER', 'CODEBENCH_ROW_VARIANT', 'CODEBENCH_RUNNER', 'CODEBENCH_OC_PLUGINS', 'CODEBENCH_TASK_FILE',
    'CODEBENCH_SYSPROMPT'];   // 11-25: a system-prompt study run (L2+sysprompt-<name>) is never plain -- as official-fill.py
const PLAIN_RUNNERS = new Set([null, '', 'opencode']);
// THE OFFLINE DOCS (2026-11-29; Kyle 11-29: "Yes switch official rows to docs on ... I thought that was ALWAYS how we run our tests, why
// would we ever not have docs enabled?", then "Only failed official attempts..."): every official entry is ONE row with or without them.
// codebench run.py writes the docs mark right after the level (L3+docs, L3+docs+sysprompt-v1-3+taskdriver-v4.3-2), so after an entry's
// own suffix a trailing +docs is dropped. Docs-off passes count as they are; a docs-off fail that is re-run with the docs is voided
// (codebench tools/prompt_void.py -> TASK_INVALID, excluded below). experiment-1 sweeps/official-set-1122/official-fill.py set_level: the same.
const DOCS_MARK = /^(L[23])\+docs(?:-[a-z0-9]+)*$/;
const composites = require('./composites');
/** Does a context value sit inside an entry's n_ctx filter (one value or [lo, hi])? */
const ctxIn = (f, n) => (Array.isArray(f) ? n >= f[0] && n <= f[f.length - 1] : Number(f) === n);
/** A stored result's agent window, as the harness recorded it: effective_ctx, or null. */
function effectiveCtxOf(d) {
    const aw = d && ((d.agent_window && typeof d.agent_window === 'object' && d.agent_window) || (d.manifest && typeof d.manifest.agent_window === 'object' && d.manifest.agent_window));
    const n = aw ? Number(aw.effective_ctx) : NaN;
    return Number.isFinite(n) && n > 0 ? n : null;
}
/** compute()'s readers of stored results, by default the codebench tree through lib/codebench.js (its per-dir cache, warm
 *  inside a catalog build): readResult(result_path) -> the result's data | null; members(task) -> its `members` | null. */
function defaultReaders() {
    const cb = require('./codebench');
    const memo = new Map();
    return { readResult: (rp) => { try { return cb.storedResult(rp, { memo }); } catch { return null; } },
        members: (t) => { try { return cb.compositeMembers().get(t) || null; } catch { return null; } } };
}
/** { followup } of a result a follow-up made a pass, else {}. */
function followupField(data, rd) {
    if (!data || !data.manual_verdict || data.manual_verdict.kind !== 'conditional') return {};
    const f = require('./codebench').followupLeg(data, rd.readResult);
    return f ? { followup: f } : {};
}
/** Does the runs table record the harness (runner)? A table without the column is judged by the queue env alone. */
function hasRunnerColumn(db) {
    try { return db.prepare("SELECT name FROM pragma_table_info('runs')").all().some((c) => c.name === 'runner'); } catch { return false; }
}

/** label -> the queue item's launch_cmd + env_json (what an entry's engine pattern reads), {} when there is no queue table. */
function queueLaunches(db) {
    const out = new Map();
    try { for (const q of db.prepare('SELECT label, launch_cmd, env_json FROM queue_items').all()) out.set(q.label, `${q.launch_cmd || ''} ${q.env_json || ''}`); }
    catch { /* no queue table: only the results' own launch_command */ }
    return require('./models').addPreedgeTwins(out);   // v4.4b's <label>-preedge battery is its item's run (2026-12-08)
}

/** label -> the queue item's parsed env ({} when unreadable); what a variant entry's env values are checked against. */
function queueEnvs(db) {
    const out = new Map();
    try {
        for (const q of db.prepare('SELECT label, env_json FROM queue_items').all()) {
            let env = {}; try { env = JSON.parse(q.env_json || '{}') || {}; } catch { env = {}; }
            out.set(q.label, env);
        }
    } catch { /* no queue table */ }
    return require('./models').addPreedgeTwins(out);   // v4.4b's <label>-preedge battery: its item's env (2026-12-08)
}

/** The runs table's per-attempt columns a `detail` count reads (lib/officialgrid.js), each as itself or NULL when the table
 *  has no such column (an older database, a test fixture). */
const DETAIL_COLS = ['tokens_in', 'tokens_out', 'tool_calls', 'assertions_passed', 'assertions_total'];
function detailColumns(db) {
    let have = new Set();
    try { have = new Set(db.prepare("SELECT name FROM pragma_table_info('runs')").all().map((c) => c.name)); } catch { /* none */ }
    return DETAIL_COLS.map((c) => `${have.has(c) ? c : 'NULL'} AS ${c}`).join(', ');
}
/** The task driver's start choice a stored result records (run.task_driver.state.start_choice.choice: 'single' / 'multi'),
 *  a bare word or null. Nothing else of the driver's state is read: its task titles and reports quote the prompt. */
function driverChoiceOf(d) {
    const td = d && d.run && d.run.task_driver;
    const c = td && td.state && td.state.start_choice && td.state.start_choice.choice;
    return typeof c === 'string' && /^[a-z][a-z0-9_-]{0,23}$/.test(c) ? c : null;
}

/** Batteries of TIMEOUT runs that a later run in `rows` CONTINUES: one attempt, not two -- the continuation's own result stands
 *  (Kyle 2026-11-29: "remove its '8 hour' if the 10 hour is just a continuation of the 8 hour run"). The harness records the
 *  source as continued_from (battery, previous_status) on the continuation's result; only a scored run is in `rows`. */
function extendedTimeouts(rows, rd) {
    const gone = new Set();
    for (const r of rows) {
        if (!/-cont$/.test(String(r.battery))) continue;
        const cf = (rd.readResult(r.result_path) || {}).continued_from;
        if (cf && typeof cf === 'object' && cf.previous_status === 'TIMEOUT' && cf.battery) gone.add(String(cf.battery));
    }
    return gone;
}

/** THE COUNTED ATTEMPTS' BONUS TESTS (2026-11-30, Kyle: the Leaderboard counts bonus tests): each attempt's own +bonus row in the same
 *  battery, at its level -> { '<problem>+bonus': { attempts, passes } } ('T@L3+bonus' at L3). A bonus pass counts even when the main
 *  test failed (Kyle 11-27). Not counted in needed / counted / score: those are the main problems'. */
function bonusOf(db, per) {
    const out = {}, want = new Map();
    for (const [pid, list] of per) for (const a of list) {
        if (!a.battery || !a.task0) continue;
        if (!want.has(a.battery)) want.set(a.battery, []);
        want.get(a.battery).push({ task: a.task0, pid: pid.endsWith('@L3') ? `${pid.slice(0, -3)}@L3+bonus` : `${pid}+bonus` });
    }
    if (!want.size) return out;
    const bats = [...want.keys()], get = new Map();
    for (let i = 0; i < bats.length; i += 400) {
        const part = bats.slice(i, i + 400);
        for (const r of db.prepare(`SELECT battery, task, status FROM runs WHERE excluded = 0 AND task LIKE '%+bonus' AND status IN ('pass', 'pass*', 'fail', 'TIMEOUT') AND battery IN (${part.map(() => '?').join(', ')})`).all(...part))
            get.set(`${r.battery}\u0000${r.task}`, r.status);
    }
    for (const [b, list] of want) for (const x of list) {
        const st = get.get(`${b}\u0000${x.task}+bonus`);
        if (st == null) continue;
        const o = out[x.pid] || (out[x.pid] = { attempts: 0, passes: 0 });
        o.attempts += 1; if (st === 'pass' || st === 'pass*') o.passes += 1;
    }
    return out;
}

/** One entry's counted attempts from the runs table (`db`: a better-sqlite3 handle; `ql`: queueLaunches; `qe`: queueEnvs).
 *  `detail` (2026-11-28, lib/officialgrid.js): every counted attempt also keeps its result file, tokens, assertions and the
 *  task driver's start choice, and the answer carries them per problem as `_per` (never in compute()'s output). */
function countEntry(db, set, e, ql = new Map(), rd = { readResult: () => null, members: () => null }, qe = null, { detail = false } = {}) {
    const where = [], args = [];
    if (e.filter.model_path_like.length) { where.push('(' + e.filter.model_path_like.map(() => 'model_path LIKE ?').join(' OR ') + ')'); args.push(...e.filter.model_path_like); }
    if (e.filter.runner_model_like) { where.push('(' + e.filter.runner_model_like.map(() => 'runner_model LIKE ?').join(' OR ') + ')'); args.push(...e.filter.runner_model_like); }
    // exact battery dirs (2026-11-29, lib/officialgrid.js buildCompare: one cloud model at one effort and scaffold, which no other
    // filter tells apart); never from the board's file (normalise drops it), so a board entry counts as before
    if (Array.isArray(e.filter.batteries)) {
        if (!e.filter.batteries.length) where.push('0');
        else { where.push(`battery IN (${e.filter.batteries.map(() => '?').join(', ')})`); args.push(...e.filter.batteries); }
    }
    if (e.filter.battery_like.length) { where.push('(' + e.filter.battery_like.map(() => 'battery LIKE ?').join(' OR ') + ')'); args.push(...e.filter.battery_like); }
    // the context filter; a battery the entry includes by name (2026-11-29) counts whatever its context
    const inc = new Set(e.filter.include_batteries || []), exc = new Set(e.filter.exclude_batteries || []);
    const orInc = inc.size ? ` OR battery IN (${[...inc].map(() => '?').join(', ')})` : '';
    if (Array.isArray(e.filter.n_ctx)) { where.push(`(n_ctx BETWEEN ? AND ?${orInc})`); args.push(...e.filter.n_ctx, ...inc); }
    else if (e.filter.n_ctx != null) { where.push(`(n_ctx = ?${orInc})`); args.push(e.filter.n_ctx, ...inc); }
    // lc: the result's launch_command + its build_info (official-fill.py reads the same: a stock llama.cpp build is named only in
    // build_info, e.g. b11815)
    const runner = hasRunnerColumn(db) ? 'runner' : 'NULL';
    const rows = db.prepare(`SELECT battery, task, coalesce(prompt_level, 'L2') AS lvl, status, wall_s, timeout_s, started_at,
            coalesce(launch_command, '') || ' ' || coalesce(build_info, '') AS lc, result_path, ${runner} AS runner${detail ? ', ' + detailColumns(db) : ''} FROM runs
        WHERE ${where.join(' AND ')} AND excluded = 0${e.filter.invalid_ok === true ? '' : " AND battery NOT LIKE 'INVALID-%'"} AND task NOT LIKE '%+bonus'
          AND status IN ('pass', 'pass*', 'fail', 'TIMEOUT') ORDER BY started_at, result_path`).all(...args);
    // a row of the grid of any rows (2026-11-30, lib/rowsgrid.js): its own runs at any prompt setup, harness and cap, on any problem.
    // Never from the board's file (normalise drops it), so a board entry counts as before. `invalid_ok` (2026-12-03, lib/experiments.js):
    // an experiment's arm that names INVALID- batteries as its own attempts (a last-step test's runs); code-only too, as `any`
    const any = e.filter.any === true;
    const want = any ? null : new Set(set.problems), cap = set.cap_s;
    // a variant entry (2026-11-27): its suffix after L2 / L3, its own env keys exempt from the plain-row check, its values exact
    // 2026-12-08 (Kyle: "Yes 4.4 and B4 runs count the same."): the released names are the candidate's, in the run's level, the entry's
    // suffix and both envs (lib/models.js PROMPT_BIT_ALIAS / ENV_ALIAS below)
    const suf = canonLevel(e.filter.level_suffix || ''), own = e.filter.variant_env ? canonEnv(e.filter.variant_env) : null;
    const xenv = own ? PLAIN_ONLY_ENV.filter((k) => !Object.prototype.hasOwnProperty.call(own, k)) : PLAIN_ONLY_ENV;
    const envs = own ? (qe || queueEnvs(db)) : null;
    const per = new Map();   // problem -> counted attempts, earliest first
    const gone = extendedTimeouts(rows, rd);
    for (const r of rows) {
        if (gone.has(r.battery)) continue;                                       // extended by a later run: that run is the attempt
        if (exc.has(r.battery)) continue;                                        // a battery the entry excludes by name (2026-11-29)
        let lvl = canonLevel(r.lvl), pid;
        if (any) pid = require('./models').problemId(r.task, lvl);             // the Solve map's problem: the task at its level, whatever the prompt setup
        else {
            if (suf) { if (!lvl.endsWith(suf)) continue; lvl = lvl.slice(0, -suf.length); }   // a variant entry: exactly its prompt
            { const dm = DOCS_MARK.exec(lvl); if (dm) lvl = dm[1]; }           // with or without the offline docs: the same row (11-29)
            if (lvl !== 'L2' && lvl !== 'L3') continue;                        // plain prompts only (+ a variant entry's suffix)
            if (own && envs.has(r.battery) && Object.entries(own).some(([k, v]) => canonEnv(envs.get(r.battery))[k] !== v)) continue;   // another sysprompt / driver
            pid = lvl === 'L2' ? r.task : `${r.task}@L3`;
            if (!want.has(pid)) continue;
            if ((r.timeout_s || 0) < cap - 5) continue;                        // a shorter cap is another protocol
            if (e.filter.runner ? r.runner !== e.filter.runner : !PLAIN_RUNNERS.has(r.runner)) continue;   // another harness (tau, opencode2)
            { const q = ql.get(r.battery) || ''; if (xenv.some((k) => q.includes(`"${k}"`))) continue; }   // a variant row (another than the entry's own)
        }
        if (e.filter.kv) { const m = /--cache-type-k\s+(\S+)/.exec(r.lc); if (!(m && m[1] === e.filter.kv)) continue; }
        if (e.filter.engine && !new RegExp(e.filter.engine).test(`${ql.get(r.battery) || ''} ${r.lc}`)) continue;   // another engine build
        const list = per.get(pid) || []; if (list.length >= set.attempts) continue;
        const mem = rd.members(r.task);
        const data = e.filter.n_ctx != null || mem || detail ? rd.readResult(r.result_path) : null;
        if (e.filter.n_ctx != null && !inc.has(r.battery)) { const eff = effectiveCtxOf(data); if (eff != null && !ctxIn(e.filter.n_ctx, eff)) continue; }   // another agent window
        // a single-bug problem that ran past the cap under a longer one is a fail at the cap; a composite counts by its own
        // result whatever its wall time (Kyle 2026-11-25: the composite cap is a sanity check)
        const late = !mem && (r.timeout_s || 0) > cap + 5 && (r.wall_s || 0) > cap;
        const status = late ? 'fail' : r.status;
        const solved = status === 'pass' || status === 'pass*';
        let bugs = null;
        if (mem) bugs = composites.attemptBugs(status, (data && composites.runBugs(data, mem)) || { of: mem.length, fixed: null });
        const items = mem ? composites.attemptItems(status, mem.length, data ? composites.runFlags(data, mem) : null) : null;   // per bug, by position
        list.push({ task0: r.task, battery: r.battery, started_at: r.started_at, wall_s: r.wall_s, status, at_cap: late, result_path: r.result_path,
            fresh: (e.fresh_prefixes || [e.fresh_prefix]).some((p) => r.battery.startsWith(p)), solved, bugs, items, credit: bugs ? bugs.fixed / bugs.of : (solved ? 1 : 0),
            ...(detail ? { task: r.task, tokens_in: r.tokens_in ?? null, tokens_out: r.tokens_out ?? null, tool_calls: r.tool_calls ?? null,
                assertions: r.assertions_total != null ? { passed: r.assertions_passed ?? 0, total: r.assertions_total } : null,
                choice: driverChoiceOf(data),
                // a conditional pass: its follow-up's leg (lib/codebench.js followupLeg), what its box shows; this attempt's own time and tokens
                // stay (the speed finds its requests by them)
                ...(solved ? followupField(data, rd) : {}) } : {}) });
        per.set(pid, list);
    }
    const all = [...per.values()].flat();
    const needed = set.problems.length * set.attempts;
    const counted = all.length;
    const problems = {};
    for (const pid of set.problems) {
        const l = per.get(pid) || [];
        problems[pid] = { attempts: l.length, passes: l.filter((a) => a.solved).length, fresh: l.filter((a) => a.fresh).length };
        const b = composites.sumBugs(l.map((a) => a.bugs));
        if (b) Object.assign(problems[pid], { credit: l.reduce((s, a) => s + a.credit, 0), bugs: b });
        const bi = b ? composites.sumItems(l.map((a) => a.items)) : null;   // which bugs, by position: the fit's items (officialfit.js, curated.js)
        if (bi) problems[pid].bugItems = bi;
    }
    const bonus = bonusOf(db, per);
    const times = all.map((a) => a.started_at).filter(Boolean).sort();
    const change = set.harness_change_at;
    return {
        set: e.set, id: e.id, label: e.label, row: e.row, needed, counted, complete: counted >= needed,
        problems, bonus,
        // over the set's problems x attempts: an attempt not run yet counts nothing (the score is final only when complete);
        // a composite attempt counts its bugs fixed / bugs
        score: needed ? all.reduce((s, a) => s + a.credit, 0) / needed : null,
        leveraged: all.filter((a) => !a.fresh).length, fresh: all.filter((a) => a.fresh).length,
        atCap: all.filter((a) => a.at_cap).length,
        from: times[0] || null, to: times[times.length - 1] || null,
        predates: change ? all.filter((a) => a.started_at && a.started_at < change).length : null,
        freshBatteries: [...new Set(all.filter((a) => a.fresh).map((a) => a.battery))],
        _fresh: all.filter((a) => a.fresh),
        ...(detail ? { _per: Object.fromEntries(per) } : {}),
    };
}

/** The card a run ran on -> { key, label } (key: the label lowercased, letters and digits only), or null when nothing says.
 *  env: its queue item's env (CODEBENCH_DEVICES, the physical card); data: its result (server.remote.lane, server.devices).
 *  Never the machine's host name (the label can reach the public site). */
function cardOf(env, data) {
    const t = (x) => (typeof x === 'string' && x.trim() ? x.trim() : null);
    const s = data && data.server && typeof data.server === 'object' ? data.server : {};
    const lane = t(s.remote && s.remote.lane), qdev = t(env && env.CODEBENCH_DEVICES), sdev = t(s.devices);
    const key = (x) => x.toLowerCase().replace(/[^a-z0-9]/g, '');
    const id = qdev || lane || sdev;
    if (!id) return null;
    return { key: key(id), label: lane && key(lane) === key(id) ? lane : id };
}
/** Requests -> the first depth band with enough of them: { band, genTps, prefillTps, n }, or null. */
function bandSpeed(reqs) {
    for (const [band, lo, hi] of SPEED_BANDS) {
        const inb = reqs.filter((r) => r.depth_end != null && r.depth_end >= lo && r.depth_end <= hi);
        const gen = inb.filter((r) => r.gen_tps > 0 && (r.gen_tokens || 0) >= 64).map((r) => r.gen_tps);
        if (gen.length < SPEED_MIN) continue;
        const pre = inb.filter((r) => r.prefill_tps > 0 && (r.prompt_tokens || 0) >= 2000).map((r) => r.prefill_tps);
        return { band, genTps: median(gen), prefillTps: median(pre), n: gen.length };
    }
    return null;
}
/** The speed of an entry's FRESH runs, ONE CARD's (see SPEED above): requests on the entry's model inside the runs' windows, by
 *  depth band, per card. rd.readResult names each run's card. -> { band, genTps, prefillTps, n, card, config, cards: [...] } | null */
function freshSpeed(db, e, fresh, rd = defaultReaders(), qe = null) {
    if (!fresh.length || !e.filter.model_path_like.length) return null;   // a cloud entry: no local requests
    const like = '(' + e.filter.model_path_like.map(() => 'model_path LIKE ?').join(' OR ') + ')';
    let hasRunId = false;
    try { hasRunId = db.prepare("SELECT name FROM pragma_table_info('requests')").all().some((c) => c.name === 'csv_run_id'); } catch { hasRunId = false; }
    const q = db.prepare(`SELECT rowid AS rid, ${hasRunId ? 'csv_run_id' : 'NULL'} AS run_id, prompt_tokens, depth_end, gen_tokens, prefill_tps, gen_tps FROM requests
        WHERE completed_at >= ? AND completed_at <= ? AND ${like} AND coalesce(aborted, 0) = 0`);
    // a request's own run, from its server's log name: "log:queue/<item>-<battery>:<line>" or "rec:<battery>:<n>"; null: none
    const ownedBy = (id, battery) => typeof id === 'string' && ((id.startsWith('log:queue/') && id.includes(`-${battery}:`)) || id.startsWith(`rec:${battery}:`));
    const logged = (id) => typeof id === 'string' && (id.startsWith('log:queue/') || id.startsWith('rec:'));
    const prefixes = e.fresh_prefixes || [e.fresh_prefix];
    const envs = qe || queueEnvs(db);
    const byCard = new Map();       // card key -> Map(rid -> request)
    const labels = new Map();       // card key -> its label
    const loose = new Map();        // rid -> { r, cards: Set }   requests no run's server logged
    const firstCards = new Map();   // card key -> how many of the first prefix's runs ran on it
    for (const a of fresh) {
        const t0 = Date.parse(a.started_at); if (!Number.isFinite(t0)) continue;
        let data = null;
        try { data = a.result_path ? rd.readResult(a.result_path) : null; } catch { data = null; }
        const c = cardOf(envs.get(a.battery), data) || { key: 'unknown', label: 'card unknown' };
        const card = c.key;
        if (!labels.has(card) || labels.get(card) === labels.get(card).toUpperCase()) labels.set(card, c.label);   // "laptop-3060" over "LAPTOP3060"
        if (prefixes[0] && a.battery.startsWith(prefixes[0])) firstCards.set(card, (firstCards.get(card) || 0) + 1);
        if (!byCard.has(card)) byCard.set(card, new Map());
        const t1 = new Date(t0 + (Number(a.wall_s) || 0) * 1000 + 60000).toISOString().replace(/\.\d{3}Z$/, 'Z');
        for (const r of q.all(a.started_at, t1, ...e.filter.model_path_like)) {
            if (ownedBy(r.run_id, a.battery)) byCard.get(card).set(r.rid, r);
            else if (!logged(r.run_id)) { if (!loose.has(r.rid)) loose.set(r.rid, { r, cards: new Set() }); loose.get(r.rid).cards.add(card); }
            // logged by another run's server: that run's, never this card's
        }
    }
    for (const { r, cards } of loose.values()) if (cards.size === 1) byCard.get([...cards][0]).set(r.rid, r);   // seen by one card's runs only
    const cards = [];
    for (const [key, reqs] of byCard) { const sp = bandSpeed([...reqs.values()]); if (sp) cards.push({ key, card: labels.get(key), ...sp }); }
    if (!cards.length) return null;
    cards.sort((x, y) => (y.n - x.n) || (x.card < y.card ? -1 : 1));
    const first = [...firstCards].sort((x, y) => y[1] - x[1])[0];
    const pick = (first && cards.find((c) => c.key === first[0])) || cards[0];
    const strip = ({ key: _k, ...c }) => c;
    return { band: pick.band, genTps: pick.genTps, prefillTps: pick.prefillTps, n: pick.n, card: pick.card, config: `${e.label} -- its ${e.set} runs on ${pick.card}`,
        cards: [pick, ...cards.filter((c) => c !== pick)].map(strip) };
}

/** The board definition + the runs table -> the catalog's `officialBoard` (no filters, no paths). */
function compute(board, db, readers = null) {
    if (!board) return null;
    const out = { current: board.current, sets: {}, entries: [] };
    for (const [id, s] of Object.entries(board.sets)) out.sets[id] = { status: s.status, problems: s.problems.slice(), attempts: s.attempts, cap_s: s.cap_s,
        harness_change_at: s.harness_change_at, harness_change: s.harness_change, note: s.note };
    const ql = queueLaunches(db);
    const qe = board.entries.some((e) => e.filter.variant_env) ? queueEnvs(db) : null;
    const rd = { ...defaultReaders(), ...(readers || {}) };
    let qeAll = null;   // every queue item's env, for the speed's cards (read once, when a fresh run needs it)
    for (const e of board.entries) {
        const set = board.sets[e.set];
        let c;
        try { c = countEntry(db, set, e, ql, rd, qe); } catch (err) { out.entries.push({ set: e.set, id: e.id, label: e.label, row: e.row, error: String(err && err.message || err) }); continue; }
        let speed = null;
        try { speed = freshSpeed(db, e, c._fresh, rd, qe || (qeAll = qeAll || queueEnvs(db))); } catch { speed = null; }
        delete c._fresh;
        out.entries.push({ ...c, speed });
    }
    return out;
}

/** The catalog with `officialBoard` set when there is a board; unchanged otherwise. `db`: a handle, else bench.sqlite read-only. */
function attach(catalog, file = FILE, db = null) {
    if (!catalog || typeof catalog !== 'object') return catalog;
    const b = load(file);
    if (!b) return catalog;
    let own = null;
    try {
        if (!db) { const Database = require('better-sqlite3'); own = new Database(require('./core').lib('db').DB_PATH, { readonly: true, fileMustExist: true }); }
        catalog.officialBoard = compute(b, db || own);
    } catch (err) {
        catalog.officialBoard = { current: b.current, sets: {}, entries: [], error: String(err && err.message || err) };
    } finally { if (own) try { own.close(); } catch { /* closed */ } }
    return catalog;
}

module.exports = { load, attach, compute, normalise, FILE, effectiveCtxOf, countEntry, queueLaunches, queueEnvs, defaultReaders, driverChoiceOf };
