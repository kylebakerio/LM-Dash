'use strict';
// THE GRID OF ANY ROWS (2026-11-30). Kyle 11-30: "I am thinking this might be the best way to look at the leaderboard and solve map
// in a 'detailed' view? Perhaps a few rows can be selected from the solve map to generate this view with whatever rows are
// desired, like our 'comparison' mode? Maybe a button from comparison mode offers to open the selected rows in this view?"
//
// DETAILED (2026-11-30, Kyle: "the best way to look at the leaderboard and solve map in a 'detailed' view"): a Leaderboard row is a row
// here too, as `lb:<its fit key>` (ui/shared/curated.js): `lb:official|<board entry id>` is the entry's own counted attempts, exactly
// the official grid's, and `lb:config|...` the chosen config's batteries; both read the strength and range the Leaderboard shows.
// The official grid itself is this view's preset "official" (GET /api/rows-grid?preset=official, routes/official.js): its own answer.
//
// WHICH ROWS: a Solve map row = a catalog group under the page's facets. Its id is the one the compare page takes: a model's key
// or its weights key (the row that pools every config of its weights), or a config group's key (leaderboard.js groupConfigs: JSON
// [["weights", w], ["<facet>", value], ...]), which says its own grouping. The ids are looked up in the catalog the server holds
// and name battery dirs only there: nothing the client sends is ever a dir, a path or part of a query. At most ROWS_MAX rows; a
// row the current data does not have (an old link) keeps its place and says so.
//
// WHAT A CELL HOLDS: the official grid's own rules (lib/officialboard.js countEntry, `any`): the row's earliest ATTEMPTS scored
// runs on the problem, oldest first, INVALID batteries and +bonus tests left out, a single-bug problem's cap judged at 2 h,
// a composite by its bugs, a TIMEOUT a later run continues counted as one attempt -- but at ANY prompt setup, harness and cap,
// as these are the row's own runs and not one official protocol. The battery is the unit: a row's runs are its config's
// batteries (the catalog's dirs), and one battery sits in one row.
// Columns: every problem any of the rows has a run on (active, not diagnostic), or only the official set's (`officialOnly`), in
// the official grid's column order (lib/officialgrid.js infoOrder, its fallback). Strength: the row's own in the Solve map's fit
// (leaderboard.js fitFor on the same facets), with its range as the map shows it; its boxes are its earliest runs per problem, so
// the fit has usually seen more. Points: each problem's share of that same fit's 100.
//
// NOT ON THE SERVER'S THREAD (2026-11-30: Kyle had 40-55 s freezes, and one fit of the whole catalog plus the counting of hundreds
// of results is over a second of it): answer() runs on the catalog's worker thread (lib/catalogworker.js, `ask: 'rows-grid'`), with
// the catalog that thread holds -- parsed there from the very bytes the server serves, once per ETag, so its fits are kept too.
// answerVia() builds here only when that thread fails, letting the rest of the dashboard in between two rows. What stays on the
// server's thread: reading the query, the signature (readQuery, signature), the kept answers and the ETag (routes/official.js).
const OB = require('./officialboard');
const OG = require('./officialgrid');

const ROWS_MAX = 12;
const ID_MAX = 4000;        // an id's length: the longest config key of the 11-30 catalog is 558
const ROWS_KEEPS = 3;       // facet groupings per answer: each one is a fit of the whole catalog
const ATTEMPTS = 3;         // attempts a box shows when no official set says (the board's set does)

/** The ids a request names -> { ids } (no repeat, in order) or { error }. */
function parseIds(raw) {
    const list = Array.isArray(raw) ? raw : [];
    const ids = [];
    for (const x of list) {
        if (typeof x !== 'string') return { error: 'an unreadable row id' };
        const s = x.trim();
        if (!s) continue;
        if (s.length > ID_MAX) return { error: 'a row id is too long' };
        if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(s)) return { error: 'an unreadable row id' };
        if (!ids.includes(s)) ids.push(s);
    }
    if (!ids.length) return { error: 'name a row: rows=<id of a Solve map row> (one or more)' };
    if (ids.length > ROWS_MAX) return { error: `at most ${ROWS_MAX} rows (${ids.length} given)` };
    return { ids };
}

