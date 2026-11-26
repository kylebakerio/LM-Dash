'use strict';
// Launch-config sweeps (lib/sweep.js) and the external coding suites (EvalPlus / Aider polyglot, lib/suites.js): the
// Bench tab's Sweep and Suites views. Moved from server4.js (2026-11-26).
const { json, bodyJson } = require('./http');
const MAX_SWEEP_BODY = 100 * 1024 * 1024;   // a sweep plan carries whole launch configs (server4.js MAX_CHAT_BODY_SIZE)

module.exports = function sweepRoutes(ctx, llamaBench) {
    const sweepModel = require('../lib/sweep');
    const suitesModel = require('../lib/suites');
    const bad = (res) => json(res, 400, { error: 'Invalid JSON' });

    ctx.route({ method: 'POST', path: '/api/sweep/start', handle: async (req, res) => {
        const body = await bodyJson(ctx, req, { max: MAX_SWEEP_BODY });
        if (!body) return bad(res);
        const st = ctx.launchState();
        if (st.ownServer || st.pending) return json(res, 409, { error: 'a model is already running -- stop it first' });
        if (llamaBench && llamaBench.running()) return json(res, 409, { error: 'llama-bench is running' });
        try { return json(res, 200, { ok: true, ...(await sweepModel.start(body)) }); }
        catch (err) { return json(res, 400, { error: err.message }); }
    } });
    ctx.route({ method: 'GET', path: '/api/sweep/status', handle: (req, res) => json(res, 200, sweepModel.status()) });
    ctx.route({ method: 'POST', path: '/api/sweep/stop', handle: (req, res) => json(res, 200, sweepModel.stop()) });

    ctx.route({ method: 'GET', path: '/api/suite/list', handle: (req, res) => json(res, 200, suitesModel.list()) });
    ctx.route({ method: 'POST', path: '/api/suite/start', handle: async (req, res) => {
        const body = await bodyJson(ctx, req);
        if (!body) { res.writeHead(400); return res.end(JSON.stringify({ error: 'Invalid JSON' })); }
        if (ctx.launchState().state !== 'ready') return json(res, 409, { error: 'no model running -- launch one first; suites use the served model' });
        try { return json(res, 200, { ok: true, ...suitesModel.start(body) }); }
        catch (err) { return json(res, 400, { error: err.message }); }
    } });
    ctx.route({ method: 'GET', path: '/api/suite/status', handle: (req, res) => json(res, 200, suitesModel.status()) });
    ctx.route({ method: 'POST', path: '/api/suite/stop', handle: (req, res) => json(res, 200, suitesModel.stop()) });
};
