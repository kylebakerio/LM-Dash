'use strict';
// The Models tab and the boards (lib/models.js), moved from server4.js 2026-11-26. NOTE the paths: `/api/models` is
// the core's gguf-file lister the launch sidebar depends on, so the catalogue lives at `/api/models/catalog`.
// Every one of these is read-only and wrapped: a bug in lib/models.js comes back as a 500 with a message, never as an
// exception inside the request handler.
const fs = require('fs');
const path = require('path');
const { json } = require('./http');

module.exports = function modelsRoutes(ctx, state) {
    const modelsModel = require('../lib/models');
    const codebenchModel = require('../lib/codebench');
    const { etagMatches } = require('../lib/catalogcache');
    const noStore = { 'Cache-Control': 'no-store' };
    const wrapped = (name, fn) => async (req, res) => {
        try { return await fn(req, res); }
        catch (err) { console.error(`${name} failed:`, err); return json(res, 500, { error: err.message }); }
    };

    ctx.route({ method: 'GET', path: '/api/models/catalog', handle: wrapped('/api/models/catalog', async (req, res) => {
        const { entry, refresh } = await state.catalog().get();
        // no-store, as before: the page keeps the ETag itself (ui/benchmarks/util.js catalogStore) and sends
        // If-None-Match, so "do I already have this" never depends on a browser or proxy cache.
        // X-Body-Length: the DECODED size, for the Results page's loading bar (ui/benchmarks/util.js createCatalogStore:
        // a stream reader counts decoded bytes, so the brotli/gzip Content-Length would overshoot; 2026-10-22)
        const head = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', Vary: 'Accept-Encoding', ETag: entry.etag, 'X-Body-Length': String(entry.body.length) };
        if (etagMatches(req.headers['if-none-match'], entry.etag)) { res.writeHead(304, head); res.end(); }
        else {
            const accept = String(req.headers['accept-encoding'] || '');
            const enc = /\bbr\b/.test(accept) ? 'br' : /\bgzip\b/.test(accept) ? 'gzip' : null;
            res.writeHead(200, enc ? { ...head, 'Content-Encoding': enc } : head);
            res.end(enc ? entry[enc] : entry.body);
        }
        // A background rebuild (on the worker thread): after the response, and after the requests the page sent
        // alongside it (/api/models/running, /api/model) have been answered.
        if (refresh) setTimeout(refresh, 300);
    }) });

    // Batteries running right now and the task each is on (the first planned task without a result file: a battery
    // runs its list in order). The models chart outlines those cells (2026-09-30), and dots the cells of the tasks
    // still to come (`planned`, 2026-10-24).
    ctx.route({ method: 'GET', path: '/api/models/running', handle: (req, res) => {
        const out = [];
        try {
            for (const r of codebenchModel.scanBatteries()) {
                if (!r.adoptable) continue;
                const tasks = Array.isArray(r.battery && r.battery.tasks) ? r.battery.tasks : [];
                const task = tasks.find((t) => !fs.existsSync(path.join(r.path, `${t}.json`))) || null;
                // the rest of its list: every other task with no result file yet, less the ones the duplicate guard
                // dropped (skipped-scored.jsonl: already scored at this config, so they will not run)
                let skipped = new Set();
                try { skipped = new Set(fs.readFileSync(path.join(r.path, 'skipped-scored.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l).task; } catch { return null; } })); } catch { /* none */ }
                const planned = task ? tasks.filter((t) => t !== task && !skipped.has(t) && !fs.existsSync(path.join(r.path, `${t}.json`))) : [];
                // which catalog row it belongs to, known from its launch even before a first result (lib/models.js describeRunning)
                let row = null; try { row = modelsModel.describeRunning(r, codebenchModel.queueServer(r.dir)); } catch (err) { console.error('describeRunning failed:', err.message); }
                out.push({ dir: r.dir, task, tasks: tasks.length, planned, runner: (r.battery && r.battery.runner) || null, model: (r.battery && r.battery.model) || null, state: r.state,
                    modelKey: row ? row.modelKey : null, modelDisplay: row ? row.display : null, facets: row ? row.facets : null,
                    // the prompt level it runs at: its current task is the problem `<task>@L3` on the grid (2026-10-17)
                    level: row ? row.level || null : null });
            }
        } catch (err) { console.error('/api/models/running failed:', err); }
        return json(res, 200, { running: out }, noStore);
    } });

    ctx.route({ method: 'GET', path: '/api/models/leaderboards', handle: wrapped('/api/models/leaderboards', (req, res) => json(res, 200, modelsModel.listLeaderboards(), noStore)) });
    ctx.route({ method: 'GET', path: '/api/models/tasks', handle: wrapped('/api/models/tasks', async (req, res) => {
        const text = await state.tasksText();
        res.writeHead(200, { 'Content-Type': 'application/json', ...noStore });
        return res.end(text);
    }) });

    ctx.route({ method: 'GET', path: '/api/model', handle: wrapped('/api/model', (req, res) => {
        const q = new URLSearchParams(String(req.url).split('?')[1] || '');
        const key = q.get('key');
        if (!key) return json(res, 400, { error: 'key is required (see /api/models/catalog)' });
        // a row declared internal (dashboard.config.json `internalRowVariants`) is in no catalog and has no page;
        // `&internal=1` is the lab's own way to open one
        const out = modelsModel.getModel(key, { includeInternal: q.get('internal') === '1' });
        if (!out) return json(res, 404, { error: `no model with key ${key}` });
        return ctx.sendJsonCompressed(req, res, out);
    }) });
};