/** A config group's key -> { keep } (the facets it is grouped by), or null when it is not one. */
function keepOfKey(id, L) {
    if (!id.startsWith('[')) return null;
    let k = null;
    try { k = JSON.parse(id); } catch { return null; }
    const known = new Set([...L.FACETS.map((f) => f.id), L.FILE_FACET]);
    if (!Array.isArray(k) || k.length < 1 || k.length > known.size + 1) return null;
    if (!k.every((p) => Array.isArray(p) && p.length === 2 && typeof p[0] === 'string') || k[0][0] !== 'weights') return null;
    const keep = k.slice(1).map((p) => p[0]);
    return new Set(keep).size === keep.length && keep.every((f) => known.has(f)) ? { keep } : null;
}

/** A fit record (leaderboard.js difficultyAdjusted / its model row, the bootstrap applied) -> a grid row's strength, or null. */
function strengthOf(a) {
    if (!a || !Number.isFinite(a.strength) || !Number.isFinite(a.lo) || !Number.isFinite(a.hi)) return null;
    const p = a.range && a.range.source === 'bootstrap' && a.range.parts;
    const from = (x) => (x === 'bootstrap' ? 'refits' : 'fit');
    return { strength: a.strength, lo: (a.loAnalytic ?? a.lo) * 100, hi: (a.hiAnalytic ?? a.hi) * 100, loW: a.lo * 100, hiW: a.hi * 100, widen: 1,
        rangeFrom: p ? { lo: from(p.lo), hi: from(p.hi) } : { lo: 'fit', hi: 'fit' }, coverage: a.coverage ?? null, n: a.n ?? null, source: 'row' };
}

/**
 * Row ids -> { rows } or { error } (more groupings than ROWS_KEEPS). Each row: { id, kind: 'config' | 'pooled' | 'unknown', model
 * (its name), detail, dirs (battery dirs), configs, modelKey, keep, strength, fitKey, error }. L: the leaderboard module (ui/shared/
 * leaderboard.js); view: the page's row switches (overviewView); keep: the page's facets, a pooled row's grouping.
 */
