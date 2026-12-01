'use strict';
// THE OFFICIAL GRID (2026-11-28). Kyle 11-28: "Give me a small website ... that is a table with these eight rows as rows and
// the tests as columns, with each box holding time tokens, result, with a click bringing up details on the run. Have it
// automatically kept up to date. Have estimated strength numbers and confidence numbers by the row header on the left."
//
// WHICH ROWS: a small file beside the official board, logs/official-grid.json (OFFICIAL_GRID_FILE overrides; never in the
// public repo): { "set": "official-v1", "title": "...", "note": "...", "rows": [ { "entry": "<board entry id>", "model": "<plain
// name>", "detail": "<engine, context, KV ...>", "arm": "upgraded" | "plain", "armLabel": "<what the arm is>" } ] }. The rows
// are shown in the file's order. The board's entries themselves (logs/official-board.json) are only read. The grid's set
// (gridSetId, 2026-11-29: the board can hold several official sets): its `set`, else the one its rows' entries are on, else current.
//
// WHAT A CELL HOLDS: the entry's COUNTED attempts on that problem, exactly the ones lib/officialboard.js counts (countEntry with
// `detail`: the earliest `attempts` scored runs of its config at its prompt, a single-bug problem's cap judged at 2 h), each with
// its status, credit (a composite: bugs fixed / bugs), wall time, tokens in / out, the hidden tests' assertion COUNTS, when it
// started, fresh or leveraged, and the task driver's start choice where its result records one. No test names, case titles,
// task text or driver state beyond that one word: the board reads the stored result for those numbers only.
//
// STRENGTH: computed by the caller (ui/shared/officialfit.js gridStrengths: the Leaderboard's own fit with each grid entry as a
// group of its own, complete or not) and passed in; this file stays synchronous and pure but for the database it reads.
//
// WHAT A COLUMN IS WORTH (Kyle 11-29: "The problem columns should show what percent of the strength score they are worth."):
// each problem carries its points of the strength's 100 from the rows' own fit (`points`, ui/shared/officialfit.js gridFit: the
// fit's difficulty weight, the same for every row), and the set its total -- under 100, as the strength is over the whole corpus.
//
// COLUMN ORDER, LIVE (Kyle 11-29: "the columns order should switch dynamically when their calculated information density
// updates"): the problems' live ranking, highest information per minute first -- sweeps/official-set-1122/info-per-minute-
// latest.json (ORDER_FILE; $OFFICIAL_ORDER_FILE overrides), which the watch-info-order watcher rewrites after every scored run and
// the lanes' queues follow: { ranking: [{ problem, rank, info_per_min }] }. A problem it lacks goes last, by name. Read again
// when its mtime / size change (loadOrder), and part of the signature, so the route rebuilds the grid when it is rewritten;
// the public site gets the order in the grid JSON. Each problem carries infoPerMin / infoRank; set.order says which order it is.
// No readable ranking: the completion order below (set.order 'completed').
// COMPLETION ORDER (Kyle 11-29: "Columns should be ordered as tests completed from left to right."; the order until the live
// ranking, now its fallback): a problem with a counted
// attempt sits at the time its FIRST counted attempt finished (started + wall, over every row), earliest at the left; the
// problems with none follow -- one running now first, then the queue's plan order (a problem's earliest place among the
// pending items of any lane, so the next to run are nearest), then the rest by level and name.
// RUNNING (Kyle 11-29: "the currently running tasks should also be indicated"): a RUNNING queue item whose battery (label)
// starts with one of an entry's fresh prefixes marks its current task's problem (its task + CODEBENCH_PROMPT_LEVEL) on that
// row: { since, lane, dir }. A several-task item's current task is its first with no result file yet (as /api/models/running).
// The public site gets no queue state: it reads the live API's running batteries in the page (ui/official/grid.js) by the
// rows' `prefixes`.
// LIVE TOKENS (Kyle 11-29: "token counts should update live on running problems"): a running box also carries tokens in / out,
// tool calls and legs so far -- its earlier legs (priorLegs, summed here as a finished chain is) + the live leg (liveGrid, per
// request, over lib/livetokens.js). The public site's running batteries carry the same numbers (lib/lanes.js -> live.json).
//
// CONTINUED ATTEMPTS (2026-11-29): an attempt that ran in legs (a stop-now + CODEBENCH_CONTINUE_FROM continuation, battery
// <b>-cont, <b>-cont-cont ...) is counted from its LAST leg, whose wall time already runs over the whole chain; its tokens and
// tool calls were each leg's own, so the box sums them over every leg (continuationLegs: the item's CODEBENCH_CONTINUE_FROM,
// else the label less its "-cont", as the compaction watcher walks a chain). `legs` says how many.
//
// NON-LOCAL ROWS, FOR COMPARISON (Kyle 11-29: "add a toggle, off by default, to inject non-local rows into this for comparison"):
// buildCompare(), served apart (GET /api/official-grid/compare, asked only when the toggle is on), so the grid itself never carries
// them. One row per cloud model x effort, as the Leaderboard's cloud configs (a scaffold or advisor variant is left out there and
// here), with attempts on at least COMPARE_MIN of the grid's problems; its runs are exactly the batteries the catalog files under
// that model key (effort and scaffold are part of it), counted by the board's own rules (countEntry). They are not official runs:
// they are whatever was run on these problems, from several dates and harness versions (the row's `detail` says which).
//
// PUBLIC: publicGrid() keeps a whitelist of fields (no battery dirs, result files or the entry's lab label; the driver's choice
// stays in the lab, as no public page shows it); the public site's server.js then passes it through lib/publicdata.js too.
const fs = require('fs');
const path = require('path');
const OB = require('./officialboard');

