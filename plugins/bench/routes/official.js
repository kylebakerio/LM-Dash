'use strict';
// GET /api/official-grid (2026-11-28): the official grid (lib/officialgrid.js) with its rows' strengths (ui/shared/officialfit.js
// gridStrengths: the Leaderboard's fit, run here on the catalog the server already holds). Rebuilt only when what it is a
// function of moved (the board and grid files, the runs table, the queue's running / pending items, the catalog's ETag);
// otherwise the kept answer. The fit (~0.4 s on the 11-28 catalog) reruns only on a new catalog, and only when someone asks.
// LIVE TOKENS (2026-11-29): each answer then adds the running boxes' tokens and tool calls so far (OG.liveGrid over the kept grid,
// a copy; lib/livetokens.js reads only what the transcripts gained since the last ask), so they move between rebuilds too.
const path = require('path');
const { json } = require('./http');

module.exports = function officialRoutes(ctx, state) {
    const OG = require('../lib/officialgrid');
    const OB = require('../lib/officialboard');
    let fitMod = null;
    const fit = () => {
        if (!fitMod) fitMod = import(require('url').pathToFileURL(path.join(__dirname, '..', 'ui', 'shared', 'officialfit.js')).href).catch((err) => { fitMod = null; throw err; });
        return fitMod;
    };
    let kept = { sig: null, body: null, grid: null }, busy = null;
    // a running box's log dir: <its queue item's result dir>/<task>, else <codebench results>/<battery>/<task>
    const taskDir = (run) => path.join(run.result_dir || path.join(require('../lib/codebench').getConfig().root, 'results', run.dir), run.task);
    let fitKept = { key: null, strengths: null, points: null, held: null, error: null };   // the fit: a function of the catalog (and the rows) only

    async function build() {
        const board = OB.load(), cfg = OG.loadConfig();
        if (!board || !cfg) return { body: JSON.stringify({ error: !cfg ? 'no grid: logs/official-grid.json is missing or has no rows' : 'no official board' }), sig: null };
        const Database = require('better-sqlite3');
        const db = new Database(require('../lib/core').lib('db').DB_PATH, { readonly: true, fileMustExist: true });
        try {
            const catalog = await state.aqCatalog();
            const sig = OG.signature({ db, catalogTag: state.aqCatalogEtag() || '' });
            if (kept.sig && kept.sig === sig) return kept;
            // the fit reruns only on a new catalog; the queue's moves (running, plan) rebuild the cheap rest
            const setId = OG.gridSetId(board, cfg);   // the grid's set: its columns' points (several official sets, 2026-11-29)
            const fitKey = `${state.aqCatalogEtag() || ''}|${setId}|${OG.entryIds(cfg).join(',')}`;
            if (fitKept.key !== fitKey) {
                let strengths = null, points = null, held = null, error = null;   // the rows' strengths and each problem's points of the 100
                try { ({ strengths, points, held } = (await fit()).gridFit(catalog, OG.entryIds(cfg), { setId })); } catch (err) { error = String((err && err.message) || err); }
                fitKept = { key: fitKey, strengths, points, held, error };
            }
            const g = OG.buildGrid({ board, db, cfg, catalog, strengths: fitKept.strengths, points: fitKept.points, held: fitKept.held });
            if (g && fitKept.error) g.fitError = fitKept.error;
            return g ? { sig, grid: g } : { sig, body: JSON.stringify({ error: 'the grid names no set on the board' }) };
        } finally { try { db.close(); } catch { /* closed */ } }
    }

    // The comparison rows (2026-11-29, Kyle: "a toggle, off by default, to inject non-local rows into this for comparison"): the page
    // asks only while its toggle is on. Kept like the grid; its fit (one more, with the rows as groups of their own) reruns when the
    // catalog or the rows' counts move.
    let cmpKept = { sig: null, body: null }, cmpBusy = null, cmpFit = { key: null, strengths: null, error: null };
    async function buildCompare() {
        const board = OB.load(), cfg = OG.loadConfig();
        if (!board || !cfg) return { body: JSON.stringify({ error: 'no grid' }), sig: null };
        const Database = require('better-sqlite3');
        const db = new Database(require('../lib/core').lib('db').DB_PATH, { readonly: true, fileMustExist: true });
        try {
            const catalog = await state.aqCatalog();
            const tag = state.aqCatalogEtag() || '';
            const sig = OG.signature({ db, catalogTag: tag });
            if (cmpKept.sig && cmpKept.sig === sig) return cmpKept;
            const mod = await fit().catch((err) => ({ error: String((err && err.message) || err) }));
            const fitRows = (extra) => {
                const key = `${tag}|${JSON.stringify(extra.map((x) => [x.id, x.problems]))}`;
                if (cmpFit.key !== key) {
                    let strengths = null, error = mod.error || null;
                    if (!error) { try { strengths = mod.gridFit(catalog, OG.entryIds(cfg), { setId: OG.gridSetId(board, cfg), extra }).strengths; } catch (err) { error = String((err && err.message) || err); } }
                    cmpFit = { key, strengths, error };
                }
                return cmpFit.strengths;
            };
            const g = OG.buildCompare({ board, db, cfg, catalog, fit: fitRows });
            if (g && cmpFit.error) g.fitError = cmpFit.error;
            return { sig, body: JSON.stringify(g || { error: 'the grid names no set on the board' }) };
        } finally { try { db.close(); } catch { /* closed */ } }
    }
    ctx.route({ method: 'GET', path: '/api/official-grid/compare', handle: async (req, res) => {
        try {
            if (!cmpBusy) cmpBusy = buildCompare().finally(() => { cmpBusy = null; });
            const out = await cmpBusy;
            if (out.sig) cmpKept = out;
            res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
            return res.end(out.body);
        } catch (err) { console.error('/api/official-grid/compare failed:', err); return json(res, 500, { error: err.message }); }
    } });

    // THE GRID OF ANY ROWS (2026-11-30, lib/rowsgrid.js; Kyle: "Perhaps a few rows can be selected from the solve map to generate
    // this view with whatever rows are desired"): GET /api/rows-grid?rows=<id>&rows=<id>...[&scope=official][&keep=<facet>,...]
    // [&tensor=separate][&file=separate]. rows: Solve map row ids (1 to 12); keep: the page's facets (a pooled row's grouping; a config's
    // key carries its own); tensor / file: the page's row switches. The fit and the counting run on the catalog's worker thread
    // (state.rowsGrid); here only the query, the signature, the kept answers (the last ROWS_KEPT questions) and the ETag, so an
    // auto-refresh of an unchanged page costs nothing.
    const RG = require('../lib/rowsgrid');
    const ROWS_KEPT = 8;
    const rowsKept = new Map(), rowsBusy = new Map();   // question -> { sig, body, etag }; question -> its answer in flight
    // the sign of what an answer is a function of: cheap, on this thread, so an unchanged poll never waits for the worker
    function rowsSignature(tag) {
        const Database = require('better-sqlite3');
        const db = new Database(require('../lib/core').lib('db').DB_PATH, { readonly: true, fileMustExist: true });
        try { return RG.signature({ db, catalogTag: tag }); } finally { try { db.close(); } catch { /* closed */ } }
    }
    async function rowsAnswer(ask) {
        const { entry } = await state.catalog().get();
        const key = JSON.stringify(ask), sig = rowsSignature(entry.etag);
        const hit = rowsKept.get(key);
        if (hit && hit.sig === sig) return hit;
        const busyKey = `${sig}|${key}`;   // an answer in flight for an earlier catalog or run is not this one's
        if (!rowsBusy.has(busyKey)) {
            rowsBusy.set(busyKey, state.rowsGrid(ask, entry).then((a) => {
                const out = { sig, code: a.code, body: a.body, etag: a.etag };
                if (a.code === 200) { rowsKept.delete(key); rowsKept.set(key, out); if (rowsKept.size > ROWS_KEPT) rowsKept.delete(rowsKept.keys().next().value); }
                return out;
            }).finally(() => rowsBusy.delete(busyKey)));
        }
        return rowsBusy.get(busyKey);
    }
    // THE QUEUE AS A GRID (2026-11-30, Kyle: "the live lab section, likewise, should have an option to view the queue in this format"):
    // lib/queuegrid.js, built on the catalog's worker, kept until the queue, the runs or the catalog move; the running boxes' tokens are
    // added per request, as the official grid's. Lab only: it names items, lanes and batteries.
    let qKept = { sig: null, grid: null }, qBusy = { sig: null, p: null };
    async function queueAnswer() {
        const QG = require('../lib/queuegrid');
        const { entry } = await state.catalog().get();
        const Database = require('better-sqlite3');
        const db = new Database(require('../lib/core').lib('db').DB_PATH, { readonly: true, fileMustExist: true });
        let sig;
        try { sig = QG.signature({ db, catalogTag: entry.etag }); } finally { try { db.close(); } catch { /* closed */ } }
        if (qKept.sig === sig) return qKept.grid;
        if (qBusy.sig !== sig) {   // an answer in flight for an earlier queue is not this one's
            const mine = { sig, p: null };
            mine.p = state.queueGrid(entry).then((a) => {
                const grid = JSON.parse(String(a.body));
                if (qBusy === mine) qKept = { sig, grid };   // a late answer of an earlier queue does not replace a newer one
                return grid;
            }).finally(() => { if (qBusy === mine) qBusy = { sig: null, p: null }; });
            qBusy = mine;
        }
        return qBusy.p;
    }
    ctx.route({ method: 'GET', path: '/api/queue-grid', handle: async (req, res) => {
        try {
            const body = JSON.stringify(OG.liveGrid(await queueAnswer(), { taskDir }));
            res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
            return res.end(body);
        } catch (err) { console.error('/api/queue-grid failed:', err); return json(res, 500, { error: err.message }); }
    } });

    ctx.route({ method: 'GET', path: '/api/rows-grid', handle: async (req, res) => {
        try {
            const sp = new URL(String(req.url), 'http://x').searchParams;
            // THE OFFICIAL GRID IS A PRESET of this view (2026-11-30): its own answer, whoever asks
            if (sp.has('preset')) {
                if (sp.get('preset') !== 'official') return json(res, 400, { error: 'the preset is official' });
                if ([...sp.keys()].some((k) => k !== 'preset')) return json(res, 400, { error: 'a preset takes nothing else (its rows are its own)' });
                res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
                return res.end(await officialBody());
            }
            const ask = RG.readQuery(sp);
            if (ask.error) return json(res, 400, { error: ask.error });
            const out = await rowsAnswer(ask.ask);
            const head = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...(out.etag ? { ETag: out.etag } : {}) };
            if (out.etag && req.headers && req.headers['if-none-match'] === out.etag) { res.writeHead(304, head); return res.end(); }   // a minute's poll of an unchanged grid (~1 MB for twelve rows)
            res.writeHead(out.code, head);
            return res.end(out.body);
        } catch (err) { console.error('/api/rows-grid failed:', err); return json(res, 500, { error: err.message }); }
    } });

    /** The official grid's answer (built when what it is a function of moved, kept otherwise), with the running boxes as of now. */
    async function officialBody() {
        if (!busy) busy = build().finally(() => { busy = null; });
        const out = await busy;
        if (out.sig) kept = out;
        return out.grid ? JSON.stringify(OG.liveGrid(out.grid, { taskDir })) : out.body;
    }
    ctx.route({ method: 'GET', path: '/api/official-grid', handle: async (req, res) => {
        try {
            const body = await officialBody();
            res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
            return res.end(body);
        } catch (err) { console.error('/api/official-grid failed:', err); return json(res, 500, { error: err.message }); }
    } });
};