function resolveRows(ids, catalog, L, { view = null, keep = null, C = null, board = null } = {}) {
    const v = view || L.overviewView({ store: { getItem: () => null } });
    const cat = L.overviewCatalog(catalog, v);
    const fits = new Map();
    const fitOf = (k) => {
        const key = JSON.stringify(k);
        if (!fits.has(key)) fits.set(key, L.fitFor(cat.models, k, L.FACET_DEFAULTS.full));
        return fits.get(key);
    };
    const pageKeep = keep && keep.length ? keep : L.FACET_DEFAULTS.quality;
    // the groupings first: they are limited before any fit runs (a Leaderboard row has its own fit, not these)
    const keys = ids.map((id) => (isLb(id) ? null : keepOfKey(id, L))), wanted = new Set(ids.map((id, i) => (isLb(id) ? null : JSON.stringify(keys[i] ? keys[i].keep : pageKeep))).filter(Boolean));
    if (wanted.size > ROWS_KEEPS) return { error: `at most ${ROWS_KEEPS} facet groupings in one grid (${wanted.size} given)` };
    const weights = L.weightsOf;
    const none = (id, error) => ({ id, kind: 'unknown', model: id.length > 60 ? `${id.slice(0, 57)}…` : id, detail: null, dirs: [], configs: 0, modelKey: null, keep: null, strength: null, fitKey: null, error });
    const rows = ids.map((id, i) => {
        if (isLb(id)) return lbRow(id, catalog, { C, board }) || none(id, 'not a row of the current data');
        const key = keys[i];
        if (key) {
            const fit = fitOf(key.keep), g = fit.qAll.find((x) => x.key === id);
            if (!g) return none(id, 'not a row of the current data');
            return { id, kind: 'config', model: g.m.display, detail: L.configText(g.m, g.c, false), dirs: [...new Set(g.dirs)], configs: 1, modelKey: g.m.key, keep: key.keep, strength: strengthOf(fit.adj.get(g.key)), fitKey: g.key };
        }
        const m = (cat.models || []).find((x) => x.key === id) || (cat.models || []).find((x) => x.key === L.overviewRowKey(cat, id));
        const w = m ? weights(m) : id;
        const fit = fitOf(pageKeep), list = fit.qAll.filter((g) => weights(g.m) === w);
        if (!list.length) return none(id, 'not a row of the current data');
        const rep = list.slice().sort((x, y) => (y.q.attempted - x.q.attempted))[0];
        const n = list.length;
        return { id, kind: 'pooled', model: rep.m.display, detail: n > 1 ? `every config pooled (${n} configs)` : 'its one config', dirs: [...new Set(list.flatMap((g) => g.dirs))], configs: n, modelKey: rep.m.key, keep: pageKeep,
            strength: strengthOf(fit.adj.models && fit.adj.models.get(w)), fitKey: w };
    });
    // only Leaderboard rows: the columns' points are the Leaderboard fit's
    const lb = lbMemo.get(catalog), lbAdj = lb && C && rows.some((r) => isLb(r.id) && !r.error) ? C.curatedPick(lb.P).adj : null;
    return { rows, fits: [...fits.values()], lbAdj, view: v };
}

const isLb = (id) => id.startsWith('lb:');
const lbMemo = new WeakMap();   // catalog -> { P (curatedPrepare), byKey (fit key -> Leaderboard row, its superseded row too) }
/** A Leaderboard row (ui/shared/curated.js) as a grid row, or null when the board has none of that key. */
function lbRow(id, catalog, { C, board }) {
    if (!C) return null;
    const key = id.slice(3);
    let m = lbMemo.get(catalog);
    if (!m) {
        const P = C.curatedPrepare(catalog), byKey = new Map();
        for (const r of C.curatedBoard(catalog).rows) { byKey.set(r.fitKey, r); if (r.superseded && !byKey.has(r.superseded.fitKey)) byKey.set(r.superseded.fitKey, r.superseded); }
        m = { P, byKey };
        lbMemo.set(catalog, m);
    }
    const row = m.byKey.get(key);
    if (!row) return null;
    const strength = Number.isFinite(row.strength) ? { strength: row.strength, lo: row.postLo ?? row.lo, hi: row.postHi ?? row.hi, loW: row.lo, hiW: row.hi, widen: 1,
        rangeFrom: row.rangeFrom || { lo: 'fit', hi: 'fit' }, coverage: row.coverage ?? null, n: row.problems ?? null, source: key.startsWith('official|') ? 'leaderboard' : 'leaderboard-row' } : null;
    const head = { id, model: row.label, detail: (row.config && row.config.label) || null, modelKey: row.modelKey || null, keep: null, fitKey: key, strength };
    if (key.startsWith('official|')) {
        const e = board && board.entries.find((x) => x.id === key.slice('official|'.length));
        return e && board.sets[e.set] ? { ...head, kind: 'official', entryDef: e, dirs: [], configs: 1 } : null;
    }
    for (const r of m.P.rows.values()) for (const g of r.configs.values()) if (g.fitKey === key) return { ...head, kind: 'config', dirs: [...new Set(g.entries.flatMap((x) => x.c.dirs || []))], configs: 1 };
    return null;
}

/** The columns a fit can score: the active problems of the corpus, its diagnostics and retired tasks out. -> (problem id) => bool */
function problemFilter(catalog, L) {
    const active = new Set((catalog && catalog.allTaskIds) || []), diag = new Set((catalog && catalog.diagnosticTaskIds) || []);
    return (pid) => { const p = L.problemOf(pid); return !p.bonus && active.has(p.base) && !diag.has(p.base) && !diag.has(pid); };
}