const FILE = process.env.OFFICIAL_GRID_FILE || path.join(require('./core').ROOT_DIR, 'logs', 'official-grid.json');
const ORDER_FILE = process.env.OFFICIAL_ORDER_FILE || path.join(require('./core').ROOT_DIR, 'sweeps', 'official-set-1122', 'info-per-minute-latest.json');
const str = (v, n = 200) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null);
const ARMS = new Set(['upgraded', 'plain']);

/** A parsed grid file -> { set, title, note, rows: [{ entry, model, detail, arm, armLabel }] }, or null when nothing usable. */
function normaliseConfig(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const rows = [];
    const seen = new Set();
    for (const r of Array.isArray(raw.rows) ? raw.rows : []) {
        const entry = r && str(r.entry, 80);
        if (!entry || seen.has(entry)) continue;
        seen.add(entry);
        rows.push({ entry, model: str(r.model) || entry, detail: str(r.detail, 300), arm: ARMS.has(r.arm) ? r.arm : null, armLabel: str(r.armLabel, 200) });
    }
    if (!rows.length) return null;
    return { set: str(raw.set, 32), title: str(raw.title) || 'Official runs', note: str(raw.note, 2000), rows };
}

let memo = { key: null, value: null };
/** The grid file, or null (none, unreadable, no rows). Re-read only when its mtime / size change. */
function loadConfig(file = FILE) {
    let st;
    try { st = fs.statSync(file); } catch { return null; }
    const key = `${file}:${st.mtimeMs}:${st.size}`;
    if (memo.key === key) return memo.value;
    let value = null;
    try { value = normaliseConfig(JSON.parse(fs.readFileSync(file, 'utf8'))); } catch { value = null; }
    memo = { key, value };
    return value;
}

/** A parsed ranking file -> Map problem id -> { rank, infoPerMin } (ranked by `rank`, else by info_per_min, highest first), or
 *  null when it ranks nothing. */
