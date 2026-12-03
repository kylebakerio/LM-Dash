'use strict';
// The Models catalog built on a WORKER THREAD (2026-10-21, Kyle: "trying to load #models on lab.kylebaker.io is just
// stuck loading forever"; lab.* was the dashboard until 2026-10-22, ai.* now). listModels() is synchronous and takes
// 0.5-4 s warm, 5-7 s cold (every battery's results, the whole request table, 5.4 MB of JSON); on the server's one
// thread that froze every other request for as long.
// Here it runs on its own thread with its own copies of lib/models.js's file caches, which stay warm between builds
// because the thread stays up. The thread hands back the packed answer (lib/catalogcache.js packAll: body, brotli,
// gzip, ETag), so the server thread only stores bytes.
//
// One file, two sides: required by the server it exports createCatalogWorker(); started as a worker it builds.
// The build is the one server4.js always ran: listModels({ fresh: true }), then the disk sizes from the model scan, then
// (2026-10-25) the cached strength bootstrap (lib/strengthboot.js attach).
//
// TASK HISTORY TOO (2026-11-30, Kyle: the Lab "just said 'no live state' forever"): GET /api/models/tasks (the Live view's
// per-task baselines) is the same index, and it was built on the server's thread, every five minutes per open Live view:
// the whole dashboard stood still for 40-55 s each time. `ask: 'tasks'` builds it here, on the index this thread keeps warm.
//
// THE GRID OF ANY ROWS TOO (2026-11-30, GET /api/rows-grid, lib/rowsgrid.js): a fit of the whole catalog and the counting of its rows'
// runs, over a second of them. `ask: 'rows-grid'` carries the ETag of the catalog the server serves; this thread keeps the bytes of its
// last build and parses them when first asked, and is handed the bytes ({ need: 'catalog' }, then `catalog`) when the ETag is not its
// own (it has just been replaced, or the server built the catalog itself). One thread for all of it: a question behind a build waits.
// THE EXPERIMENTS TOO (2026-12-03, lib/experiments.js): `ask: 'experiments'` -- the registry's counts or one experiment's grid, on the same catalog.

const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');

const ROLE = 'models-catalog-build';

if (!isMainThread && workerData && workerData.role === ROLE) {
    const modelsModel = require('./models');
    const modelScan = require('./core').lib('modelscan');
    const { packAll } = require('./catalogcache');
    const strengthBoot = require('./strengthboot');   // the cached strength bootstrap, carried by the catalog (2026-10-25)
    let held = null;        // { etag, body (bytes), obj (parsed on the first rows-grid question) } of the last catalog
    // `ask: 'rows-grid'` (a question) and `ask: 'queue-grid'` (the queue as a grid, lib/queuegrid.js: Kyle 2026-11-30): the same catalog
    async function grid(kind, { etag, query, catalog }) {
        if (catalog) held = { etag, body: Buffer.from(catalog.buffer, catalog.byteOffset, catalog.byteLength), obj: null };
        if (!held || held.etag !== etag) return { need: 'catalog' };
        if (!held.obj) held.obj = JSON.parse(held.body.toString('utf-8'));   // exactly what the server serves, and the fits are kept with it
        const RG = require('./rowsgrid'), { L, C, N } = await RG.uiModules();
        const Database = require('better-sqlite3');
        const db = new Database(require('./core').lib('db').DB_PATH, { readonly: true, fileMustExist: true });
        try {
            const a = kind === 'queue-grid' ? await require('./queuegrid').answer({ catalog: held.obj, L, N, db })
                : kind === 'experiments' ? await require('./experiments').answer(query, { catalog: held.obj, L, db })
                    : await RG.answer(query, { catalog: held.obj, L, C, db });
            return { grid: { code: a.code, etag: a.etag || null, body: Buffer.from(a.body) } };
        }
        finally { try { db.close(); } catch { /* closed */ } }
    }
    parentPort.on('message', async ({ id, roots, ask, etag, query, catalog }) => {
        const t0 = Date.now();
        try {
            if (ask === 'rows-grid' || ask === 'queue-grid' || ask === 'experiments') return parentPort.postMessage({ id, ok: true, ...(await grid(ask, { etag, query, catalog })), ms: Date.now() - t0 });
            if (ask === 'tasks') return parentPort.postMessage({ id, ok: true, text: JSON.stringify(modelsModel.taskHistory()), ms: Date.now() - t0 });
            let out = modelsModel.listModels({ fresh: true });
            // diskBytes for local models whose runs never recorded a model_path (lib/modelscan.js)
            try { out = modelScan.fillDiskBytes(out, await modelScan.scanModelDirs(roots || []), (p) => modelsModel.canonicalModel(p).key); }
            catch (err) { console.warn('/api/models/catalog: disk sizes from the model scan failed:', err.message); }
            strengthBoot.attach(out);   // `strengthBootstrap`: the ranges the pages apply (ui/shared/leaderboard.js fitFor)
            const p = await packAll(out);
            held = { etag: p.etag, body: p.body, obj: null };
            parentPort.postMessage({ id, ok: true, body: p.body, br: p.br, gzip: p.gzip, etag: p.etag, ms: Date.now() - t0 });
        } catch (err) {
            parentPort.postMessage({ id, ok: false, error: (err && err.stack) || String(err) });
        }
    });
}

