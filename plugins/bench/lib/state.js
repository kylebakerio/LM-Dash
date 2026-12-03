'use strict';
// The bench plugin's long-lived objects, made once and shared by its routes and timers -- and, until each piece has
// left server4.js, by the code there that still uses them (TRANSITIONAL-BENCH). Moved out of server4.js 2026-11-26.
//   queue()        lib/queue.js over the shared database (codebench tools/queue_runner.py runs its items); the Auto
//                  queue enqueues into the same instance
//   catalog()      the Models catalog's prebuilt answer (lib/catalogcache.js, 2026-10-06): the bytes, their
//                  brotli/gzip forms and an ETag, rebuilt only when lib/models.js catalogSignature() says an input
//                  changed. Built on a worker thread (lib/catalogworker.js, 2026-10-21) and never inside a request once
//                  there is an answer; `build` is the same build on this thread, used only if the worker fails.
//   strengthBoot() strength ranges from a cluster bootstrap (2026-10-25, lib/strengthboot.js): refits over resampled
//                  task groups, in a child process at nice 19 on its own timer, reading the catalog already held (peek:
//                  never a build); a new answer is cached and the catalog rebuilt so it carries it
//   aqCatalog()    the catalog as the Auto queue's planner reads it (parsed once per ETag)
//   rowsGrid(), queueGrid()   the grid of any rows' answer (lib/rowsgrid.js, 2026-11-30) and the queue's (lib/queuegrid.js), from the catalog's worker thread
//   experiments()  the Experiments page's registry with its arms' counts, or one experiment's grid (lib/experiments.js, 2026-12-03), the same way
//   refillTimer()  the Auto queue's continuous refill and lane floor (lib/autoqueue.js, 2026-10-15 / 10-21): OFF unless
//                  logs/autoqueue.json enables them; the timer only looks at the settings once a minute
// configure() hands over the core services these read: topology() (this machine's cards) and modelRoots() (where
// the gguf files are).
const core = require('./core');

const deps = { topology: () => null, modelRoots: () => [] };
let q = null, cat = null, worker = null, boot = null, refill = null, tasksKept = null;
let aqMemo = { etag: null, obj: null };

function configure(d) {
    Object.assign(deps, d || {});
    queue();   // the Auto queue needs its queue before its first call
}
function queue() {
    if (!q) {
        q = require('./queue').createQueue({ topology: () => deps.topology() });
        require('./autoqueue').setQueue(q);
    }
    return q;
}
function catalog() {
    if (cat) return cat;
    const modelsModel = require('./models');
    const modelScan = core.lib('modelscan');
    const strengthBootModel = require('./strengthboot');
    worker = require('./catalogworker').createCatalogWorker({ roots: () => deps.modelRoots() });
    cat = require('./catalogcache').createCatalogCache({
        signature: () => modelsModel.catalogSignature(),
        buildPacked: () => worker.build(),
        onError: (err) => console.warn('/api/models/catalog: worker build failed, building on the server thread:', err.message),
        build: async () => {
            let out = modelsModel.listModels({ fresh: true });
            // diskBytes for local models whose runs never recorded a model_path (lib/modelscan.js)
            try { out = modelScan.fillDiskBytes(out, await modelScan.scanModelDirs(deps.modelRoots()), (p) => modelsModel.canonicalModel(p).key); }
            catch (err) { console.warn('/api/models/catalog: disk sizes from the model scan failed:', err.message); }
            return strengthBootModel.attach(out);   // the cached strength bootstrap, as the worker's build carries it
        },
    });
    return cat;
}
// GET /api/models/tasks, as JSON text: built on the catalog's thread, kept, refreshed behind the requests; on this thread
// only when that thread fails (lib/catalogworker.js TASK HISTORY)
function tasksText() {
    if (!tasksKept) {
        catalog();   // the worker
        tasksKept = require('./catalogcache').createKept({
            build: () => worker.tasks().catch((err) => {
                console.warn('/api/models/tasks: worker failed, building on the server thread:', err.message);
                return JSON.stringify(require('./models').taskHistory());
            }),
            onError: (err) => console.warn('/api/models/tasks:', err.message),
        });
    }
    return tasksKept();
}
function strengthBoot() {
    if (!boot) boot = require('./strengthboot').createStrengthBoot({
        catalog: () => { const e = catalog().peek(); return e ? { body: e.body, inputs: e.sig && e.sig.inputs } : null; },
        onDone: () => { catalog().rebuild().catch((err) => console.warn('catalog rebuild after the strength bootstrap failed:', err.message)); },
    });
    return boot;
}
async function aqCatalog() {
    const { entry } = await catalog().get();
    if (aqMemo.etag !== entry.etag) aqMemo = { etag: entry.etag, obj: JSON.parse(entry.body.toString('utf-8')) };
    return aqMemo.obj;
}
const aqCatalogEtag = () => aqMemo.etag;
// GET /api/queue-grid: the queue as a grid (lib/queuegrid.js), from the same worker; on this thread only when it fails
function queueGrid(entry) {
    catalog();
    const RG = require('./rowsgrid');
    return RG.answerVia(null, entry, { worker: worker && { rowsGrid: (_ask, e) => worker.queueGrid(e) }, warn: (m) => console.warn(m.replace('/api/rows-grid', '/api/queue-grid')), local: async () => {
        const Database = require('better-sqlite3');
        const db = new Database(core.lib('db').DB_PATH, { readonly: true, fileMustExist: true });
        try { const { L, N } = await RG.uiModules(); return await require('./queuegrid').answer({ catalog: await aqCatalog(), L, N, db, breathe: () => new Promise((done) => setImmediate(done)) }); } finally { try { db.close(); } catch { /* closed */ } }
    } });
}
// GET /api/rows-grid: `entry` is the catalog's kept answer (catalog().get()); on this thread only when the worker fails
function rowsGrid(ask, entry) {
    catalog();   // the worker
    return require('./rowsgrid').answerVia(ask, entry, { worker, local: async () => {
        const Database = require('better-sqlite3');
        const db = new Database(core.lib('db').DB_PATH, { readonly: true, fileMustExist: true });
        try {
            const RG = require('./rowsgrid');
            return await RG.answer(ask, { catalog: await aqCatalog(), ...(await RG.uiModules()), db,
                breathe: () => new Promise((done) => setImmediate(done)) });
        } finally { try { db.close(); } catch { /* closed */ } }
    } });
}
// GET /api/experiments, /api/experiments/grid: lib/experiments.js answer(), on the catalog's worker; on this thread only when it fails
function experiments(query, entry) {
    catalog();   // the worker
    const RG = require('./rowsgrid');
    return RG.answerVia(query, entry, { worker: worker && { rowsGrid: (q, e) => worker.experiments(q, e) }, warn: (m) => console.warn(m.replace('/api/rows-grid', '/api/experiments')), local: async () => {
        const Database = require('better-sqlite3');
        const db = new Database(core.lib('db').DB_PATH, { readonly: true, fileMustExist: true });
        try { const { L } = await RG.uiModules(); return await require('./experiments').answer(query, { catalog: await aqCatalog(), L, db }); } finally { try { db.close(); } catch { /* closed */ } }
    } });
}
function refillTimer() {
    if (!refill) refill = require('./autoqueue').startRefillTimer({ catalog: aqCatalog });
    return refill;
}
function stop() {
    if (refill) refill.stop();
    if (boot) boot.stop();
}
module.exports = { configure, queue, catalog, tasksText, rowsGrid, queueGrid, experiments, strengthBoot, aqCatalog, aqCatalogEtag, refillTimer, stop };