function normaliseOrder(raw) {
    const list = raw && Array.isArray(raw.ranking) ? raw.ranking : null;
    if (!list) return null;
    const rows = list.filter((r) => r && typeof r.problem === 'string' && r.problem)
        .map((r) => ({ id: r.problem, rank: Number.isFinite(Number(r.rank)) && r.rank != null ? Number(r.rank) : null,
            infoPerMin: Number.isFinite(Number(r.info_per_min)) && r.info_per_min != null ? Number(r.info_per_min) : null }));
    rows.sort((a, b) => ((a.rank ?? Infinity) - (b.rank ?? Infinity)) || ((b.infoPerMin ?? -Infinity) - (a.infoPerMin ?? -Infinity)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const out = new Map();
    rows.forEach((r, i) => { if (!out.has(r.id)) out.set(r.id, { rank: r.rank ?? i + 1, infoPerMin: r.infoPerMin }); });
    return out.size ? out : null;
}
let orderMemo = { key: null, value: null };
/** The live ranking (ORDER_FILE), or null (none, unreadable, empty). Re-read only when its mtime / size change. */
function loadOrder(file = ORDER_FILE) {
    let st;
    try { st = fs.statSync(file); } catch { return null; }
    const key = `${file}:${st.mtimeMs}:${st.size}`;
    if (orderMemo.key === key) return orderMemo.value;
    let value = null;
    try { value = normaliseOrder(JSON.parse(fs.readFileSync(file, 'utf8'))); } catch { value = null; }
    orderMemo = { key, value };
    return value;
}
/** The grid's columns by the live ranking: ranked problems by rank, the rest after them by name. */
function infoOrder(problems, order) {
    const byName = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    const ranked = problems.filter((p) => order.has(p.id)).sort((a, b) => (order.get(a.id).rank - order.get(b.id).rank) || byName(a, b));
    return [...ranked, ...problems.filter((p) => !order.has(p.id)).sort(byName)];
}

/** A set's problem id -> { id, task, level }: `T` is the L2 prompt, `T@L3` the L3 one (`T@L2+seq` a sequential run's, 2026-11-30: a
 *  grid of any rows; a set has none). */
function problemOf(pid) {
    const m = /^(.*)@(L\d+(?:\+seq)?)$/.exec(pid);
    return m ? { id: pid, task: m[1], level: m[2] } : { id: pid, task: pid, level: 'L2' };
}
/** The set's problems in the grid's column order: L2 then L3, by task id within a level; composites marked (`bugs`). */
function orderProblems(problems, members = () => null) {
    const lvl = (l) => Number(String(l).slice(1)) || 0;
    return problems.map((pid) => {
        const p = problemOf(pid);
        let mem = null;
        try { mem = members(p.task); } catch { mem = null; }
        return { ...p, composite: Array.isArray(mem) && mem.length ? mem.length : null };
    }).sort((a, b) => (lvl(a.level) - lvl(b.level)) || (a.task < b.task ? -1 : a.task > b.task ? 1 : 0));
}

/** The queue's view of a grid: running items and the plan order of pending ones, matched to rows by fresh prefix.
 *  entries: [{ id, prefixes }]; want: Set of the set's problem ids. -> { running: Map entry id -> { pid: { since, lane, dir } },
 *  plan: Map pid -> its earliest place among the pending items of its lane (0 = next) }. No queue table: nothing. */
function queueState(db, entries, want, { exists = (f) => fs.existsSync(f) } = {}) {
    const running = new Map(), plan = new Map();
    let items = [];
    try {
        items = db.prepare(`SELECT id, lane, position, status, label, tasks_json, env_json, started_at, result_dir FROM queue_items
            WHERE status IN ('running', 'pending') AND kind = 'run' ORDER BY lane, position, id`).all();
    } catch { return { running, plan }; }
    const rank = new Map();   // lane -> pending items seen so far
    for (const q of items) {
        const label = String(q.label || '');
        const rows = entries.filter((e) => e.prefixes.some((p) => p && label.startsWith(p)));
        let place = null;
        if (q.status === 'pending') { place = rank.get(q.lane) || 0; rank.set(q.lane, place + 1); }
        if (!rows.length) continue;
        let tasks = [], env = {};
        try { tasks = JSON.parse(q.tasks_json || '[]') || []; } catch { tasks = []; }
        try { env = JSON.parse(q.env_json || '{}') || {}; } catch { env = {}; }
        const lvl = /^L(\d+)/.exec(String(env.CODEBENCH_PROMPT_LEVEL || 'L2'));
        const level = lvl ? `L${lvl[1]}` : 'L2';
        const pidOf = (t) => (level === 'L2' ? t : `${t}@${level}`);
        if (q.status === 'running') {
            const current = tasks.length > 1 && q.result_dir ? tasks.find((t) => !exists(path.join(q.result_dir, `${t}.json`))) : tasks[0];
            const pid = current ? pidOf(current) : null;
            if (!pid || !want.has(pid)) continue;
            for (const e of rows) {
                if (!running.has(e.id)) running.set(e.id, {});
                // task / result_dir: where its live counts are read (liveGrid); the lab's own, never served
                running.get(e.id)[pid] = { since: q.started_at || null, lane: q.lane || null, dir: label, task: current, result_dir: q.result_dir || null };
            }
        } else {
            for (const t of tasks) { const pid = pidOf(t); if (want.has(pid) && !(plan.get(pid) <= place)) plan.set(pid, place); }
        }
    }
    return { running, plan };
}

/** The grid's columns: problems with a counted attempt by when the first one finished (earliest first), then the rest -- one
 *  running now first, then by plan place, then in orderProblems' order. firstDone: pid -> ms; running: Set; plan: Map. */
function completionOrder(problems, firstDone, running, plan) {
    const base = new Map(problems.map((p, i) => [p.id, i]));
    const done = problems.filter((p) => firstDone.has(p.id)).sort((a, b) => (firstDone.get(a.id) - firstDone.get(b.id)) || (base.get(a.id) - base.get(b.id)));
    const rest = problems.filter((p) => !firstDone.has(p.id)).sort((a, b) => (Number(running.has(b.id)) - Number(running.has(a.id)))
        || ((plan.has(a.id) ? plan.get(a.id) : Infinity) - (plan.has(b.id) ? plan.get(b.id) : Infinity)) || (base.get(a.id) - base.get(b.id)));
    return [...done, ...rest];
}

/** battery dir -> the catalog model key its runs are filed under (lib/models.js `batteries`), for a link to the model's page. */
function batteryModels(catalog) {
    const out = new Map();
    for (const m of (catalog && catalog.models) || []) for (const b of m.batteries || []) if (b && b.dir && !out.has(b.dir)) out.set(b.dir, m.key);
    return out;
}

/** The legs of an attempt, last first: its battery, then each one it continued (the queue item's CODEBENCH_CONTINUE_FROM, else
 *  the label less a trailing "-cont"), at most 8 deep, no battery twice. qe: lib/officialboard.js queueEnvs (label -> env). */
function continuationLegs(battery, qe = new Map()) {
    const legs = [battery];
    for (let b = battery, i = 0; i < 8; i++) {
        const env = qe.get(b) || {};
        const prev = typeof env.CODEBENCH_CONTINUE_FROM === 'string' && env.CODEBENCH_CONTINUE_FROM.trim() ? env.CODEBENCH_CONTINUE_FROM.trim().replace(/\/+$/, '').split('/').pop()
            : /-cont$/.test(b) ? b.slice(0, -'-cont'.length) : null;
        if (!prev || legs.includes(prev)) break;
        legs.push(prev); b = prev;
    }
    return legs;
}
/** An attempt's tokens and tool calls summed over its legs (the runs rows of the same task in each leg's battery); null fields
 *  stay null only when no leg recorded them. -> { legs, tokens_in, tokens_out, tool_calls } */
function chainTotals(db, a, qe) {
    const legs = continuationLegs(a.battery, qe);
    if (legs.length < 2) return { legs: 1, tokens_in: a.tokens_in ?? null, tokens_out: a.tokens_out ?? null, tool_calls: a.tool_calls ?? null };
    let rows = [];
    try {
        const cols = new Set(db.prepare("SELECT name FROM pragma_table_info('runs')").all().map((c) => c.name));
        const col = (c) => (cols.has(c) ? c : 'NULL');
        rows = db.prepare(`SELECT battery, ${col('tokens_in')} AS tin, ${col('tokens_out')} AS tout, ${col('tool_calls')} AS tc FROM runs
            WHERE task = ? AND battery IN (${legs.slice(1).map(() => '?').join(', ')})`).all(a.task, ...legs.slice(1));
    } catch { rows = []; }
    const sum = (own, key) => { const xs = [own, ...rows.map((r) => r[key])].filter((x) => x != null); return xs.length ? xs.reduce((t, x) => t + Number(x), 0) : null; };
    return { legs: 1 + new Set(rows.map((r) => r.battery)).size, tokens_in: sum(a.tokens_in, 'tin'), tokens_out: sum(a.tokens_out, 'tout'), tool_calls: sum(a.tool_calls, 'tc') };
}

/** A running leg's EARLIER legs, as chainTotals sums a finished chain (the runs rows of `task` in each leg before `battery`):
 *  { legs (this one included), tokens_in, tokens_out, tool_calls } -- null fields when no earlier leg recorded them (a first leg). */
function priorLegs(db, battery, task, qe = new Map()) {
    return chainTotals(db, { battery, task, tokens_in: null, tokens_out: null, tool_calls: null }, qe);
}

/**
 * LIVE TOKENS ON A RUNNING BOX (2026-11-29, Kyle: "token counts should update live on running problems"). The grid with each
 * running box's tokens in / out, tool calls and legs so far: its earlier legs (`prior`, from buildGrid) + the live leg's counts
 * (lib/livetokens.js taskTotals over its log dir, read incrementally), under the finished box's definitions. A copy: the kept
 * grid is never changed. The box loses the lab's internals (`task`, `result_dir`, `prior`) here; a leg with nothing counted yet
 * (setup) is a plain running box.  taskDir(run) -> the leg's log dir (<result dir>/<task>).
 */
function liveGrid(g, { taskDir, cache } = {}) {
    if (!g || !Array.isArray(g.rows)) return g;
    const LT = require('./livetokens');
    const rows = g.rows.map((r) => {
        if (!r || !r.running || !Object.keys(r.running).length) return r;
        const running = {};
        for (const [pid, run] of Object.entries(r.running)) {
            const { task, result_dir: _rd, prior, ...box } = run;
            let live = null;
            try { const d = task && taskDir ? taskDir(run) : null; live = d ? LT.taskTotals(d, cache ? { cache } : {}) : null; } catch { live = null; }
            const t = LT.combine(prior, live);
            running[pid] = t ? { ...box, ...t } : box;
        }
        return { ...r, running };
    });
    return { ...g, rows };
}

const round = (x, d = 1) => (x == null || !Number.isFinite(Number(x)) ? null : Math.round(Number(x) * 10 ** d) / 10 ** d);
/** One counted attempt (countEntry `detail`) -> the grid's record of it. n: its place among the problem's attempts (1-based). */
function attemptRecord(a, n, modelOf, totals = null) {
    const t = totals || { legs: 1, tokens_in: a.tokens_in ?? null, tokens_out: a.tokens_out ?? null, tool_calls: a.tool_calls ?? null };
    // a conditional pass (2026-12-01): the follow-up's hidden tests and time (the chain's already), its tokens and tool calls added; drawn as any pass
    const f = a.followup || {}, plus = (x, y) => (x == null ? y ?? null : y == null ? x : x + y);
    const tests = f.assertions && Number.isFinite(Number(f.assertions.total)) ? f.assertions : a.assertions;
    return {
        n, status: a.status, solved: !!a.solved, credit: round(a.credit, 4),
        bugs: a.bugs && a.bugs.of ? { fixed: a.bugs.fixed ?? null, of: a.bugs.of } : null,
        wall_s: round(f.wall_s ?? a.wall_s), tokens_in: plus(t.tokens_in, f.tokens_in), tokens_out: plus(t.tokens_out, f.tokens_out), tool_calls: plus(t.tool_calls, f.tool_calls), legs: t.legs,
        assertions: tests && Number.isFinite(Number(tests.total)) ? { passed: Number(tests.passed) || 0, total: Number(tests.total) } : null,
        started_at: a.started_at || null, fresh: !!a.fresh, at_cap: !!a.at_cap, choice: a.choice || null,
        dir: a.battery, file: a.result_path ? path.basename(a.result_path, '.json') : null, modelKey: modelOf.get(a.battery) || null,
    };
}

/** An entry's counted attempts (countEntry's `detail` answer) -> its row's cells and tallies. onAttempt(problem id, attempt): each. */
function rowCells(c, problems, db, qe, modelOf, onAttempt = null) {
    const out = { cells: {}, passes: 0, credit: 0, problemsRun: 0, problemsPassed: 0 };
    for (const p of problems) {
        const list = (c._per && c._per[p.id]) || [];
        if (!list.length) continue;
        if (onAttempt) for (const a of list) onAttempt(p.id, a);
        out.cells[p.id] = list.map((a, i) => attemptRecord(a, i + 1, modelOf, chainTotals(db, a, qe)));
        out.problemsRun += 1;
        if (list.some((a) => a.solved)) out.problemsPassed += 1;
        out.passes += list.filter((a) => a.solved).length;
        out.credit += list.reduce((s, a) => s + (a.credit || 0), 0);
    }
    return out;
}

const COMPARE_MIN = 10;   // problems of the set a cloud model needs to be a comparison row
/** The catalog's cloud models a comparison row may stand for: [{ key, family, effort, runner, runnerModel, batteries: [dir] }].
 *  A scaffold or advisor variant ("/solo+advisor:...", any scaffold but solo) is left out, as on the Leaderboard. */
function compareModels(catalog) {
    const out = [];
    for (const m of (catalog && catalog.models) || []) {
        if (!m || m.provider !== 'cloud') continue;
        const mm = /^cloud:[^:]+:([^@/~]+)(?:@([^/~]+))?(\/[^~]*)?$/.exec(String(m.key));
        if (!mm || (mm[3] && mm[3] !== '/solo')) continue;
        const batteries = [...new Set((m.batteries || []).filter((b) => b && b.dir && !b.invalid).map((b) => b.dir))];
        const cfgs = (m.configs || []).slice().sort((a, b) => Object.keys((b && b.tasks) || {}).length - Object.keys((a && a.tasks) || {}).length);
        const c = cfgs[0] || {};
        if (!batteries.length || !c.runner) continue;
        out.push({ key: m.key, family: m.family || mm[1], effort: mm[2] || (m.efforts || [])[0] || null, runner: c.runner, runnerModel: c.runnerModel || null, batteries });
    }
    return out;
}
/** The harness versions a set of batteries' runs recorded, oldest run first ([] when the table has no such column). */
function harnessVersions(db, batteries) {
    try {
        return [...new Set(db.prepare(`SELECT runner_version AS v, min(started_at) AS at FROM runs WHERE runner_version IS NOT NULL AND battery IN (${batteries.map(() => '?').join(', ')})
            GROUP BY runner_version ORDER BY at`).all(...batteries).map((r) => String(r.v).replace(/\s*\(.*\)\s*$/, '')))];   // "2.1.299 (Claude Code)" is 2.1.299
    } catch { return []; }
}
/**
 * The comparison rows: { v, set, min, rows: [a grid row + { compare: true, effort, modelKey }], hidden (cloud models with some
 * attempts but fewer than `min` problems) }, strongest first. fit([{ id, modelKey, problems }]) -> { id: strength record } (the
 * route: ui/shared/officialfit.js gridFit's `extra`), optional. The other arguments: buildGrid's.
 */
function buildCompare({ board, db, cfg, readers = null, catalog = null, fit = null, min = COMPARE_MIN, now = Date.now() }) {
    if (!board || !cfg) return null;
    const setId = gridSetId(board, cfg);
    const set = setId ? board.sets[setId] : null;
    if (!set) return null;
    const rd = { ...OB.defaultReaders(), ...(readers || {}) };
    const ql = OB.queueLaunches(db), qe = OB.queueEnvs(db), modelOf = batteryModels(catalog);
    const problems = orderProblems(set.problems, rd.members);
    const rows = [], toFit = [];
    let hidden = 0;
    for (const m of compareModels(catalog)) {
        const e = { set: setId, id: m.key, label: m.family, row: m.key, fresh_prefix: null, fresh_prefixes: [],
            filter: { model_path_like: [], battery_like: [], batteries: m.batteries, n_ctx: null, kv: null, engine: null, runner: m.runner } };
        const c = OB.countEntry(db, set, e, ql, rd, qe, { detail: true });
        const t = rowCells(c, problems, db, qe, modelOf);
        if (t.problemsRun < min) { if (t.problemsRun) hidden += 1; continue; }
        const used = [...new Set(Object.values(t.cells).flat().map((a) => a.dir))];
        const vers = harnessVersions(db, used);
        const detail = [`cloud, through ${m.runner === 'claude' ? 'Claude Code' : m.runner}${vers.length ? ` ${vers.length > 1 ? `${vers[0]} to ${vers[vers.length - 1]} (${vers.length} versions)` : vers[0]}` : ''}`,
            m.runnerModel ? `model id ${m.runnerModel}` : null, m.effort ? `${m.effort} effort` : null, 'stock prompt'].filter(Boolean).join(', ');
        rows.push({ entry: m.key, compare: true, model: m.family, effort: m.effort, detail, arm: null, armLabel: null, modelKey: m.key, counted: c.counted, needed: null,
            passes: t.passes, credit: round(t.credit, 3), problemsRun: t.problemsRun, problemsPassed: t.problemsPassed, from: c.from, to: c.to, strength: null, cells: t.cells });
        toFit.push({ id: m.key, modelKey: m.key, problems: c.problems });
    }
    const strengths = (fit && toFit.length && fit(toFit)) || {};
    for (const r of rows) r.strength = strengths[r.entry] ? { ...strengths[r.entry], source: 'compare' } : null;
    const s = (r) => (r.strength && Number.isFinite(r.strength.strength) ? r.strength.strength : -1);
    rows.sort((a, b) => (s(b) - s(a)) || (b.problemsRun - a.problemsRun) || (a.entry < b.entry ? -1 : 1));
    return { v: 1, set: setId, min, rows, hidden, generatedAt: now };
}

/**
 * The grid: { v, title, note, set: { id, attempts, cap_s, problems: [{ id, task, level, composite, firstDone }] (completionOrder) },
 * rows: [...], generatedAt }. A row: { entry, model, detail, arm, armLabel, label (the board's own label), counted, needed,
 * complete, credit, passes, problemsRun, problemsPassed, strength (strengths[entry] | null), cells: { <problem id>: [attempt, ...] },
 * running: { <problem id>: { since, lane } }, prefixes (its fresh prefixes) }, or { entry, model, ..., error } when the board has
 * no such entry (or it is on another set).
 *   board      lib/officialboard.js load()        db       a better-sqlite3 handle on bench.sqlite (read-only is enough)
 *   cfg        loadConfig()                       readers  { readResult, members } (default: the codebench tree's)
 *   catalog    the catalog the page links into (model keys by battery dir), optional
 *   strengths  { <entry id>: ui/shared/officialfit.js gridStrengths()'s record }, optional
 */
function buildGrid({ board, db, cfg, readers = null, catalog = null, strengths = null, points = null, held = null, pointsId = (id) => id, order = undefined, now = Date.now() }) {
    if (!board || !cfg) return null;
    const setId = gridSetId(board, cfg);
    const set = setId ? board.sets[setId] : null;
    if (!set) return null;
    const rd = { ...OB.defaultReaders(), ...(readers || {}) };
    const ql = OB.queueLaunches(db);
    const qe = OB.queueEnvs(db);
    const modelOf = batteryModels(catalog);
    const byLevel = orderProblems(set.problems, rd.members);
    const want = new Set(set.problems);
    const onBoard = cfg.rows.map((rc) => board.entries.find((x) => x.id === rc.entry && x.set === setId)).filter(Boolean);
    const qs = queueState(db, onBoard.map((e) => ({ id: e.id, prefixes: e.fresh_prefixes || [e.fresh_prefix] })), want);
    const firstDone = new Map();
    const rows = cfg.rows.map((rc) => {
        const head = { entry: rc.entry, model: rc.model, detail: rc.detail, arm: rc.arm, armLabel: rc.armLabel };
        const e = board.entries.find((x) => x.id === rc.entry);
        if (!e || e.set !== setId) return { ...head, error: e ? `entry ${rc.entry} is on set ${e.set}, not ${setId}` : `no board entry ${rc.entry}` };
        let c;
        try { c = OB.countEntry(db, set, e, ql, rd, qe, { detail: true }); } catch (err) { return { ...head, label: e.label, error: String((err && err.message) || err) }; }
        const { cells, passes, credit, problemsRun, problemsPassed } = rowCells(c, byLevel, db, qe, modelOf, (pid, a) => {
            const t = Date.parse(a.started_at) + (Number(a.wall_s) || 0) * 1000;
            if (Number.isFinite(t) && !(firstDone.get(pid) <= t)) firstDone.set(pid, t);
        });
        // a running box's earlier legs (a -cont leg's): summed now, as their rows do not change while it runs; liveGrid adds the live leg
        const running = {};
        for (const [pid, run] of Object.entries(qs.running.get(e.id) || {})) running[pid] = { ...run, prior: priorLegs(db, run.dir, run.task, qe) };
        return { ...head, label: e.label, counted: c.counted, needed: c.needed, complete: c.complete, passes, credit: round(credit, 3),
            problemsRun, problemsPassed, from: c.from, to: c.to, strength: (strengths && strengths[rc.entry]) || null, cells,
            running, prefixes: (e.fresh_prefixes || [e.fresh_prefix]).slice() };
    });
    const runningAny = new Set(rows.flatMap((r) => Object.keys(r.running || {})));
    // what each column is worth (Kyle 11-29): its points of the strength's 100 in the rows' fit (officialfit gridFit), a held level
    // problem 0, one the fit never saw null; the set's total is how much of the 100 its problems carry (the rest: the corpus's others)
    // pointsId: a board id -> the id the fit knows it by (the public site fits the SCRUBBED catalog, whose ids lib/publicdata.js
    // scrubString rewrote: "localhost" -> "host"; the lab: the same id)
    const heldSet = new Set(held || []);
    const fid = (pid) => { try { return pointsId(pid); } catch { return pid; } };
    const ptsOf = (pid) => { const k = fid(pid); return points && Object.prototype.hasOwnProperty.call(points, k) && Number.isFinite(Number(points[k])) ? round(points[k], 3) : null; };
    const rank = order === undefined ? loadOrder() : order;   // the live ranking (null: none readable)
    const problems = (rank ? infoOrder(byLevel, rank) : completionOrder(byLevel, firstDone, runningAny, qs.plan))
        .map((p) => ({ ...p, firstDone: firstDone.has(p.id) ? new Date(firstDone.get(p.id)).toISOString() : null, points: ptsOf(p.id), held: heldSet.has(fid(p.id)),
            infoPerMin: rank && rank.has(p.id) && rank.get(p.id).infoPerMin != null ? round(rank.get(p.id).infoPerMin, 6) : null,
            infoRank: rank && rank.has(p.id) ? rank.get(p.id).rank : null }));
    const setPoints = points ? round(set.problems.reduce((sum, pid) => sum + (Number(points[fid(pid)]) || 0), 0), 2) : null;
    return { v: 1, title: cfg.title, note: cfg.note, set: { id: setId, attempts: set.attempts, cap_s: set.cap_s, points: setPoints, order: rank ? 'info' : 'completed', problems },
        rows, generatedAt: now, catalogAt: (catalog && catalog.generatedAt) || null };
}

// what the public site may show of an attempt and of a row (a whitelist: a field added later stays in the lab)
const PUBLIC_ATTEMPT = ['n', 'status', 'solved', 'credit', 'bugs', 'wall_s', 'tokens_in', 'tokens_out', 'tool_calls', 'legs', 'assertions', 'started_at', 'fresh', 'at_cap', 'modelKey'];
const PUBLIC_ROW = ['entry', 'model', 'detail', 'arm', 'armLabel', 'counted', 'needed', 'complete', 'passes', 'credit', 'problemsRun', 'problemsPassed', 'from', 'to', 'strength', 'error',
    'prefixes'];   // the rows' battery-name prefixes: the page matches the live API's running batteries by them (no queue state here)
const pickKeys = (o, keys) => Object.fromEntries(keys.filter((k) => o && o[k] !== undefined).map((k) => [k, o[k]]));
/** The grid as the public site serves it: rows and attempts by whitelist (no battery dirs, result files, the board's lab label
 *  or the driver's choice), the entry id replaced by the row's place (r1 ...). Then lib/publicdata.js as every payload. */
function publicGrid(g) {
    if (!g) return null;
    return {
        v: g.v, title: g.title, note: g.note, generatedAt: g.generatedAt,   // not catalogAt: a stamp would move the static build's content hash
        set: { id: g.set.id, attempts: g.set.attempts, cap_s: g.set.cap_s, points: g.set.points ?? null, order: g.set.order || null,
            problems: g.set.problems.map((p) => pickKeys(p, ['id', 'task', 'level', 'composite', 'firstDone', 'points', 'held', 'infoPerMin', 'infoRank'])) },
        rows: g.rows.map((r, i) => ({
            ...pickKeys(r, PUBLIC_ROW), entry: `r${i + 1}`,
            cells: Object.fromEntries(Object.entries(r.cells || {}).map(([pid, list]) => [pid, list.map((a) => pickKeys(a, PUBLIC_ATTEMPT))])),
        })),
    };
}

/** THE GRID'S SET (2026-11-29: several official sets -- official-v1.1 for the 8 official rows, official-v1 for the rest): the
 *  file's own `set` when the board has it; else the one set its rows' entries are on; else the board's current set (null: none).
 *  The columns are that set's problems, and a row whose entry is on another set is an error (never judged on a set not its own). */
function gridSetId(board, cfg) {
    if (!board || !cfg) return null;
    if (cfg.set && board.sets[cfg.set]) return cfg.set;
    const on = [...new Set(cfg.rows.map((rc) => board.entries.find((x) => x.id === rc.entry)).filter(Boolean).map((e) => e.set))];
    if (on.length === 1 && board.sets[on[0]]) return on[0];
    return board.current && board.sets[board.current] ? board.current : null;
}

/** The ids gridStrengths() fits: the rows whose entry is on the board. */
const entryIds = (cfg) => (cfg ? cfg.rows.map((r) => r.entry) : []);

/** The board + grid file + a database handle (bench.sqlite read-only when none) -> buildGrid(); null with no grid file. */
function compute({ board = OB.load(), cfg = loadConfig(), db = null, readers = null, catalog = null, strengths = null, points = null, held = null, pointsId = undefined } = {}) {
    if (!board || !cfg) return null;
    let own = null;
    try {
        if (!db) { const Database = require('better-sqlite3'); own = new Database(require('./core').lib('db').DB_PATH, { readonly: true, fileMustExist: true }); }
        return buildGrid({ board, db: db || own, cfg, readers, catalog, strengths, points, held, ...(pointsId ? { pointsId } : {}) });
    } finally { if (own) try { own.close(); } catch { /* closed */ } }
}

/** What a grid is a function of, cheaply: the board and grid files, the live ranking, the runs table's size and last index, the catalog. */
function signature({ db, boardFile = OB.FILE, file = FILE, orderFile = ORDER_FILE, catalogTag = '' }) {
    const mt = (f) => { try { const s = fs.statSync(f); return `${s.mtimeMs}:${s.size}`; } catch { return '-'; } };
    let runs = '-', queue = '-';
    try { const r = db.prepare('SELECT count(*) AS n, max(indexed_at) AS at FROM runs').get(); runs = `${r.n}:${r.at}`; } catch { /* no table */ }
    try {   // the running items and the plan (a pending item's place or status moved)
        const q = db.prepare("SELECT count(*) AS n, max(updated_at) AS at, group_concat(CASE WHEN status = 'running' THEN id END) AS ids FROM queue_items WHERE status IN ('running', 'pending')").get();
        queue = `${q.n}:${q.at}:${q.ids}`;
    } catch { /* no table */ }
    return [mt(boardFile), mt(file), mt(orderFile), runs, queue, catalogTag].join('|');
}

module.exports = { loadConfig, normaliseConfig, buildGrid, rowCells, buildCompare, compareModels, COMPARE_MIN, gridSetId, publicGrid, compute, signature, orderProblems, completionOrder, queueState, continuationLegs, chainTotals, priorLegs, liveGrid,
    loadOrder, normaliseOrder, infoOrder, problemOf, batteryModels, entryIds, FILE, ORDER_FILE, PUBLIC_ATTEMPT, PUBLIC_ROW };