/** The official set whose problems "official set only" means: the official grid's (lib/officialgrid.js gridSetId), or null. */
function officialSetOf(board, cfg) {
    const id = board ? OG.gridSetId(board, cfg || { rows: [] }) : null;
    return id && board.sets[id] ? { id, set: board.sets[id] } : null;
}

const roundTo = (x, d) => (x == null || !Number.isFinite(Number(x)) ? null : Math.round(Number(x) * 10 ** d) / 10 ** d);

/** What every row is counted by: the official set (its cap and attempts per problem), the readers, the queue's envs. */
function rowsContext({ board = null, cfg = null, db, readers = null }) {
    const off = officialSetOf(board, cfg);
    return { off, board, attempts: (off && off.set.attempts) || ATTEMPTS, cap: (off && off.set.cap_s) || 7200, rd: { ...OB.defaultReaders(), ...(readers || {}) }, qe: OB.queueEnvs(db), ql: OB.queueLaunches(db) };
}
/** One row's counted attempts (the slow part: it reads the composites' results), or null for an unknown row. */
function countRow(db, r, cx) {
    if (r.entryDef) return OB.countEntry(db, cx.board.sets[r.entryDef.set], r.entryDef, cx.ql, cx.rd, cx.qe, { detail: true });   // an official entry's own counting, as the official grid's
    if (r.error || !r.dirs.length) return null;
    return OB.countEntry(db, { problems: [], attempts: cx.attempts, cap_s: cx.cap },
        { id: r.id, fresh_prefixes: [], fresh_prefix: null, filter: { model_path_like: [], battery_like: [], batteries: r.dirs, n_ctx: null, kv: null, engine: null, any: true } }, new Map(), cx.rd, cx.qe, { detail: true });
}
/**
 * The grid of `rows` (resolveRows' records): { v, kind: 'rows', title, set: { id, attempts, cap_s, points, order, problems }, rows,
 * officialSet: { id, problems } | null, scope: 'all' | 'official', generatedAt, catalogAt }. The rows and cells are the official
 * grid's shape (lib/officialgrid.js), each row `free` (no attempts needed, no board entry). officialOnly: the columns are the
 * official set's (the tallies too).  points / held: the fit's (Map / Set by problem id).  order: undefined = the live ranking.
 * cx, counted (rowsContext, countRow per row): the route counts the rows one at a time, letting the server breathe between them.
 */
