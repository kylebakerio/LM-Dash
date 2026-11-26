'use strict';
// codebench, the quality benchmarks (lib/codebench.js): the Bench tab's codebench views -- result dirs and runs,
// the Live view (live state, per-task t/s, the queue item behind a battery, the odds), the transcript viewer, the
// task context panel and battery controls. Moved from server4.js 2026-11-26.
const { json } = require('./http');

module.exports = function codebenchRoutes(ctx, state) {
    const codebenchModel = require('../lib/codebench');
    const autoqueueModel = require('../lib/autoqueue');
    const liveOddsModel = require('../lib/liveodds');
    // per-task t/s of a live state / task snapshot: server4.js's tap / slots / request-log book until the lanes move
    const tpsOf = (l) => ctx.codebenchTps(l);   // TRANSITIONAL-BENCH

    ctx.route({ prefix: '/api/codebench/', handle: async (req, res) => {
        const cbUrl = new URL(req.url, 'http://x'); const cbQ = cbUrl.searchParams; const cbPath = cbUrl.pathname;
        const cbJson = (code, obj) => json(res, code, obj);
        const body = async () => JSON.parse(await ctx.parseBody(req));
        try {
            if (cbPath === '/api/codebench/runs' && req.method === 'GET') return cbJson(200, { runs: codebenchModel.listRuns() });
            if (cbPath === '/api/codebench/run' && req.method === 'GET') return cbJson(200, codebenchModel.getRun(cbQ.get('dir') || ''));
            if (cbPath === '/api/codebench/result' && req.method === 'GET') return cbJson(200, codebenchModel.getResult(cbQ.get('dir') || '', cbQ.get('task') || ''));
            if (cbPath === '/api/codebench/tasks' && req.method === 'GET') return cbJson(200, await codebenchModel.listTasks());
            if (cbPath === '/api/codebench/models' && req.method === 'GET') return cbJson(200, { runner: cbQ.get('runner') || '', models: await codebenchModel.listModels(cbQ.get('runner') || '') });
            if (cbPath === '/api/codebench/live' && req.method === 'GET') {
                const l = codebenchModel.live({ battery: cbQ.get('battery') || undefined });   // ?battery=<dir>: live view's lane switcher
                try { l.tps = tpsOf(l); } catch (err) { console.error('[tps]', err.message); l.tps = null; }   // per-task t/s; SSE snapshots do not carry it
                // the queue item running this battery: its question, Kyle's note and its own notes, for the top of the Live view
                try { l.queue_item = l.running && l.battery && l.battery.name ? state.queue().runningFor(l.battery.name) : null; } catch (err) { console.error('[queue item]', err.message); l.queue_item = null; }
                return cbJson(200, l);
            }
            // Live view: each task's /100 difficulty, strength points and this battery's config's predicted P(solve), from the
            // Models page's fit (lib/liveodds.js; 2026-10-24). ?battery=<dir>&level=<prompt level>&tasks=a,b,c
            if (cbPath === '/api/codebench/odds' && req.method === 'GET') {
                try {
                    const battery = String(cbQ.get('battery') || '');
                    const tasks = String(cbQ.get('tasks') || '').split(',').map((t) => t.trim()).filter(Boolean).slice(0, 500);
                    const [catalog, L] = await Promise.all([state.aqCatalog(), autoqueueModel.leaderboardModule()]);
                    let item = null;
                    try {
                        const r = battery ? state.queue().open().prepare("SELECT id FROM queue_items WHERE label=? OR result_dir LIKE ? ORDER BY id DESC LIMIT 1").get(battery, '%/' + battery) : null;
                        if (r) item = state.queue().get(r.id);
                    } catch { item = null; }
                    return cbJson(200, liveOddsModel.liveOdds({ battery, tasks, level: cbQ.get('level') || '' },
                        { catalog, etag: state.aqCatalogEtag(), L, queue: state.queue(), item }));
                } catch (err) { console.error('[odds]', err.message); return cbJson(500, { error: err.message }); }
            }
            if (cbPath === '/api/codebench/start' && req.method === 'POST') {
                let b; try { b = await body(); } catch { return cbJson(400, { error: 'Invalid JSON' }); }
                try { return cbJson(200, codebenchModel.start(b)); } catch (err) { return cbJson(409, { error: err.message }); }
            }
            // One task's transcript as normalised events (lib/codebench.js parseTranscript): {task, runner, events[], stats,
            // total, returned, truncated, next_from}. `from` is an event index so the Live view polls only what is new.
            if (cbPath === '/api/codebench/transcript' && req.method === 'GET') return cbJson(200, codebenchModel.getTranscript(cbQ.get('dir') || '', cbQ.get('task') || '', { from: cbQ.get('from'), limit: cbQ.get('limit'), which: cbQ.get('which') }));
            // Everything a reader needs to understand one task: `run.py --show <id> --json` (prompt levels, probes, the
            // hidden tests' case titles, the expected failure modes).
            if (cbPath === '/api/codebench/task' && req.method === 'GET') return cbJson(200, await codebenchModel.getTaskInfo(cbQ.get('id') || ''));
            if (cbPath === '/api/codebench/cases' && req.method === 'GET') return cbJson(200, { task: cbQ.get('task') || '', results: codebenchModel.listTaskCases(cbQ.get('task') || '') });
            // The task page's run list (2026-10-27): every run of one problem (`T`, `T@L3`, `T+bonus`) across the result
            // dirs, each opening in Live by its dir + result file (lib/codebench.js listTaskRuns)
            if (cbPath === '/api/codebench/attempts' && req.method === 'GET') return cbJson(200, { task: cbQ.get('task') || '', runs: codebenchModel.listTaskRuns(cbQ.get('task') || '') });
            // Side experiments (Bench -> codebench -> Experiments): result JSONs carrying a verify-on-fail block. Never
            // part of mainline scoring.
            if (cbPath === '/api/codebench/experiments/verify' && req.method === 'GET') return cbJson(200, { rows: codebenchModel.listVerifyRuns() });
            // Battery control per harness/CONTROL.md: the UI writes <out>/control.json, run.py polls it between tasks.
            // Works for an adopted battery too -- the files are the contract.
            if (cbPath === '/api/codebench/pause' && req.method === 'POST') return cbJson(200, codebenchModel.pause({ battery: cbQ.get('battery') || undefined }));
            if (cbPath === '/api/codebench/resume' && req.method === 'POST') return cbJson(200, codebenchModel.resume({ battery: cbQ.get('battery') || undefined }));
            if (cbPath === '/api/codebench/stop' && req.method === 'POST') {
                let sbody = {}; try { const raw = await ctx.parseBody(req); if (raw && String(raw).trim()) sbody = JSON.parse(raw); } catch { sbody = {}; }   // no body = the old call = stop after the current task
                return cbJson(200, codebenchModel.stop({ mode: sbody.mode, battery: sbody.battery || cbQ.get('battery') || undefined }));
            }
            // One finished task in the live snapshot's own shape (lib/codebench.js taskSnapshot: result JSON + transcript),
            // so ui/benchmarks/live.js draws it with the running task's code (2026-09-30). Read-only; `tps` as on /live.
            if (cbPath === '/api/codebench/task-snapshot' && req.method === 'GET') {
                const ts = codebenchModel.taskSnapshot(cbQ.get('battery') || cbQ.get('dir') || '', cbQ.get('task') || '');
                try { ts.tps = tpsOf(ts); } catch (err) { console.error('[tps]', err.message); ts.tps = null; }
                return cbJson(200, ts);
            }
            return cbJson(404, { error: 'unknown codebench route' });
        } catch (err) { return cbJson(400, { error: err.message }); }
    } });
};
