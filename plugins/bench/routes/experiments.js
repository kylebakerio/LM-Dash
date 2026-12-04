'use strict';
// THE EXPERIMENTS PAGE'S DATA (2026-12-03, lib/experiments.js; Kyle 12-03: "we should be registering them in the experiments page, with grids
// i can look at as they fill in"):
//   GET /api/experiments             the registry (logs/experiments.json), running first, each experiment with its arms' counts (done,
//                                    passed, upcoming, running) -- no pattern, no path -- and its update log (logs/experiments-log.jsonl:
//                                    `log` { count, entries newest first }; the top-level `log` holds the ids the registry lacks and the
//                                    malformed lines' count); per experiment `progress` (percent complete in problem attempts) and
//                                    `eta` (time remaining from the queue's own lane clocks). Answered at once from the last count while
//                                    a newer one is made (`stale: true`)
//   GET /api/experiments/grid?id=<id> one experiment's grid, in the shape ui/official/grid.js draws, with its running boxes' tokens so far
// The id is checked against the registry; nothing else the client sends is read (a pattern, a path or another parameter is a 400).
// The counting runs on the catalog's worker thread (state.experiments, lib/catalogworker.js `ask: 'experiments'`), never on this one;
// the answers are kept until their signature moves (the runs, the queue, the lanes, the board and grid files, the catalog, the
// registry). LAB ONLY.
const path = require('path');
const { json } = require('./http');

const ID = /^[a-z0-9][a-z0-9_.-]{0,63}$/;

module.exports = function experimentRoutes(ctx, state) {
    const X = require('../lib/experiments');
    const OG = require('../lib/officialgrid');
    // a running box's log dir: <its queue item's result dir>/<task>, else <codebench results>/<battery>/<task> (as routes/official.js)
    const taskDir = (run) => path.join(run.result_dir || path.join(require('../lib/codebench').getConfig().root, 'results', run.dir), run.task);
    const kept = new Map(), busy = new Map();   // question -> { sig, code, body }; `${sig}|${question}` -> its answer in flight
    const KEPT = 48;
    function signature(tag) {
        const Database = require('better-sqlite3');
        const db = new Database(require('../lib/core').lib('db').DB_PATH, { readonly: true, fileMustExist: true });
        try { return X.signature({ db, catalogTag: tag }); } finally { try { db.close(); } catch { /* closed */ } }
    }
    // `stale` (the list, 2026-12-03: its counts and times over every experiment take the worker a few seconds): a kept answer of an earlier
    // signature is answered at once, marked stale, while the new one is counted behind it; the first ask waits
    async function ask(key, query, { stale = false } = {}) {
        const { entry } = await state.catalog().get();
        const sig = signature(entry.etag);
        const hit = kept.get(key);
        if (hit && hit.sig === sig) return hit;
        const bk = `${sig}|${key}`;
        if (!busy.has(bk)) {
            busy.set(bk, state.experiments({ ...query, sig, tag: entry.etag }, entry).then((a) => {
                const out = { sig, code: a.code, body: String(a.body) };
                if (a.code === 200) { kept.delete(key); kept.set(key, out); if (kept.size > KEPT) kept.delete(kept.keys().next().value); }
                return out;
            }).finally(() => busy.delete(bk)));
        }
        if (stale && hit) { busy.get(bk).catch(() => {}); return { ...hit, stale: true }; }
        return busy.get(bk);
    }
    const send = (res, code, body) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); return res.end(body); };

    // THE UPDATE LOG (2026-12-03): merged into the list here, on this thread (lib/experiments.js loadLog, kept per mtime / size), so a new
    // log line is seen at once and never makes the worker count the arms again; the merged answer is kept per (counts, log) pair
    let merged = { key: null, body: null };
    function withLog(out) {
        const key = `${out.sig}|${X.logKey()}|${out.stale ? 'stale' : ''}`;   // out.sig moves with the registry too
        if (merged.key === key) return merged.body;
        const list = JSON.parse(out.body), v = X.logView(X.loadLog(), X.load());
        const none = { count: 0, entries: [] };
        // the current summary: the registry's, or a newer one posted in the log (an entry written by hand, not through the CLI)
        const current = (e, log) => {
            const x = ((log && log.entries) || []).find((y) => y.summary);
            return x && (!e.summary_at || !(Date.parse(e.summary_at) >= Date.parse(x.at))) ? { summary: x.summary, summary_at: x.at } : {};
        };
        const body = JSON.stringify({ ...list, ...(out.stale ? { stale: true } : {}), experiments: (list.experiments || []).map((e) => { const log = v.byId[e.id] || none; return { ...e, ...current(e, log), log }; }),
            log: { other: v.other, skipped: v.skipped, count: v.count, cap: X.LOG_CAP } });
        merged = { key, body };
        return body;
    }
    ctx.route({ method: 'GET', path: '/api/experiments', handle: async (req, res) => {
        try {
            const sp = new URL(String(req.url), 'http://x').searchParams;
            if ([...sp.keys()].length) return json(res, 400, { error: 'the list takes no parameters' });
            const out = await ask('list', {}, { stale: true });
            if (out.code !== 200) return send(res, out.code, out.body);
            return send(res, 200, withLog(out));
        } catch (err) { console.error('/api/experiments failed:', err); return json(res, 500, { error: err.message }); }
    } });

    ctx.route({ method: 'GET', path: '/api/experiments/grid', handle: async (req, res) => {
        try {
            const sp = new URL(String(req.url), 'http://x').searchParams;
            const id = sp.get('id');
            if (!id || !ID.test(id) || [...sp.keys()].some((k) => k !== 'id') || sp.getAll('id').length !== 1) return json(res, 400, { error: 'name one experiment: id=<its id in the registry>' });
            const e = X.load().experiments.find((x) => x.id === id);
            if (!e) return json(res, 404, { error: 'no such experiment in the registry' });
            if (!e.grid) return json(res, 404, { error: 'this experiment has no grid' });
            const out = await ask(`grid:${id}`, { id });
            if (out.code !== 200) return send(res, out.code, out.body);
            return send(res, 200, JSON.stringify(OG.liveGrid(JSON.parse(out.body), { taskDir })));
        } catch (err) { console.error('/api/experiments/grid failed:', err); return json(res, 500, { error: err.message }); }
    } });
};
