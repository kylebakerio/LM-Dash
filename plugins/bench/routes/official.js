'use strict';
// GET /api/official-grid (2026-11-28): the official grid (lib/officialgrid.js) with its rows' strengths (ui/shared/officialfit.js
// gridStrengths: the Leaderboard's fit, run here on the catalog the server already holds). Rebuilt only when what it is a
// function of moved (the board and grid files, the runs table, the catalog's ETag); otherwise the kept answer. The fit is one
// difficultyAdjusted (~0.4 s on the 11-28 catalog), so at most once per new catalog, and only when someone asks.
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
    let kept = { sig: null, body: null }, busy = null;

    async function build() {
        const board = OB.load(), cfg = OG.loadConfig();
        if (!board || !cfg) return { body: JSON.stringify({ error: !cfg ? 'no grid: logs/official-grid.json is missing or has no rows' : 'no official board' }), sig: null };
        const Database = require('better-sqlite3');
        const db = new Database(require('../lib/core').lib('db').DB_PATH, { readonly: true, fileMustExist: true });
        try {
            const catalog = await state.aqCatalog();
            const sig = OG.signature({ db, catalogTag: state.aqCatalogEtag() || '' });
            if (kept.sig && kept.sig === sig) return kept;
            let strengths = null, fitError = null;
            try { strengths = (await fit()).gridStrengths(catalog, OG.entryIds(cfg)); } catch (err) { fitError = String((err && err.message) || err); }
            const g = OG.buildGrid({ board, db, cfg, catalog, strengths });
            if (g && fitError) g.fitError = fitError;
            return { sig, body: JSON.stringify(g || { error: 'the grid names no set on the board' }) };
        } finally { try { db.close(); } catch { /* closed */ } }
    }

    ctx.route({ method: 'GET', path: '/api/official-grid', handle: async (req, res) => {
        try {
            if (!busy) busy = build().finally(() => { busy = null; });
            const out = await busy;
            if (out.sig) kept = out;
            res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
            return res.end(out.body);
        } catch (err) { console.error('/api/official-grid failed:', err); return json(res, 500, { error: err.message }); }
    } });
};