function buildRowsGrid({ board = null, cfg = null, db, rows, readers = null, catalog = null, points = null, held = null, order = undefined, officialOnly = false, keepProblem = null, now = Date.now(), cx = null, counted = null }) {
    cx = cx || rowsContext({ board, cfg, db, readers });
    const { off, attempts, cap, rd, qe } = cx;
    const modelOf = OG.batteryModels(catalog);
    const scope = officialOnly && off ? 'official' : 'all', inSet = new Set(off ? off.set.problems : []);
    const mine = new Set(rows.flatMap((r) => (r.entryDef && board && board.sets[r.entryDef.set] ? board.sets[r.entryDef.set].problems : [])));   // an official entry's own set keeps its columns
    const want = (pid) => (!keepProblem || keepProblem(pid) || mine.has(pid)) && (scope !== 'official' || inSet.has(pid));
    counted = counted || rows.map((r) => countRow(db, r, cx));
    const firstDone = new Map(), ids = new Set();
    for (const c of counted) if (c) for (const [pid, list] of Object.entries(c._per)) if (want(pid)) {
        ids.add(pid);
        for (const a of list) { const t = Date.parse(a.started_at) + (Number(a.wall_s) || 0) * 1000; if (Number.isFinite(t) && !(firstDone.get(pid) <= t)) firstDone.set(pid, t); }
    }
    if (scope === 'official') for (const pid of off.set.problems) ids.add(pid);   // the official columns are the set's, run or not
    const byLevel = OG.orderProblems([...ids], rd.members);
    const rank = order === undefined ? OG.loadOrder() : order;
    const ordered = rank ? OG.infoOrder(byLevel, rank) : OG.completionOrder(byLevel, firstDone, new Set(), new Map());
    const problems = ordered.map((p) => ({ ...p, firstDone: firstDone.has(p.id) ? new Date(firstDone.get(p.id)).toISOString() : null,
        points: points && points.has(p.id) ? roundTo(points.get(p.id), 3) : null, held: !!(held && held.has(p.id)),
        infoPerMin: rank && rank.has(p.id) && rank.get(p.id).infoPerMin != null ? roundTo(rank.get(p.id).infoPerMin, 6) : null, infoRank: rank && rank.has(p.id) ? rank.get(p.id).rank : null }));
    const setPoints = points ? roundTo(problems.reduce((sum, p) => sum + (p.points || 0), 0), 2) : null;
    const out = rows.map((r, i) => {
        const head = { entry: r.id, model: r.model, detail: r.detail || null, arm: null, armLabel: null, free: true, modelKey: r.modelKey || null, configs: r.configs || 0, kind: r.kind || null, ...(r.entryDef ? { official: { label: r.entryDef.label, set: r.entryDef.set } } : {}) };
        if (!counted[i]) return { ...head, error: r.error || 'no runs of this row in the current data', strength: null, cells: {} };
        const t = OG.rowCells(counted[i], problems, db, qe, modelOf);
        const all = Object.values(t.cells).flat();
        const times = all.map((a) => a.started_at).filter(Boolean).sort();
        return { ...head, counted: all.length, needed: null, passes: t.passes, credit: roundTo(t.credit, 3), problemsRun: t.problemsRun, problemsPassed: t.problemsPassed,
            from: times[0] || null, to: times[times.length - 1] || null, strength: r.strength || null, cells: t.cells, running: {} };
    });
    return { v: 1, kind: 'rows', title: `Selected rows (${rows.length})`, note: null,
        set: { id: 'rows', attempts, cap_s: cap, points: setPoints, order: rank ? 'info' : 'completed', problems },
        rows: out, officialSet: off ? { id: off.id, problems: off.set.problems.length } : null, scope, generatedAt: now, catalogAt: (catalog && catalog.generatedAt) || null };
}

/** What an answer is a function of, cheaply: the board and grid files, the live ranking, the runs table, the catalog (not the queue). */
function signature({ db, catalogTag = '' }) {
    const fs = require('fs');
    const mt = (f) => { try { const s = fs.statSync(f); return `${s.mtimeMs}:${s.size}`; } catch { return '-'; } };
    let runs = '-';
    try { const r = db.prepare('SELECT count(*) AS n, max(indexed_at) AS at FROM runs').get(); runs = `${r.n}:${r.at}`; } catch { /* no table */ }
    return [mt(OB.FILE), mt(OG.FILE), mt(OG.ORDER_FILE), runs, catalogTag].join('|');
}

/** The words of a request: URLSearchParams -> { ask: { ids, scope, keep, view } } or { error }. `keep` is checked against the page's facets by
 *  answer(), which knows them. */
function readQuery(sp) {
    const p = parseIds(sp.getAll('rows'));
    if (p.error) return p;
    const scope = sp.get('scope') || 'all';
    if (!['all', 'official'].includes(scope)) return { error: 'scope is all or official' };
    let keep = null;
    if (sp.get('keep')) {
        keep = [...new Set(sp.get('keep').split(',').map((x) => x.trim()).filter(Boolean))];
        if (!keep.length || keep.length > 24 || keep.some((f) => !/^[A-Za-z][A-Za-z0-9_-]{0,30}$/.test(f))) return { error: 'keep names an unknown facet' };
    }
    const pick = (name, words) => { const v = sp.get(name); return v == null ? words[0] : words.includes(v) ? v : null; };
    const tensor = pick('tensor', ['combine', 'separate']), file = pick('file', ['merge', 'separate']);
    if (!tensor || !file) return { error: !tensor ? 'tensor is combine or separate' : 'file is merge or separate' };
    return { ask: { ids: p.ids, scope, keep, view: { tensorRows: tensor, fileRows: { quality: file } } } };
}

