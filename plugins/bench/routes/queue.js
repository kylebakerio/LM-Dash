'use strict';
// The benchmark queue (lib/queue.js handleApi: list, edit, reorder, stop controls, lane pause) and the Auto queue
// (lib/autoqueue.js: settings file, live-queue state, refill / floor dry runs, enqueue -- a dry run unless confirmed).
// Moved from server4.js (2026-11-26).
const { json } = require('./http');

module.exports = function queueRoutes(ctx, state, takeover = null) {
    const queueLib = require('../lib/queue');
    const autoqueueModel = require('../lib/autoqueue');
    const noStore = { 'Cache-Control': 'no-store' };

    const queueApi = async (req, res) => {
        const qu = new URL(req.url, 'http://x');
        let qBody = null;
        if (req.method === 'POST') {
            try { const raw = await ctx.parseBody(req); qBody = raw && String(raw).trim() ? JSON.parse(raw) : {}; }
            catch { return json(res, 400, { error: 'Invalid JSON' }); }
        }
        const out = queueLib.handleApi(state.queue(), { method: req.method, path: qu.pathname, query: qu.searchParams, body: qBody }, { loadSettings: autoqueueModel.loadSettings });
        // Each lane's cards on THIS machine (2026-10-12; lib/queue.js laneCardInfo): `card` { label, here, remote } and
        // `parked` (a paused lane with no runner, or one whose cards are not in this machine). Display only.
        if (out.code === 200 && out.body && Array.isArray(out.body.lanes)) {
            try {
                const topo = ctx.topology();
                out.body.lanes = queueLib.laneCardInfo(out.body.lanes, topo, { running: out.body.running, pending: out.body.pending, history: out.body.history });
                out.body.machine = topo.signature;
            } catch { /* the list as it was */ }
            if (takeover && typeof takeover.ownModelBlocks === 'function') {
                for (const l of out.body.lanes) if (takeover.ownModelBlocks(l)) l.ownModelBlocks = true;
            }
        }
        // Compressed (2026-12-10): with 800+ held items the list was 3 MB as text -- the held items' notes alone 1 MB -- and ~130 KB as
        // gzip; on a phone the Queue tab sat blank while it downloaded. Small answers (an action's reply) go out as they are.
        if (out.code === 200 && typeof ctx.sendJsonCompressed === 'function') return ctx.sendJsonCompressed(req, res, out.body, noStore);
        return json(res, out.code, out.body, noStore);
    };
    ctx.route({ path: '/api/queue', handle: queueApi });
    ctx.route({ prefix: '/api/queue/', handle: queueApi });

    ctx.route({ prefix: '/api/autoqueue/', handle: async (req, res) => {
        const aqPath = req.url.split('?')[0];
        const aq = (code, obj) => json(res, code, obj, noStore);
        const body = async () => { try { return JSON.parse(await ctx.parseBody(req)); } catch { return undefined; } };
        try {
            if (aqPath === '/api/autoqueue/settings' && req.method === 'GET') {
                const st = autoqueueModel.loadSettings();
                return aq(200, { settings: st, availability: autoqueueModel.availability(st), defaults: autoqueueModel.DEFAULT_SETTINGS, file: autoqueueModel.SETTINGS_FILE });
            }
            if (aqPath === '/api/autoqueue/settings' && (req.method === 'PUT' || req.method === 'POST')) {
                const b = await body(); if (b === undefined) return aq(400, { error: 'Invalid JSON' });
                const st = autoqueueModel.saveSettings(b);
                return aq(200, { ok: true, settings: st, availability: autoqueueModel.availability(st) });
            }
            if (aqPath === '/api/autoqueue/state' && req.method === 'GET') {
                const st = autoqueueModel.loadSettings();
                const t = state.refillTimer();
                // promptTasks: the tasks an L3 (L1) focus config can run (those with a prompt at that level)
                return aq(200, { chain: autoqueueModel.detectChain(st.queue && st.queue.dir), pending: autoqueueModel.pendingRuns(st),
                    batches: autoqueueModel.listBatches(), backlog: autoqueueModel.parseExperiments(), promptTasks: autoqueueModel.promptTasksFor(st),
                    queueLanes: autoqueueModel.QUEUE_LANES, refillLast: t.last(), floorLast: t.lastFloor() });
            }
            // refill DRY RUN: what the continuous refill would insert on each lane right now (nothing is written)
            if (aqPath === '/api/autoqueue/refill' && req.method === 'GET') return aq(200, await autoqueueModel.refill({ dryRun: true }, { catalog: state.aqCatalog }));
            // lane floor DRY RUN (2026-10-21): per lane, its queued hours and what the floor would release / insert now
            // ?asIfEmpty=<lane>[,<lane>] shows what those lanes would get were they empty; ?experiments=1 switches the experiment tier on for this
            // dry run only (2026-12-04: floor.experimentTier is the live switch)
            if (aqPath === '/api/autoqueue/floor' && req.method === 'GET') {
                const qs = new URLSearchParams(req.url.split('?')[1] || '');
                const asIfEmpty = (qs.get('asIfEmpty') || '').split(',').map((x) => x.trim()).filter((x) => autoqueueModel.QUEUE_LANES.includes(x));
                return aq(200, await autoqueueModel.floor({ dryRun: true }, { catalog: state.aqCatalog, asIfEmpty, ...(qs.get('experiments') === '1' ? { experimentTier: true } : {}) }));
            }
            if (aqPath === '/api/autoqueue/enqueue' && req.method === 'POST') {
                const b = await body(); if (b === undefined) return aq(400, { error: 'Invalid JSON' });
                // dry run unless the caller says otherwise AND confirms: the real path writes queueN.sh and starts it
                return aq(200, autoqueueModel.enqueue({ batch: b.batch, dryRun: b.dryRun !== false, confirm: b.confirm === true }));
            }
            return aq(404, { error: 'unknown autoqueue route' });
        } catch (err) { return aq(400, { error: err.message }); }
    } });
};