const asBuffer = (u8) => (Buffer.isBuffer(u8) ? u8 : Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength));

/**
 * createCatalogWorker({ roots }) -> { build() -> Promise<{ body, br, gzip, etag, ms }>, tasks() -> Promise<string>,
 * rowsGrid(ask, { etag, body }), queueGrid({ etag, body }) -> Promise<{ code, body (bytes), etag }>, stop() }.
 * tasks(): the task history (lib/models.js taskHistory) as JSON text. rowsGrid(): the grid of any rows (lib/rowsgrid.js answer) of the
 * catalog whose ETag and bytes the caller serves. queueGrid(): the queue as a grid (lib/queuegrid.js answer).
 * roots: the model dirs to scan for disk sizes (or a function returning them, read per build). The thread is started on
 * the first build and kept; if it dies or a build takes longer than timeoutMs it is replaced on the next one.
 * `file` / `role` are for the test (a stand-in worker); the server uses the defaults.
 */
function createCatalogWorker({ roots = [], timeoutMs = 180000, file = __filename, role = ROLE } = {}) {
    let w = null, seq = 0;
    const waiting = new Map();
    // the builds sent to `me` (a replaced thread's exit must not fail the builds of the one after it)
    const failAll = (err, me = null) => { for (const [id, p] of waiting) { if (me && p.me !== me) continue; clearTimeout(p.timer); waiting.delete(id); p.reject(err); } };
    function spawn() {
        const me = new Worker(file, { workerData: { role } });
        me.on('message', (m) => {
            const p = waiting.get(m && m.id); if (!p) return;
            waiting.delete(m.id); clearTimeout(p.timer);
            if (!m.ok) return p.reject(new Error('catalog worker: ' + m.error));
            if (typeof m.text === 'string') return p.resolve(m.text);
            if (m.need) return p.resolve({ need: m.need });
            if (m.grid) return p.resolve({ code: m.grid.code, etag: m.grid.etag, body: asBuffer(m.grid.body) });
            p.resolve({ body: asBuffer(m.body), br: asBuffer(m.br), gzip: asBuffer(m.gzip), etag: m.etag, ms: m.ms });
        });
        me.on('error', (err) => { if (w === me) w = null; failAll(err, me); });
        me.on('exit', (code) => { if (w === me) w = null; failAll(new Error(`catalog worker exited (${code})`), me); });
        me.unref();   // never keeps the process alive on its own
        return me;
    }
    function send(extra) {
        if (!w) w = spawn();
        const me = w, id = ++seq;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                waiting.delete(id);
                if (w === me) w = null;
                me.terminate().catch(() => {});
                reject(new Error(`catalog worker: no answer in ${Math.round(timeoutMs / 1000)} s`));
            }, timeoutMs);
            if (timer.unref) timer.unref();
            waiting.set(id, { resolve, reject, timer, me });
            me.postMessage({ id, ...extra });
        });
    }
    const build = () => send({ roots: typeof roots === 'function' ? roots() : roots });
    const tasks = () => send({ ask: 'tasks' });
    const queueGrid = (entry) => ask('queue-grid', null, entry);
    const rowsGrid = (query, entry) => ask('rows-grid', query, entry);
    const experiments = (query, entry) => ask('experiments', query, entry);   // lib/experiments.js answer() (2026-12-03)
    async function ask(kind, query, { etag, body }) {
        const first = await send({ ask: kind, etag, query });
        const out = first.need ? await send({ ask: kind, etag, query, catalog: body }) : first;
        if (out.need) throw new Error('catalog worker: it wants a catalog it has just been handed');
        return out;
    }
    function stop() { const me = w; w = null; failAll(new Error('catalog worker stopped')); return me ? me.terminate() : Promise.resolve(); }
    return { build, tasks, rowsGrid, queueGrid, experiments, stop };
}

module.exports = { createCatalogWorker, ROLE };
