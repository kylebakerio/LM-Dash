'use strict';
// THE OFFICIAL GRID (2026-11-28). Kyle 11-28: "Give me a small website ... that is a table with these eight rows as rows and
// the tests as columns, with each box holding time tokens, result, with a click bringing up details on the run. Have it
// automatically kept up to date. Have estimated strength numbers and confidence numbers by the row header on the left."
//
// WHICH ROWS: a small file beside the official board, logs/official-grid.json (OFFICIAL_GRID_FILE overrides; never in the
// public repo): { "set": "official-v1", "title": "...", "note": "...", "rows": [ { "entry": "<board entry id>", "model": "<plain
// name>", "detail": "<engine, context, KV ...>", "arm": "upgraded" | "plain", "armLabel": "<what the arm is>" } ] }. The rows
// are shown in the file's order. The board's entries themselves (logs/official-board.json) are only read.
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
// PUBLIC: publicGrid() keeps a whitelist of fields (no battery dirs, result files or the entry's lab label; the driver's choice
// stays in the lab, as no public page shows it); the public site's server.js then passes it through lib/publicdata.js too.
const fs = require('fs');
const path = require('path');
const OB = require('./officialboard');

const FILE = process.env.OFFICIAL_GRID_FILE || path.join(require('./core').ROOT_DIR, 'logs', 'official-grid.json');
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

