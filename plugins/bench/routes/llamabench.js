'use strict';
// llama-bench (/api/bench/*): the Bench tab's hardware benchmarks (lib/llamabench.js). Moved from server4.js (2026-11-26).
const { json, bodyJson } = require('./http');

module.exports = function llamaBenchRoutes(ctx, bench) {
    const bad = (res) => json(res, 400, { error: 'Invalid JSON' });

    // One config, or {queue: [cfg, ...]}: the matrix lives server-side and chains run to run
    ctx.route({ method: 'POST', path: '/api/bench/start', handle: async (req, res) => {
        const cfg = await bodyJson(ctx, req);
        if (!cfg) return bad(res);
        const out = bench.start(cfg);
        return json(res, out.status, out.body);
    } });
    // Client-composed result blocks (Launch Sweep tables) appended into the transcript
    ctx.route({ method: 'POST', path: '/api/bench/note', handle: async (req, res) => {
        const body = await bodyJson(ctx, req);
        if (!body) return bad(res);
        bench.note(body.lines);
        return json(res, 200, { ok: true });
    } });
    ctx.route({ method: 'POST', path: '/api/bench/clear', handle: (req, res) => { bench.clear(); return json(res, 200, { ok: true }); } });
    ctx.route({ method: 'POST', path: '/api/bench/restore', handle: async (req, res) => json(res, 200, { ok: true, output: await bench.restore() }) });
    ctx.route({ method: 'POST', path: '/api/bench/dequeue', handle: async (req, res) => {
        const body = await bodyJson(ctx, req);
        if (!body) return bad(res);
        return json(res, 200, { ok: true, ...bench.dequeue(body.label) });
    } });
    ctx.route({ method: 'POST', path: '/api/bench/stop', handle: (req, res) => { bench.stop(); return json(res, 200, { ok: true }); } });
    ctx.route({ method: 'GET', path: '/api/bench/status', handle: (req, res) => json(res, 200, bench.status()) });
};