/**
 * A question's answer -> { code, body (JSON text), etag (200 only) }: the whole of the work -- the fit, the rows' counting, the
 * grid's text and its ETag. catalog: the parsed catalog; L, C: the leaderboard and curated modules (uiModules); db: a read-only bench.sqlite handle; breathe():
 * awaited between two rows (the server's thread only, when the worker has failed).
 */
async function answer(ask, { catalog, L, C = null, db, board = OB.load(), cfg = OG.loadConfig(), breathe = null, now = Date.now() }) {
    const bad = (error) => ({ code: 400, body: JSON.stringify({ error }), etag: null });
    const known = new Set([...L.FACETS.map((f) => f.id), L.FILE_FACET]);
    if (ask.keep && ask.keep.some((f) => !known.has(f))) return bad('keep names an unknown facet');
    const r = resolveRows(ask.ids, catalog, L, { view: ask.view, keep: ask.keep, C, board });
    if (r.error) return bad(r.error);
    const fit = r.fits[0] || (r.lbAdj ? { adj: r.lbAdj } : null);   // the points are one fit's: the first row's grouping (Leaderboard rows alone: its fit)
    const cx = rowsContext({ board, cfg, db }), counted = [];
    for (const row of r.rows) { counted.push(countRow(db, row, cx)); if (breathe) await breathe(); }
    const g = buildRowsGrid({ board, cfg, db, rows: r.rows, catalog, points: (fit && fit.adj.taskPoints) || null, held: (fit && fit.adj.levelUnscored) ? new Set(fit.adj.levelUnscored.keys()) : null,
        officialOnly: ask.scope === 'official', keepProblem: problemFilter(catalog, L), cx, counted, now });
    const body = JSON.stringify(g);
    return { code: 200, body, etag: `"${require('crypto').createHash('sha1').update(body).digest('hex').slice(0, 20)}"` };
}

/**
 * The answer, from the catalog's worker thread; when that thread fails, the same answer built here (`local`), and why (`warn`).
 * entry: the catalog the server serves ({ etag, body }); worker: lib/catalogworker.js's (null: none).
 */
async function answerVia(ask, entry, { worker, local, warn = console.warn }) {
    try {
        if (!worker) throw new Error('no worker');
        return await worker.rowsGrid(ask, { etag: entry.etag, body: entry.body });
    } catch (err) {
        warn(`/api/rows-grid: worker failed, building on the server thread: ${err && err.message}`);
        return local();
    }
}

let uiMods = null;
/** The page modules the answers read with: { L (ui/shared/leaderboard.js), C (ui/shared/curated.js), N (ui/benchmarks/runname.js) }; imported once. */
function uiModules() {
    if (!uiMods) {
        const path = require('path'), { pathToFileURL } = require('url');
        const get = (f) => import(pathToFileURL(path.join(__dirname, '..', 'ui', 'shared', f)).href);
        uiMods = Promise.all([get('leaderboard.js'), get('curated.js'), import(pathToFileURL(path.join(__dirname, '..', 'ui', 'benchmarks', 'runname.js')).href)]).then(([L, C, N]) => ({ L, C, N })).catch((err) => { uiMods = null; throw err; });
    }
    return uiMods;
}

module.exports = { uiModules, readQuery, answer, answerVia, parseIds, resolveRows, buildRowsGrid, rowsContext, countRow, problemFilter, officialSetOf, strengthOf, keepOfKey, signature, ROWS_MAX, ID_MAX, ROWS_KEEPS, ATTEMPTS };