/** A set's problem id -> { id, task, level }: `T` is the L2 prompt, `T@L3` the L3 one. */
function problemOf(pid) {
    const m = /^(.*)@(L\d+)$/.exec(pid);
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

/** battery dir -> the catalog model key its runs are filed under (lib/models.js `batteries`), for a link to the model's page. */
function batteryModels(catalog) {
    const out = new Map();
    for (const m of (catalog && catalog.models) || []) for (const b of m.batteries || []) if (b && b.dir && !out.has(b.dir)) out.set(b.dir, m.key);
    return out;
}

const round = (x, d = 1) => (x == null || !Number.isFinite(Number(x)) ? null : Math.round(Number(x) * 10 ** d) / 10 ** d);
/** One counted attempt (countEntry `detail`) -> the grid's record of it. n: its place among the problem's attempts (1-based). */
function attemptRecord(a, n, modelOf) {
    return {
        n, status: a.status, solved: !!a.solved, credit: round(a.credit, 4),
        bugs: a.bugs && a.bugs.of ? { fixed: a.bugs.fixed ?? null, of: a.bugs.of } : null,
        wall_s: round(a.wall_s), tokens_in: a.tokens_in ?? null, tokens_out: a.tokens_out ?? null,
        assertions: a.assertions && Number.isFinite(Number(a.assertions.total)) ? { passed: Number(a.assertions.passed) || 0, total: Number(a.assertions.total) } : null,
        started_at: a.started_at || null, fresh: !!a.fresh, at_cap: !!a.at_cap, choice: a.choice || null,
        dir: a.battery, file: a.result_path ? path.basename(a.result_path, '.json') : null, modelKey: modelOf.get(a.battery) || null,
    };
}

/**
 * The grid: { v, title, note, set: { id, attempts, cap_s, problems: [{ id, task, level, composite }] }, rows: [...], generatedAt }.
 * A row: { entry, model, detail, arm, armLabel, label (the board's own label), counted, needed, complete, credit, passes,
 * problemsRun, problemsPassed, strength (strengths[entry] | null), cells: { <problem id>: [attempt, ...] } }, or { entry, model,
 * ..., error } when the board has no such entry (or it is on another set).
 *   board      lib/officialboard.js load()        db       a better-sqlite3 handle on bench.sqlite (read-only is enough)
 *   cfg        loadConfig()                       readers  { readResult, members } (default: the codebench tree's)
 *   catalog    the catalog the page links into (model keys by battery dir), optional
 *   strengths  { <entry id>: ui/shared/officialfit.js gridStrengths()'s record }, optional
 */
function buildGrid({ board, db, cfg, readers = null, catalog = null, strengths = null, now = Date.now() }) {
    if (!board || !cfg) return null;
    const setId = cfg.set && board.sets[cfg.set] ? cfg.set : board.current;
    const set = setId ? board.sets[setId] : null;
    if (!set) return null;
    const rd = { ...OB.defaultReaders(), ...(readers || {}) };
    const ql = OB.queueLaunches(db);
    const qe = OB.queueEnvs(db);
    const modelOf = batteryModels(catalog);
    const problems = orderProblems(set.problems, rd.members);
    const rows = cfg.rows.map((rc) => {
        const head = { entry: rc.entry, model: rc.model, detail: rc.detail, arm: rc.arm, armLabel: rc.armLabel };
        const e = board.entries.find((x) => x.id === rc.entry);
        if (!e || e.set !== setId) return { ...head, error: e ? `entry ${rc.entry} is on set ${e.set}, not ${setId}` : `no board entry ${rc.entry}` };
        let c;
        try { c = OB.countEntry(db, set, e, ql, rd, qe, { detail: true }); } catch (err) { return { ...head, label: e.label, error: String((err && err.message) || err) }; }
        const cells = {};
        let passes = 0, credit = 0, problemsRun = 0, problemsPassed = 0;
        for (const p of problems) {
            const list = (c._per && c._per[p.id]) || [];
            if (!list.length) continue;
            cells[p.id] = list.map((a, i) => attemptRecord(a, i + 1, modelOf));
            problemsRun += 1;
            if (list.some((a) => a.solved)) problemsPassed += 1;
            passes += list.filter((a) => a.solved).length;
            credit += list.reduce((s, a) => s + (a.credit || 0), 0);
        }
        return { ...head, label: e.label, counted: c.counted, needed: c.needed, complete: c.complete, passes, credit: round(credit, 3),
            problemsRun, problemsPassed, from: c.from, to: c.to, strength: (strengths && strengths[rc.entry]) || null, cells };
    });
    return { v: 1, title: cfg.title, note: cfg.note, set: { id: setId, attempts: set.attempts, cap_s: set.cap_s, problems },
        rows, generatedAt: now, catalogAt: (catalog && catalog.generatedAt) || null };
}

// what the public site may show of an attempt and of a row (a whitelist: a field added later stays in the lab)
const PUBLIC_ATTEMPT = ['n', 'status', 'solved', 'credit', 'bugs', 'wall_s', 'tokens_in', 'tokens_out', 'assertions', 'started_at', 'fresh', 'at_cap', 'modelKey'];
const PUBLIC_ROW = ['entry', 'model', 'detail', 'arm', 'armLabel', 'counted', 'needed', 'complete', 'passes', 'credit', 'problemsRun', 'problemsPassed', 'from', 'to', 'strength', 'error'];
const pickKeys = (o, keys) => Object.fromEntries(keys.filter((k) => o && o[k] !== undefined).map((k) => [k, o[k]]));
/** The grid as the public site serves it: rows and attempts by whitelist (no battery dirs, result files, the board's lab label
 *  or the driver's choice), the entry id replaced by the row's place (r1 ...). Then lib/publicdata.js as every payload. */
function publicGrid(g) {
    if (!g) return null;
    return {
        v: g.v, title: g.title, note: g.note, generatedAt: g.generatedAt,   // not catalogAt: a stamp would move the static build's content hash
        set: { id: g.set.id, attempts: g.set.attempts, cap_s: g.set.cap_s, problems: g.set.problems.map((p) => pickKeys(p, ['id', 'task', 'level', 'composite'])) },
        rows: g.rows.map((r, i) => ({
            ...pickKeys(r, PUBLIC_ROW), entry: `r${i + 1}`,
            cells: Object.fromEntries(Object.entries(r.cells || {}).map(([pid, list]) => [pid, list.map((a) => pickKeys(a, PUBLIC_ATTEMPT))])),
        })),
    };
}

/** The ids gridStrengths() fits: the rows whose entry is on the board. */
const entryIds = (cfg) => (cfg ? cfg.rows.map((r) => r.entry) : []);

/** The board + grid file + a database handle (bench.sqlite read-only when none) -> buildGrid(); null with no grid file. */
function compute({ board = OB.load(), cfg = loadConfig(), db = null, readers = null, catalog = null, strengths = null } = {}) {
    if (!board || !cfg) return null;
    let own = null;
    try {
        if (!db) { const Database = require('better-sqlite3'); own = new Database(require('./core').lib('db').DB_PATH, { readonly: true, fileMustExist: true }); }
        return buildGrid({ board, db: db || own, cfg, readers, catalog, strengths });
    } finally { if (own) try { own.close(); } catch { /* closed */ } }
}

/** What a grid is a function of, cheaply: the board and grid files, the runs table's size and last index, the catalog. */
function signature({ db, boardFile = OB.FILE, file = FILE, catalogTag = '' }) {
    const mt = (f) => { try { const s = fs.statSync(f); return `${s.mtimeMs}:${s.size}`; } catch { return '-'; } };
    let runs = '-';
    try { const r = db.prepare('SELECT count(*) AS n, max(indexed_at) AS at FROM runs').get(); runs = `${r.n}:${r.at}`; } catch { /* no table */ }
    return [mt(boardFile), mt(file), runs, catalogTag].join('|');
}

module.exports = { loadConfig, normaliseConfig, buildGrid, publicGrid, compute, signature, orderProblems, problemOf, batteryModels, entryIds, FILE,
    PUBLIC_ATTEMPT, PUBLIC_ROW };
