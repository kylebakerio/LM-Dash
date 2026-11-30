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
    // key carries its own); tensor / file: the page's row switches. Kept by the catalog, the runs, the ranking and the question
    // (the last ROWS_KEPT of them), so an auto-refresh of an unchanged page costs nothing.
    const RG = require('../lib/rowsgrid');
    const ROWS_KEPT = 8;
    const rowsKept = new Map(), rowsBusy = new Map();   // question -> { sig, body }; question -> its build in flight
    /** A request's query -> { ids, scope, keep, view } or { error }. Everything in it is checked against the known words. */
    function rowsQuery(url, lb) {
        const sp = new URL(url, 'http://x').searchParams;
        const p = RG.parseIds(sp.getAll('rows'));
        if (p.error) return p;
        const scope = sp.get('scope') || 'all';
        if (!['all', 'official'].includes(scope)) return { error: 'scope is all or official' };
        let keep = null;
        if (sp.get('keep')) {
            keep = [...new Set(sp.get('keep').split(',').map((x) => x.trim()).filter(Boolean))];
            const known = new Set([...lb.FACETS.map((f) => f.id), lb.FILE_FACET]);
            if (!keep.length || keep.some((f) => !known.has(f))) return { error: 'keep names an unknown facet' };
        }
        const pick = (name, words) => { const v = sp.get(name); return v == null ? words[0] : words.includes(v) ? v : null; };
        const tensor = pick('tensor', ['combine', 'separate']), file = pick('file', ['merge', 'separate']);
        if (!tensor || !file) return { error: !tensor ? 'tensor is combine or separate' : 'file is merge or separate' };
        return { ids: p.ids, scope, keep, view: { tensorRows: tensor, fileRows: { quality: file } } };
    }
    async function buildRows(ask, lb, catalog, tag) {
        const board = OB.load(), cfg = OG.loadConfig();
        const Database = require('better-sqlite3');
        const db = new Database(require('../lib/core').lib('db').DB_PATH, { readonly: true, fileMustExist: true });
        try {
            const key = JSON.stringify(ask), sig = RG.signature({ db, catalogTag: tag });
            const hit = rowsKept.get(key);
            if (hit && hit.sig === sig) return hit;
            const r = RG.resolveRows(ask.ids, catalog, lb, { view: ask.view, keep: ask.keep });
            if (r.error) return { sig: null, code: 400, body: JSON.stringify({ error: r.error }) };
            const fit = r.fits[0] || null;   // the points are one fit's: the first row's grouping
            const cx = RG.rowsContext({ board, cfg, db }), counted = [];
            for (const row of r.rows) { counted.push(RG.countRow(db, row, cx)); await new Promise((done) => setImmediate(done)); }   // a pooled row reads hundreds of results: let the rest of the dashboard in between rows
            const g = RG.buildRowsGrid({ board, cfg, db, rows: r.rows, catalog, points: (fit && fit.adj.taskPoints) || null, held: (fit && fit.adj.levelUnscored) ? new Set(fit.adj.levelUnscored.keys()) : null,
                officialOnly: ask.scope === 'official', keepProblem: RG.problemFilter(catalog, lb), cx, counted });
            const body = JSON.stringify(g);
            const out = { sig, body, etag: `"${require('crypto').createHash('sha1').update(body).digest('hex').slice(0, 20)}"` };
            rowsKept.set(key, out);
            if (rowsKept.size > ROWS_KEPT) rowsKept.delete(rowsKept.keys().next().value);
            return out;
        } finally { try { db.close(); } catch { /* closed */ } }
    }
    ctx.route({ method: 'GET', path: '/api/rows-grid', handle: async (req, res) => {
        try {
            const lb = await require('../lib/autoqueue').leaderboardModule();
            const ask = rowsQuery(String(req.url), lb);
            if (ask.error) return json(res, 400, { error: ask.error });
            const catalog = await state.aqCatalog(), tag = state.aqCatalogEtag() || '';
            const key = JSON.stringify([tag, ask]);
            if (!rowsBusy.has(key)) rowsBusy.set(key, buildRows(ask, lb, catalog, tag).finally(() => rowsBusy.delete(key)));
            const out = await rowsBusy.get(key);
            const head = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...(out.etag ? { ETag: out.etag } : {}) };
            if (out.etag && req.headers && req.headers['if-none-match'] === out.etag) { res.writeHead(304, head); return res.end(); }   // a minute's poll of an unchanged grid (~1 MB for twelve rows)
            res.writeHead(out.code || 200, head);
            return res.end(out.body);
        } catch (err) { console.error('/api/rows-grid failed:', err); return json(res, 500, { error: err.message }); }
    } });

    ctx.route({ method: 'GET', path: '/api/official-grid', handle: async (req, res) => {
        try {
            if (!busy) busy = build().finally(() => { busy = null; });
            const out = await busy;
            if (out.sig) kept = out;
            const body = out.grid ? JSON.stringify(OG.liveGrid(out.grid, { taskDir })) : out.body;
            res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
            return res.end(body);
        } catch (err) { console.error('/api/official-grid failed:', err); return json(res, 500, { error: err.message }); }
    } });
};
