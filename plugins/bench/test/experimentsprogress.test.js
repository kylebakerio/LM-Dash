'use strict';
// THE EXPERIMENTS' SUMMARY CARDS (2026-12-03). Kyle 12-03: "the experiment grids all being expanded on one giant page is unwieldy. summary
// cards with percent complete and estimated time remaining are necessary, clicking in opens the grid." lib/experiments.js (progress: done,
// upcoming, held, percent; etaFor over lib/queue.js's own estimates and lane clocks), routes/experiments.js, ui/benchmarks/experiments.js
// (#lab/experiments: the cards; #lab/experiments/<id>: one experiment), ui/routes.js. Synthetic names only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'expprog-'));
process.env.OFFICIAL_ORDER_FILE = path.join(TMP, 'no-order.json');
process.env.BENCH_DB = path.join(TMP, 'bench.sqlite');
process.env.OFFICIAL_BOARD_FILE = path.join(TMP, 'official-board.json');
process.env.OFFICIAL_GRID_FILE = path.join(TMP, 'official-grid.json');
process.env.EXPERIMENTS_FILE = path.join(TMP, 'experiments.json');
process.env.EXPERIMENTS_LOG_FILE = path.join(TMP, 'experiments-log.jsonl');
test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));
const X = require('../lib/experiments');

const H = 3600000, NOW = Date.parse('2026-12-03T10:00:00Z');
const row = (id, lane, status, hours, o = {}) => ({ id, lane, status, label: o.label || `x-${id}`, started_at: o.started_at || null, est: hours == null ? null : { hours } });

test('time remaining: per lane, the last of the experiment\'s items done after everything ahead of it (the running one\'s remainder first); lanes in parallel, the slowest bounds it', () => {
    const rows = [
        row(1, 'gpu', 'running', 0.5),                 // someone else's, 30 min left
        row(2, 'gpu', 'pending', 1),                   // someone else's, ahead of ours
        row(3, 'gpu', 'pending', 2, { label: 'mine-a' }),
        row(4, 'gpu', 'pending', 5),                   // after ours: not ours to wait for
        row(5, '4090', 'running', 1, { label: 'mine-b' }),
        row(6, '4090', 'pending', 1.5, { label: 'mine-c' }),
    ];
    const mine = (r) => /^mine-/.test(r.label);
    const e = X.etaFor(rows, mine, { now: NOW });
    assert.equal(e.lane, 'gpu'); assert.equal(e.seconds, 3.5 * 3600); assert.equal(e.at, '2026-12-03T13:30:00Z');
    assert.deepEqual(e.lanes, { gpu: '2026-12-03T13:30:00Z', 4090: '2026-12-03T12:30:00Z' });
    assert.deepEqual([e.items, e.unknown, e.lower], [3, 0, false]);
});

test('time remaining: held items and a paused lane\'s are left out (no clock), an item ahead without an estimate makes it a lower bound, one of ours without an estimate is counted apart', () => {
    const rows = [
        row(1, 'gpu', 'paused', 9, { label: 'mine-held' }),
        row(2, 'gpu', 'pending', null),                 // no estimate, ahead of ours
        row(3, 'gpu', 'pending', 1, { label: 'mine-a' }),
        row(4, 'rocm1', 'pending', 4, { label: 'mine-paused-lane' }),
        row(5, '3060', 'pending', null, { label: 'mine-unknown' }),
    ];
    const e = X.etaFor(rows, (r) => /^mine-/.test(r.label), { now: NOW, pausedLanes: new Set(['rocm1']) });
    assert.equal(e.lane, 'gpu'); assert.equal(e.seconds, 3600); assert.equal(e.lower, true, 'something ahead of it has no estimate: at least');
    assert.equal(e.unknown, 1); assert.equal(e.items, 2, 'the held one and the paused lane\'s are not upcoming');
    assert.deepEqual(Object.keys(e.lanes), ['gpu']);
    assert.equal(X.etaFor([row(1, 'gpu', 'paused', 1, { label: 'mine' })], () => true, { now: NOW }).at, null, 'nothing upcoming: no time');
});

test('the start estimate: per lane, our first queued item starts when everything ahead of it is done (the running one\'s remainder first); over lanes, the earliest; how many items are ahead', () => {
    const rows = [
        row(1, 'gpu', 'running', 0.5),                       // 30 min left
        row(2, 'gpu', 'pending', 1),
        row(3, 'gpu', 'pending', 2, { label: 'mine-a' }),    // starts at +1.5 h, 2 ahead
        row(4, '4090', 'pending', 3),
        row(5, '4090', 'pending', 1, { label: 'mine-b' }),   // starts at +3 h, 1 ahead
        row(6, '3060', 'pending', null),
        row(7, '3060', 'pending', 1, { label: 'mine-c' }),   // starts after an item with no estimate: no earlier than now
    ];
    const e = X.etaFor(rows.slice(0, 5), (r) => /^mine-/.test(r.label), { now: NOW });
    assert.deepEqual(e.start, { at: '2026-12-03T11:30:00Z', seconds: 5400, lane: 'gpu', ahead: 2, lower: false });
    const f = X.etaFor(rows, (r) => /^mine-/.test(r.label), { now: NOW });
    assert.deepEqual([f.start.lane, f.start.seconds, f.start.ahead, f.start.lower], ['3060', 0, 1, true], 'the earliest, marked as a lower bound');
    assert.equal(X.etaFor([row(1, 'gpu', 'running', 1, { label: 'mine' })], () => true, { now: NOW }).start, null, 'nothing of ours waiting: no start');
});

test('an experiment\'s state comes from the queue: active (one of its runs is running), waiting (queued, none running), held (only held ones left), else as registered; nothing queued for a running one says so', () => {
    const p = (o) => ({ done: 1, passed: 1, upcoming: 0, running: 0, held: 0, total: 1, pct: 100, ...o });
    const grid = { arms: [] };
    assert.equal(X.stateOf({ status: 'running', grid }, p({ upcoming: 3, running: 1 })), 'active');
    assert.equal(X.stateOf({ status: 'queued', grid }, p({ upcoming: 2 })), 'waiting');
    assert.equal(X.stateOf({ status: 'running', grid }, p({ held: 4 })), 'held');
    assert.equal(X.stateOf({ status: 'running', grid }, p({})), 'idle');
    assert.equal(X.stateOf({ status: 'done', grid }, p({ upcoming: 2, running: 1 })), 'done', 'the registry\'s done and stopped stand');
    assert.equal(X.stateOf({ status: 'stopped', grid }, p({ upcoming: 2 })), 'stopped');
    assert.equal(X.stateOf({ status: 'running', grid: null }, null), 'side', 'no grid: not on the queue');
});

// ------------------------------------------------------------------------------------------------ percent complete
function fixture(file = process.env.BENCH_DB) {
    fs.rmSync(file, { force: true });
    const Database = require('better-sqlite3');
    const db = new Database(file);
    db.exec(`CREATE TABLE runs (result_path TEXT, battery TEXT, task TEXT, prompt_level TEXT, status TEXT, wall_s REAL, timeout_s REAL, started_at TEXT, launch_command TEXT, model_path TEXT, n_ctx INTEGER, excluded INTEGER, build_info TEXT, runner TEXT, runner_model TEXT,
        tokens_in INTEGER, tokens_out INTEGER, tool_calls INTEGER, assertions_passed INTEGER, assertions_total INTEGER, indexed_at TEXT);
        CREATE TABLE queue_items (id INTEGER PRIMARY KEY, lane TEXT, position REAL, status TEXT, kind TEXT DEFAULT 'run', label TEXT, runner TEXT, model TEXT, launch_cmd TEXT, env_json TEXT, tasks_json TEXT, resolved_tasks_json TEXT, task_source_json TEXT, started_at TEXT, result_dir TEXT, updated_at TEXT);
        CREATE TABLE queue_lanes (lane TEXT PRIMARY KEY, paused INTEGER NOT NULL DEFAULT 0);
        INSERT INTO queue_lanes VALUES ('local-gpu', 0), ('local-rocm1', 1);`);
    const run = (bat, task, status = 'pass') => db.prepare('INSERT INTO runs VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(`results/${bat}/${task}.json`, bat, task, 'L2', status, 600, 7200, '2026-12-01T00:00:00Z', 'x', '/m/a.gguf', 4096, 0, 'b', 'opencode', null, 1, 1, 1, 1, 1, 'i');
    let q = 0;
    const item = (label, tasks, status = 'pending', lane = 'local-gpu') => db.prepare('INSERT INTO queue_items (id, lane, position, status, kind, label, runner, model, launch_cmd, env_json, tasks_json, started_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(++q, lane, q, status, 'run', label, 'opencode', 'm', '/o/e/build/bin/llama-server -m /m/a.gguf -c 4096', '{}', JSON.stringify(tasks), status === 'running' ? '2026-12-03T09:00:00Z' : null, 'u');
    return { db, run, item };
}
const READ = { readResult: () => null, members: () => null };

test('percent complete counts problem attempts, the grid\'s units: finished / (finished + queued and running); held items and a paused lane\'s are "held", not upcoming', () => {
    const { db, run, item } = fixture();
    try {
        run('arm-a-1', 'p1'); run('arm-a-2', 'p2', 'fail');
        item('arm-a-run', ['p3'], 'running');                 // 1 running
        item('arm-a-next', ['p4', 'p5']);                     // 2 upcoming
        item('arm-a-held', ['p6', 'p7'], 'paused');           // 2 held
        item('arm-a-off', ['p8'], 'pending', 'local-rocm1');  // 1 on a paused lane: held
        item('other-1', ['p1']);
        const reg = X.normalise({ experiments: [{ id: 'e', title: 'E', status: 'running', grid: { arms: [{ label: 'A', battery_like: ['arm-a-%'] }] } }] });
        const g = X.buildGrid(reg.experiments[0], { db, readers: READ, order: null, exists: () => false });
        const p = X.progressOf(g);
        assert.deepEqual(p, { done: 2, passed: 1, upcoming: 3, running: 1, held: 3, total: 5, pct: 40, refs: 0 });
        assert.equal(X.progressOf({ rows: [] }).pct, null, 'nothing done or queued: no percent');
    } finally { db.close(); }
});

test('reference arms (shown for comparison) count in no progress, no held, no time and no state: the experiment\'s own arms do; all of them references: as before', () => {
    const { db, run, item } = fixture();
    try {
        run('ref-1', 'p1'); run('ref-2', 'p2'); run('own-1', 'p1', 'fail');
        item('ref-run', ['p3'], 'running');                 // a reference's running item: not "active"
        item('own-next', ['p4', 'p5']);                     // the experiment's own: 2 upcoming
        item('ref-next', ['p6']);
        item('ref-held', ['p7'], 'paused'); item('own-held', ['p8'], 'paused');
        const reg = X.normalise({ experiments: [{ id: 'e', title: 'E', status: 'running', grid: { arms: [{ label: 'Own', battery_like: ['own-%'] }, { label: 'Ref', reference: true, battery_like: ['ref-%'] }, { label: 'Bad', reference: 'yes', battery_like: ['x-%'] }] } }] });
        const e = reg.experiments[0];
        assert.deepEqual(e.grid.arms.map((a) => [a.label, !!a.reference]), [['Own', false], ['Ref', true], ['Bad', false]]);
        assert.match(e.errors.join(), /arm "Bad": reference/);
        const g = X.buildGrid(e, { db, readers: READ, order: null, exists: () => false });
        assert.deepEqual(g.rows.map((r) => !!r.reference), [false, true, false], 'the grid still shows it, marked');
        const p = X.progressOf(g);
        assert.deepEqual(p, { done: 1, passed: 0, upcoming: 2, running: 0, held: 1, total: 3, pct: 33, refs: 1 });
        assert.equal(X.stateOf(e, p), 'waiting', 'the reference\'s running item does not make it active');
        assert.deepEqual(X.runningOf(g), [], 'nor is it a "running now" line');
        const rows = [{ id: 1, lane: 'local-gpu', status: 'running', label: 'ref-run', est: { hours: 1 } }, { id: 2, lane: 'local-gpu', status: 'pending', label: 'own-next', est: { hours: 1 } },
            { id: 3, lane: 'local-gpu', status: 'pending', label: 'ref-next', est: { hours: 5 } }];
        const eta = X.etaFor(rows, X.itemsOf(g), { now: NOW });
        assert.deepEqual([eta.items, eta.seconds, eta.start.ahead], [1, 7200, 1], 'only its own item is waited for (the reference ahead of it still takes its lane time)');
        const all = X.normalise({ experiments: [{ id: 'r', title: 'R', status: 'running', grid: { arms: [{ label: 'Ref', reference: true, battery_like: ['ref-%'] }] } }] }).experiments[0];
        const ga = X.buildGrid(all, { db, readers: READ, order: null, exists: () => false });
        const pa = X.progressOf(ga);
        assert.deepEqual([pa.done, pa.upcoming, pa.running, pa.refs], [2, 2, 1, 0], 'every arm a reference: counted as before');
        assert.equal(X.stateOf(all, pa), 'active');
    } finally { db.close(); }
});

test('strength for every arm: a battery arm and an attempt-restricted arm are fitted as groups of their own on the grid\'s problems (an attempt-n arm from that attempt only); too few problems: "n too small"; the cards\' list fits none', () => {
    const { db, run } = fixture();
    try {
        for (let i = 1; i <= 6; i++) { run(`big-a-${i}`, `p${i}`, i % 2 ? 'pass' : 'fail'); run(`big-b-${i}`, `p${i}`, 'pass'); }
        run('small-1', 'p1'); run('small-2', 'p2');
        const reg = X.normalise({ experiments: [{ id: 'e', title: 'E', status: 'running', grid: { arms: [
            { label: 'Big', battery_like: ['big-a-%', 'big-b-%'] }, { label: 'Big, 2nd', battery_like: ['big-a-%', 'big-b-%'], attempt: 2 }, { label: 'Small', reference: true, battery_like: ['small-%'] }] } }] });
        const calls = [];
        const fit = (ids, setId, extra = []) => { calls.push(extra.map((x) => [x.id, x.problems])); return { strengths: Object.fromEntries(extra.map((x) => [x.id, { strength: 61.2, lo: 52, hi: 70, loW: 51.6, hiW: 70.4, widen: 1, source: 'fit' }])), points: null, held: [] }; };
        const g = X.buildGrid(reg.experiments[0], { db, readers: READ, order: null, exists: () => false, fit, armFits: true });
        assert.deepEqual([g.rows[0].strength.strength, g.rows[0].strength.source, g.rows[0].noFit], [61.2, 'arm', false]);
        const sent = Object.fromEntries(calls.flat());
        assert.deepEqual(sent['e:0'].p1, { attempts: 2, passes: 2, credit: 2 }, 'every counted attempt of the arm on the problem');
        assert.deepEqual(sent['e:1'].p2, { attempts: 1, passes: 1, credit: 1 }, 'the attempt-2 arm: its second attempt only (p2: big-a failed, big-b passed)');
        assert.equal(g.rows[2].strength, null); assert.equal(g.rows[2].strengthNote, 'n too small', 'two problems: no range worth showing');
        assert.equal(g.compact, true, 'an experiment grid draws compact headers');
        const list = X.buildGrid(reg.experiments[0], { db, readers: READ, order: null, exists: () => false, fit });
        assert.equal(list.rows[0].strength, null, 'without armFits (the cards\' counts): no fit is run');
    } finally { db.close(); }
});

test('candidate experiments: a registry status of their own ("planned", its first name, read as candidate), never active or waiting whatever the queue holds, no percent or time in the list, last', async () => {
    const reg = X.normalise({ experiments: [{ id: 'p-1', title: 'Old spelling', status: 'planned', question: 'Would it?', method: 'A sketch.', grid: null }, { id: 'c-1', title: 'Candidate', status: 'candidate', grid: null }, { id: 'r-1', title: 'Running', status: 'running', grid: null }] });
    assert.deepEqual(reg.experiments.map((e) => [e.id, e.status, e.errors.length]), [['p-1', 'candidate', 0], ['c-1', 'candidate', 0], ['r-1', 'running', 0]]);
    assert.deepEqual(X.ordered(reg.experiments).map((e) => e.id), ['r-1', 'p-1', 'c-1']);
    assert.equal(X.stateOf({ status: 'candidate', grid: { arms: [] } }, { done: 1, passed: 1, upcoming: 3, running: 1, held: 0, total: 4, pct: 25 }), 'candidate', 'a matching running item makes it no less a candidate');
    const { db, run, item } = fixture();
    run('arm-a-1', 'p1'); item('arm-a-1', ['p1'], 'done'); item('arm-a-run', ['p2'], 'running'); db.close();   // a run's config is its queue item's
    fs.writeFileSync(process.env.OFFICIAL_BOARD_FILE, JSON.stringify({ current: 's', sets: { s: { problems: ['p1'] } }, entries: [] }));
    fs.writeFileSync(process.env.EXPERIMENTS_FILE, JSON.stringify({ experiments: [{ id: 'p-2', title: 'Candidate with a grid', status: 'candidate', question: 'Q', method: 'M', grid: { arms: [{ label: 'A', battery_like: ['arm-a-%'] }] } }] }));
    const d = new (require('better-sqlite3'))(process.env.BENCH_DB, { readonly: true });
    try {
        const j = JSON.parse((await X.answer({}, { db: d, readers: READ, order: null, etaRows: () => ({ rows: [], pausedLanes: new Set() }), now: NOW })).body);
        const e = j.experiments[0];
        assert.deepEqual([e.status, e.state, e.progress, e.eta, e.running], ['candidate', 'candidate', null, null, []]);
        const g = JSON.parse((await X.answer({ id: 'p-2' }, { db: d, readers: READ, order: null })).body);
        assert.equal(g.rows.length, 1, 'its grid still opens on its page');
    } finally { d.close(); }
});

test('the queue can be read without a writer: createQueue({ readonly }) makes no table and refuses writes', () => {
    const f = path.join(TMP, 'ro.sqlite');
    const W = require('../lib/queue').createQueue({ dbPath: f, envFiles: [] });   // the schema, as the server's writer makes it
    W.open().exec("DROP TABLE IF EXISTS queue_meta"); W.open().close();
    const Q = require('../lib/queue').createQueue({ dbPath: f, readonly: true, envFiles: [] });
    const before = new (require('better-sqlite3'))(f, { readonly: true }).prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='table'").get().n;
    const l = Q.list({ history: 1 });
    assert.ok(Array.isArray(l.running) && Array.isArray(l.pending));
    const after = new (require('better-sqlite3'))(f, { readonly: true }).prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='table'").get().n;
    assert.equal(after, before, 'no schema written');
    assert.throws(() => Q.open().prepare("INSERT INTO queue_lanes (lane, paused) VALUES ('x', 0)").run(), /readonly/i);
});

// ------------------------------------------------------------------------------------------------ the route
test('GET /api/experiments: each experiment\'s progress and time remaining; a kept list is answered at once while a newer one is counted', async () => {
    const { db, run, item } = fixture();
    run('arm-a-1', 'p1'); item('arm-a-next', ['p2']); db.close();
    fs.writeFileSync(process.env.OFFICIAL_BOARD_FILE, JSON.stringify({ current: 's', sets: { s: { problems: ['p1'] } }, entries: [] }));
    fs.writeFileSync(process.env.EXPERIMENTS_FILE, JSON.stringify({ experiments: [{ id: 'e', title: 'E', status: 'running', grid: { arms: [{ label: 'A', battery_like: ['arm-a-%'] }] } }] }));
    const handlers = {}, ctx = { route: ({ method, path: p, handle }) => { handlers[`${method} ${p}`] = handle; } };
    const entry = { etag: '"e1"', body: Buffer.from('{}') };
    let asks = 0, gate = null;
    const etaRows = () => ({ rows: [{ id: 1, lane: 'local-gpu', status: 'pending', label: 'arm-a-next', est: { hours: 2 } }], pausedLanes: new Set() });
    const state = { catalog: () => ({ get: async () => ({ entry }) }), experiments: async (query) => {
        asks++; if (gate) await gate;
        const Database = require('better-sqlite3');
        const d = new Database(process.env.BENCH_DB, { readonly: true });
        try { return await X.answer(query, { db: d, readers: READ, order: null, etaRows, now: NOW }); } finally { d.close(); }
    } };
    require('../routes/experiments')(ctx, state);
    const get = (url) => new Promise((resolve) => { const res = { writeHead(c) { this.code = c; }, end(b) { resolve({ code: this.code, json: JSON.parse(String(b)) }); } }; handlers[`GET ${url.split('?')[0]}`]({ url, headers: {} }, res); });
    const a = (await get('/api/experiments')).json.experiments[0];
    assert.deepEqual(a.progress, { done: 1, passed: 1, upcoming: 1, running: 0, held: 0, total: 2, pct: 50, refs: 0 });
    assert.deepEqual([a.eta.at, a.eta.lane, a.eta.items], ['2026-12-03T12:00:00Z', 'local-gpu', 1]);
    assert.equal(a.state, 'waiting'); assert.deepEqual(a.running, []); assert.equal(a.eta.start.at, '2026-12-03T10:00:00Z');
    // the queue moves: the kept list is answered at once, and the new one is counted behind it
    let open; gate = new Promise((r) => { open = r; });
    const d2 = new (require('better-sqlite3'))(process.env.BENCH_DB); d2.prepare("UPDATE queue_items SET position = 5, updated_at = 'v' WHERE id = 1").run(); d2.close();
    const t0 = Date.now(); const b = await get('/api/experiments');
    assert.ok(Date.now() - t0 < 500, 'not waiting for the count'); assert.equal(b.code, 200); assert.equal(b.json.stale, true);
    open(); gate = null; await new Promise((r) => setTimeout(r, 50));
    const c = await get('/api/experiments');
    assert.equal(c.json.stale, undefined, 'the new count has replaced it'); assert.equal(asks, 2);
});

// ------------------------------------------------------------------------------------------------ the address
test('the address: #lab/experiments/<id> is one experiment, #lab/experiments the cards; old Results links land on the cards', () => {
    const { need } = require('./dash');
    const R = need('ui/shared/route.js');
    require('../ui/routes.js');
    assert.deepEqual(R.parse('#lab/experiments/e-1'), { tab: 'lab', view: 'experiments', exp: 'e-1' });
    assert.equal(R.format({ tab: 'lab', view: 'experiments', exp: 'e.1' }), '#lab/experiments/e.1');
    assert.equal(R.format(R.parse('#lab/experiments')), '#lab/experiments');
    assert.equal(R.format(R.resolve(R.parse('#results/experiments/e-1'), null)), '#lab/experiments');
    assert.equal(R.format(R.resolve(R.parse('#bench/codebench/experiments'), null)), '#lab/experiments');
});

// ------------------------------------------------------------------------------------------------ the pages
let uiDir = null;
async function ui(rel) {
    if (!uiDir) {
        uiDir = fs.mkdtempSync(path.join(TMP, 'ui-'));
        fs.cpSync(path.join(__dirname, '..', 'ui'), uiDir, { recursive: true });
        fs.writeFileSync(path.join(uiDir, 'package.json'), '{"type":"module"}');
    }
    return import(require('url').pathToFileURL(path.join(uiDir, rel)).href);
}
function page() {
    const { parseHTML } = require('linkedom');
    const { window, document } = parseHTML('<!doctype html><html><head></head><body><div id="r"></div></body></html>');
    globalThis.window = window; globalThis.document = document;
    globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
    return document;
}
let cleanup = null;   // the view's own stop (its minute timer), also when an assertion failed
/** Wait until `ok()` (polled every 10 ms, at most `ms`). */
async function until(ok, ms = 3000) { const t0 = Date.now(); while (!ok() && Date.now() - t0 < ms) await new Promise((r) => setTimeout(r, 10)); }
const done = () => { if (cleanup) cleanup(); cleanup = null; delete globalThis.window; delete globalThis.document; delete globalThis.localStorage; delete globalThis.fetch; };

test('the cards page: one compact card per experiment (running first) with its percent and bar, time remaining, runs done / total, held, started, its latest log line; no grid; the all-experiments log collapsed to the newest five', async () => {
    const document = page();
    const now = Date.now(), iso = (ms) => new Date(now - ms).toISOString();
    const logs = Array.from({ length: 7 }, (_, i) => ({ at: iso((i + 1) * 60e3), id: 'e-run', text: `update ${i + 1}`, by: 'claude' }));
    const list = { experiments: [
        { id: 'e-done', title: 'Done', status: 'done', started: '2026-11-01', question: 'Q2', method: 'M', findings: '', links: [], errors: [], grid: { arms: [] }, counts: null, progress: { done: 4, passed: 3, upcoming: 0, running: 0, held: 0, total: 4, pct: 100 }, eta: null, log: { count: 0, entries: [] } },
        { id: 'e-stop', title: 'Stopped', status: 'stopped', question: 'Q3', method: 'M', findings: '', links: [], errors: [], grid: { arms: [] }, progress: { done: 1, passed: 0, upcoming: 0, running: 0, held: 2, total: 1, pct: 100 }, eta: null, log: { count: 0, entries: [] } },
        { id: 'e-run', title: 'Run <b>', status: 'running', started: '2026-12-01', question: 'A long question that goes on', method: 'M', findings: 'F', links: [], errors: [], grid: { arms: [] },
            progress: { done: 30, passed: 20, upcoming: 10, running: 1, held: 4, total: 40, pct: 75, refs: 2 }, eta: { at: new Date(now + (5 * 60 + 20) * 60e3).toISOString(), lane: 'local-gpu', items: 3, unknown: 0, lower: false }, log: { count: 7, entries: logs } },
    ], errors: [], log: { other: { count: 0, entries: [] }, skipped: 0 } };
    const asked = [];
    globalThis.fetch = async (u) => { asked.push(String(u)); return { ok: true, status: 200, json: async () => structuredClone(list), headers: { get: () => null } }; };
    try {
        const V = await ui('benchmarks/experiments.js');
        assert.equal(V.etaText({ at: new Date(now + (5 * 60 + 20) * 60e3).toISOString(), lane: 'local-gpu' }, now), '~5 h 20 m (lane-bound: local-gpu)');
        assert.equal(V.etaText(null, now), 'no queued runs');
        assert.equal(V.etaText({ at: new Date(now + 40 * 60e3).toISOString(), lane: 'laptop-4090', lower: true, unknown: 2 }, now), 'at least ~40 m (lane-bound: laptop-4090), 2 runs without an estimate');
        const root = document.getElementById('r');
        const v = V.createExperimentsView(root, {});
        cleanup = () => v.stop();
        await v.show(null); await new Promise((r) => setTimeout(r, 20));
        const cards = [...root.querySelectorAll('[data-exp]')];
        assert.deepEqual(cards.map((c) => c.dataset.exp), ['e-run', 'e-done', 'e-stop', 'verify-on-fail'], 'running first; verify-on-fail is always a card');
        assert.deepEqual(cards.slice(0, 3).map((c) => c.getAttribute('href')), ['#lab/experiments/e-run', '#lab/experiments/e-done', '#lab/experiments/e-stop'], 'a card opens its experiment');
        const run = cards[0].textContent;
        assert.match(cards[0].innerHTML, /Run &lt;b&gt;/); assert.match(run, /75%/); assert.match(run, /~5 h 20 m \(lane-bound: local-gpu\)/); assert.match(run, /30 of 40 runs \(excl\. references\)/); assert.match(run, /20 passed/);
        assert.match(run, /4 held/); assert.match(run, /update 1/); assert.match(run, /1 min ago/); assert.match(run, /2026-12-01/);
        assert.ok(/width:\s*75%/.test(cards[0].querySelector('[data-bar]').getAttribute('style')));
        assert.match(cards[1].textContent, /100%/); assert.match(cards[2].textContent, /stopped/); assert.doesNotMatch(cards[2].textContent, /no queued runs/);
        assert.equal(root.querySelectorAll('[data-grid-host]').length, 0); assert.ok(!asked.some((u) => u.includes('/grid')), 'no grid on the cards page');
        const all = root.querySelector('[data-all-log]');
        assert.equal(all.querySelectorAll('li').length, 5, 'the newest five');
        all.querySelector('[data-more]').click();
        assert.equal(root.querySelector('[data-all-log]').querySelectorAll('li').length, 7, 'show more: all of them');
        v.stop();
    } finally { done(); }
});

test('the cards\' states: active first (an accent, a live dot, what runs where), then waiting by soonest start (muted, when it starts), then held, then the rest', async () => {
    const document = page();
    const now = Date.now(), at = (ms) => new Date(now + ms).toISOString();
    const P = (o) => ({ done: 1, passed: 1, upcoming: 0, running: 0, held: 0, total: 1, pct: 100, ...o });
    const base = { question: 'Q', method: 'M', findings: '', links: [], errors: [], grid: { arms: [] }, log: { count: 0, entries: [] } };
    const list = { experiments: [
        { ...base, id: 'w-late', title: 'Waits long', status: 'queued', state: 'waiting', progress: P({ upcoming: 4, total: 5, pct: 20 }), eta: { at: at(9 * 3600e3), lane: 'laptop-4090', items: 4, unknown: 0, lower: false, start: { at: at(3 * 3600e3), lane: 'laptop-4090', ahead: 5, lower: false } } },
        { ...base, id: 'h', title: 'Held one', status: 'running', state: 'held', progress: P({ held: 3 }), eta: null },
        { ...base, id: 'w-soon', title: 'Waits short', status: 'running', state: 'waiting', progress: P({ upcoming: 2, total: 3, pct: 33 }), eta: { at: at(4 * 3600e3), lane: 'local-gpu', items: 2, unknown: 0, lower: false, start: { at: at(90 * 60e3), lane: 'local-gpu', ahead: 2, lower: false } } },
        { ...base, id: 'a', title: 'Active one', status: 'running', state: 'active', progress: P({ upcoming: 5, running: 1, total: 6, pct: 17 }), running: [{ lane: 'local-gpu', task: 'task-one', since: new Date(now - 23 * 60e3).toISOString(), dir: 'b-1' }],
            eta: { at: at(2 * 3600e3), lane: 'local-gpu', items: 5, unknown: 0, lower: false, start: null } },
        { ...base, id: 'i', title: 'Nothing queued', status: 'running', state: 'idle', progress: P({}), eta: null },
        { ...base, id: 'verify-on-fail', title: 'verify-on-fail', status: 'running', state: 'side', grid: null, view: 'verify-on-fail', progress: null, eta: null },
    ], errors: [], log: { other: { count: 0, entries: [] }, skipped: 0 } };
    globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => structuredClone(list), headers: { get: () => null } });
    try {
        const V = await ui('benchmarks/experiments.js');
        const root = document.getElementById('r');
        const v = V.createExperimentsView(root, {});
        cleanup = () => v.stop();
        await v.show(null); await new Promise((r) => setTimeout(r, 20));
        assert.deepEqual([...root.querySelectorAll('[data-section]')].map((x) => x.dataset.section), ['active', 'waiting', 'held', 'rest']);
        assert.deepEqual([...root.querySelectorAll('[data-exp]')].map((c) => c.dataset.exp), ['a', 'w-soon', 'w-late', 'h', 'i', 'verify-on-fail']);
        const card = (id) => root.querySelector(`[data-exp="${id}"]`);
        assert.match(card('a').getAttribute('style'), /border-left/); assert.ok(card('a').querySelector('[data-live]'));
        assert.match(card('a').textContent, /running now: local-gpu — task-one \(started 23 min ago\)/);
        assert.ok(!card('w-soon').querySelector('[data-live]')); assert.match(card('w-soon').getAttribute('style'), /opacity/); assert.doesNotMatch(card('w-soon').getAttribute('style'), /border-left/);
        assert.match(card('w-soon').textContent, /starts in ~1 h 30 m \(next on local-gpu after 2 items\)/); assert.match(card('w-soon').textContent, /~4 h 0 m \(lane-bound: local-gpu\)/);
        assert.match(card('h').textContent, /3 held — waiting for a release/);
        assert.match(card('i').textContent, /nothing queued/);
        assert.equal(V.startText({ at: new Date(now + 30e3).toISOString(), lane: 'gpu', ahead: 0 }, now), 'starts next (next on gpu after 0 items)');
    } finally { done(); }
});

test('the grid marks a reference row: a small "ref" tag, its header muted', async () => {
    const G = await ui('official/grid.js');
    const row = (model, reference) => ({ entry: model, model, reference, free: true, noFit: true, counted: 0, passes: 0, problemsRun: 0, problemsPassed: 0, strength: null, cells: {}, running: {}, pending: {} });
    const html = G.gridHtml({ kind: 'rows', set: { id: 'rows', attempts: 3, problems: [{ id: 'p1', task: 'p1', level: 'L2' }] }, rows: [row('own', false), row('base', true)] });
    const [own, base] = html.split('<tr').filter((t) => /og-model/.test(t));
    assert.doesNotMatch(own, /og-ref/); assert.match(base, /class="[^"]*og-ref/); assert.match(base, />ref</);
    // muted by colour, never by opacity: the header cell is sticky, and cells scrolled under a see-through one show through it (Kyle's phone)
    assert.doesNotMatch(base, /opacity/);
    const css = fs.readFileSync(path.join(__dirname, '..', 'ui', 'official', 'grid.js'), 'utf8');
    const rules = css.match(/[^{}]*og-ref[^{}]*\{[^}]*\}/g) || [];
    assert.ok(rules.length, 'a rule for reference rows'); for (const r of rules) assert.doesNotMatch(r, /opacity|transparent|rgba\(/, r.trim());
});

test('compact row headers: one line (label, ref, strength with its range or why not, pass k/n), the details hidden until the row\'s chevron or the page toggle (remembered in this browser)', async () => {
    const document = page();
    const store = {}; globalThis.localStorage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } };
    try {
        const G = await ui('official/grid.js');
        const a = { n: 1, status: 'pass', solved: true, wall_s: 60, tokens_in: 1, tokens_out: 2, dir: 'd' };
        const row = (model, o = {}) => ({ entry: model, model, detail: 'long setup text', free: true, counted: 3, passes: 2, problemsRun: 2, problemsPassed: 2, cells: { p1: [a] }, running: {}, pending: {}, ...o });
        const data = { kind: 'rows', compact: true, title: 'T', generatedAt: 1, set: { id: 'rows', attempts: 3, problems: [{ id: 'p1', task: 'p1', level: 'L2' }] },
            rows: [row('Strong', { strength: { strength: 61.2, lo: 52, hi: 70, loW: 51.6, hiW: 70.4, widen: 1, source: 'arm' } }), row('Few', { strength: null, noFit: true, strengthNote: 'n too small', reference: true })] };
        const html = G.gridHtml(data), text = html.replace(/<[^>]+>/g, '');
        assert.match(text, /61 \[52–70\]/); assert.match(text, /n too small/); assert.match(text, /pass 2\/3/);
        assert.doesNotMatch(html, /long setup text/, 'the details are hidden'); assert.doesNotMatch(html, /og-times/);
        // two lines: the name alone on the first (its full text on hover), the tags, strength and passes on the second
        const holder = document.createElement('div'); holder.innerHTML = html;
        const th = holder.querySelector('tbody th'), l1 = th.querySelector('.og-cl1'), l2 = th.querySelector('.og-cl2');
        assert.ok(l1 && l2 && l1.nextElementSibling === l2, 'two lines, the name first');
        assert.equal(l1.querySelector('.og-model').textContent, 'Strong'); assert.equal(l1.querySelector('.og-model').getAttribute('title'), 'Strong');
        assert.ok(!l1.querySelector('.og-sc, .og-pk, .og-i, .og-arm'), 'nothing but the name (and its chevron) on the first line');
        assert.ok(l2.querySelector('.og-sc') && l2.querySelector('.og-pk') && l2.querySelector('.og-i'), 'the strength, the passes and (i) on the second');
        assert.ok(holder.querySelectorAll('tbody th')[1].querySelector('.og-cl2 .og-reftag'), 'the ref tag too');
        const el = document.createElement('div'); document.body.append(el);
        const m = G.mountGrid(el, { load: async () => structuredClone(data), intervalMs: 0 });
        await until(() => el.querySelector('.og-chev'));
        el.querySelector('.og-chev[data-expand="0"]').click();
        assert.equal((el.innerHTML.match(/long setup text/g) || []).length, 1, 'one row opened');
        el.querySelector('[data-details]').click();
        assert.equal((el.innerHTML.match(/long setup text/g) || []).length, 2, 'the page toggle opens them all');
        assert.equal(store.og_exp_details, '1', 'remembered');
        m.stop();
        const el2 = document.createElement('div'); document.body.append(el2);
        const m2 = G.mountGrid(el2, { load: async () => structuredClone(data), intervalMs: 0 });
        await until(() => el2.querySelector('[data-details]'));
        assert.equal((el2.innerHTML.match(/long setup text/g) || []).length, 2, 'a new grid opens as it was left');
        m2.stop();
        assert.doesNotMatch(G.gridHtml({ ...data, compact: false }), /og-chev/, 'the official grid\'s own page: as before');
    } finally { done(); }
});

test('the cards page: candidates last, in their own section, muted, a "candidate" chip, their question and method sketch, no percent or time; the old "planned" spelling the same; a card opens its page', async () => {
    const document = page();
    const base = { links: [], errors: [], log: { count: 0, entries: [] }, eta: null, running: [] };
    const list = { experiments: [
        { ...base, id: 'cand', title: 'A candidate', status: 'candidate', state: 'candidate', question: 'Would a stronger model catch it?', method: 'Sketch: ten failed runs reviewed.', grid: null, progress: null },
        { ...base, id: 'old-name', title: 'Old spelling', status: 'planned', question: 'Q2', method: 'M2', grid: null, progress: null },
        { ...base, id: 'run', title: 'Running', status: 'running', state: 'active', question: 'Q', method: 'M', grid: { arms: [] }, progress: { done: 1, passed: 1, upcoming: 2, running: 1, held: 0, total: 3, pct: 33 }, running: [{ lane: 'local-gpu', task: 't', since: null, dir: 'd' }] },
        { ...base, id: 'old', title: 'Old', status: 'done', state: 'done', question: 'Q', method: 'M', grid: { arms: [] }, progress: { done: 2, passed: 2, upcoming: 0, running: 0, held: 0, total: 2, pct: 100 } },
    ], errors: [], log: { other: { count: 0, entries: [] }, skipped: 0 } };
    globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => structuredClone(list), headers: { get: () => null } });
    try {
        const V = await ui('benchmarks/experiments.js');
        const root = document.getElementById('r');
        const v = V.createExperimentsView(root, {});
        cleanup = () => v.stop();
        await v.show(null);
        await until(() => root.querySelector('[data-section="candidate"]'));
        const sections = [...root.querySelectorAll('[data-section]')].map((x) => x.dataset.section);
        assert.equal(sections[sections.length - 1], 'candidate'); assert.match(root.querySelector('[data-section="candidate"]').textContent, /Candidates \(not queued\)/);
        assert.deepEqual([...root.querySelectorAll('[data-section="candidate"] [data-exp]')].map((c) => c.dataset.exp), ['cand', 'old-name'], 'the old spelling shows the same');
        const card = root.querySelector('[data-exp="cand"]');
        assert.equal(card.getAttribute('href'), '#lab/experiments/cand');
        assert.match(card.textContent, /candidate/); assert.doesNotMatch(card.textContent, /planned|not queued/);
        assert.match(card.textContent, /Would a stronger model catch it\?/); assert.match(card.textContent, /Sketch: ten failed runs reviewed\./);
        assert.doesNotMatch(card.textContent, /%|no queued runs| of \d+ runs|passed/); assert.ok(!card.querySelector('[data-bar]'));
        assert.match(card.getAttribute('style'), /opacity/);
        await v.show('cand');
        assert.match(root.textContent, /Sketch: ten failed runs reviewed\./); assert.ok(root.querySelector('a[data-back]'));
    } finally { done(); }
});

test('one experiment\'s page: back to the cards, question, method, findings, links, counts, its log and its grid; an unknown id says so', async () => {
    const document = page();
    const now = Date.now();
    const list = { experiments: [{ id: 'e-run', title: 'Run', status: 'running', question: 'Does it?', method: 'Like so.', findings: '3/4', links: [{ label: 'post', url: 'https://example.org/p' }], errors: ['an arm left out'],
        grid: { arms: [{ label: 'A' }] }, counts: { problems: 1, arms: [{ label: 'A', done: 3, passed: 2, upcoming: 1, running: 0, problems: 2 }] }, progress: { done: 3, passed: 2, upcoming: 1, running: 0, held: 0, total: 4, pct: 75 }, eta: null,
        log: { count: 1, entries: [{ at: new Date(now - 120e3).toISOString(), id: 'e-run', text: 'hello <i>', by: 'kyle' }] } }], errors: [], log: { other: { count: 0, entries: [] }, skipped: 0 } };
    const grid = { v: 1, kind: 'rows', title: 'Run', generatedAt: 1, set: { id: 'rows', attempts: 3, points: null, order: 'completed', problems: [{ id: 'p1', task: 'p1', level: 'L2' }] },
        rows: [{ entry: 'e-run:0', model: 'A', free: true, noFit: true, counted: 1, passes: 1, problemsRun: 1, problemsPassed: 1, strength: null, cells: { p1: [{ n: 1, status: 'pass', solved: true, wall_s: 60, tokens_in: 1, tokens_out: 2, dir: 'd' }] }, running: {}, pending: {} }] };
    const asked = [];
    globalThis.fetch = async (u) => { asked.push(String(u)); const body = String(u).startsWith('/api/experiments/grid') ? grid : list; return { ok: true, status: 200, json: async () => structuredClone(body), headers: { get: () => null } }; };
    try {
        const V = await ui('benchmarks/experiments.js');
        const root = document.getElementById('r');
        const v = V.createExperimentsView(root, {});
        cleanup = () => v.stop();
        await v.show('e-run');
        await until(() => /pass 1\/1/.test((root.querySelector('[data-grid-host]') || {}).textContent || ''));   // the grid mounts asynchronously (slow under a full run)
        assert.equal(root.querySelector('a[data-back]').getAttribute('href'), '#lab/experiments');
        for (const t of [/Does it\?/, /Like so\./, /3\/4/, /an arm left out/, /A: pass 2\/3/, /2 min ago/]) assert.match(root.textContent, t);
        assert.match(root.innerHTML, /href="https:\/\/example.org\/p"/); assert.match(root.querySelector('[data-log]').innerHTML, /hello &lt;i&gt;/);
        assert.ok(asked.includes('/api/experiments/grid?id=e-run'));
        assert.match(root.querySelector('[data-grid-host]').textContent, /pass 1\/1/);
        await v.show('no-such'); await new Promise((r) => setTimeout(r, 10));
        assert.match(root.textContent, /No experiment no-such/); assert.ok(root.querySelector('a[data-back]'));
        v.stop();
    } finally { done(); }
});

// 2026-12-04 (Kyle, tablet, the official v1.1 grid: "row titles cut."): "Inkling 2 Mini UD-IQ4_XS, pilot (reas..." -- rows
// that differ only in the cut part (effort 0.4 vs 0.99, plain vs upgraded pilots) could not be told apart. A row title is
// never cut: it wraps inside the label column, its whole text on screen; the details stay the line under it.
test('experiment grid row titles are never cut: the compact title wraps in its column, no ellipsis, no nowrap', async () => {
    const css = fs.readFileSync(path.join(__dirname, '..', 'ui', 'official', 'grid.js'), 'utf8');
    const rules = (sel) => (css.match(new RegExp(`[^{}]*${sel}[^{}]*\\{[^}]*\\}`, 'g')) || []);
    const modelRules = rules('\\.og-model');
    assert.ok(modelRules.length, 'rules for the row title');
    for (const r of modelRules) assert.doesNotMatch(r, /text-overflow|white-space:\s*nowrap|-webkit-line-clamp/, r.trim());
    const title = modelRules.find((r) => /\.og-cl1 \.og-model/.test(r));
    assert.ok(title, 'a rule for the compact title');
    assert.match(title, /white-space:\s*normal/); assert.match(title, /overflow-wrap:\s*anywhere/);
    // the line it sits in may not clip or hold it on one line either
    for (const r of rules('\\.og-cl1(?![\\w-])')) if (!/\.og-model/.test(r)) assert.doesNotMatch(r, /white-space:\s*nowrap|overflow:\s*hidden/, r.trim());
    // the details line under it wraps between its pieces rather than clipping its end (pass k/n on a phone)
    const l2 = rules('\\.og-cl2 (?=\\{)')[0];
    assert.ok(l2, 'a rule for the details line'); assert.match(l2, /flex-wrap:\s*wrap/); assert.doesNotMatch(l2, /overflow:\s*hidden/);
    // and the whole title is in the cell, with the details still the line under it
    const document = page();
    try {
        const G = await ui('official/grid.js');
        const long = 'Inkling 2 Mini 262K, upgraded; only problems where 131K compacted (reasoning effort 0.4)';
        const row = (model) => ({ entry: model, model, free: true, counted: 1, passes: 1, problemsRun: 1, problemsPassed: 1, cells: {}, running: {}, pending: {}, strength: null, noFit: true, strengthNote: 'n too small' });
        const holder = document.createElement('div');
        holder.innerHTML = G.gridHtml({ kind: 'rows', compact: true, title: 'T', generatedAt: 1, set: { id: 'rows', attempts: 3, problems: [{ id: 'p1', task: 'p1', level: 'L2' }] }, rows: [row(long)] });
        const th = holder.querySelector('tbody th');
        assert.equal(th.querySelector('.og-cl1 .og-model').textContent, long);
        assert.ok(th.querySelector('.og-cl1').nextElementSibling.classList.contains('og-cl2'));
    } finally { done(); }
});

test('cards show the queueing hierarchy: P<priority> and the lanes, "not ready" when it is not (2026-12-04)', async () => {
    const V = await ui('benchmarks/experiments.js');
    assert.equal(V.queueBadgeHtml(null), '');
    const h = V.queueBadgeHtml({ priority: 3, lanes: ['laptop-3060', 'laptop-4090'], ready: true, feeder: 'official-fill' });
    assert.match(h, /data-queue/); assert.match(h, />P3 · laptop-3060, laptop-4090</);
    assert.doesNotMatch(h, /not ready/);
    assert.match(V.queueBadgeHtml({ priority: 2, lanes: ['laptop-4090'], ready: false, feeder: 'queued' }), /P2 · laptop-4090 · not ready/);
    assert.match(V.queueBadgeHtml({ priority: 1, lanes: ['<x>'], ready: true }), /&lt;x&gt;/, 'escaped');
});

// 2026-12-04 (Kyle: "the grid column labels should include the difficulty score of the given problem. the grid intersections should
// include the expected odds of passing and the expected time to complete."). lib/experiments.js expectations(): each column's /100
// difficulty from the Models page's fit (lib/liveodds.js fitOf -- the Live tasks table's "difficulty"), each box's odds at its row's
// ability in that fit (the row found by its batteries, as the Live table's "odds": leaderboard.js pSolve), and its expected time from
// the queue's own estimate (lib/queue.js estimateItem over buildHistory: this config's mean on the task, else the task's local mean
// scaled by this config's speed, else this config's mean).
test('expectations: column difficulty from the Models-page fit, a box\'s odds at its row\'s ability there, its time from the queue\'s estimate', () => {
    const Q = require('../lib/queue');
    const A = new Map([['g1', { theta: 1.2, strength: 55 }]]);
    A.taskDifficulty100 = new Map([['a', 47.26], ['b@L3', 71.4]]); A.taskDifficulty = new Map([['a', 0.1], ['b@L3', 1.3]]);
    const fit = { adj: A, qAll: [{ key: 'g1', label: 'Model Q4 (row)', dirs: ['bat1', 'bat9'], q: { scored: 12 } }, { key: 'g2', dirs: ['other'], q: { scored: 3 } }] };
    const L = { pSolve: (AA, th, pid) => (AA === A && th === 1.2 ? (pid === 'a' ? 0.6234 : 0.2) : null),
        difficultyBand: (d) => (Math.round(d) < 60 ? { word: 'hard', text: '#fdba74' } : { word: 'very hard', text: '#fca5a5' }) };
    const hist = Q.buildHistory([
        { model_path: '/m/M-Q4.gguf', n_ctx: 131072, nothink: 0, runner: 'opencode', provider: 'local', task: 'a', n: 2, s: 480 },   // this config: a in 4 min
        { model_path: '/m/M-Q4.gguf', n_ctx: 131072, nothink: 0, runner: 'opencode', provider: 'local', task: 'c', n: 1, s: 600 },
        { model_path: '/m/Other.gguf', n_ctx: 131072, nothink: 0, runner: 'opencode', provider: 'local', task: 'b', n: 2, s: 2400 },   // b: the local mean
        { model_path: '/m/Other.gguf', n_ctx: 131072, nothink: 0, runner: 'opencode', provider: 'local', task: 'c', n: 1, s: 1200 },
    ]);
    const grid = { set: { cap_s: 7200, problems: [{ id: 'a', task: 'a', level: 'L2' }, { id: 'b@L3', task: 'b', level: 'L3' }] },
        rows: [{ entry: 'x', model: 'Model Q4', cells: { a: [{ dir: 'bat1', solved: true }] }, running: {}, pending: {} },
            { entry: 'y', model: 'Queued only', cells: {}, running: {}, pending: { a: [{ lane: 'gpu', n: 1, item: 5 }] } }] };
    const out = X.expectations(grid, { fit, L, hist, keyOf: (r) => (r.entry === 'x' ? Q.localKey('/m/M-Q4.gguf', 131072, false) : null) });
    assert.deepEqual(out.set.problems.map((p) => [p.difficulty, p.band, p.bandText]), [[47.3, 'hard', '#fdba74'], [71.4, 'very hard', '#fca5a5']]);
    const [x, y] = out.rows;
    // (estimateItem's hours are rounded to 0.01 h: 36 s steps)
    assert.deepEqual([x.expect.a.p, Math.round(x.expect.a.min), x.expect.a.basis], [0.623, 4, 'measured']);
    // b: never run by this config -> the task's local mean (2400 s over 2 = 20 min) times this config's speed on the tasks both ran (c: 600 / ((600+1200)/2)... )
    assert.equal(x.expect['b@L3'].p, 0.2); assert.equal(x.expect['b@L3'].basis, 'scaled');
    const local = hist.get(Q.LOCAL_ALL), own = hist.get(Q.localKey('/m/M-Q4.gguf', 131072, false));
    const ratio = (own.tasks.a + own.tasks.c) / (local.tasks.a + local.tasks.c);
    assert.ok(Math.abs(x.expect['b@L3'].min - (local.tasks.b * ratio) / 60) <= 0.6, `${x.expect['b@L3'].min} vs ${(local.tasks.b * ratio) / 60}`);
    assert.deepEqual(x.expectFrom, { odds: { label: 'Model Q4 (row)', strength: 55 }, time: Q.localKey('/m/M-Q4.gguf', 131072, false) });
    // a row with no scored batteries: no odds (no Models-page row), the time from the local mean (ratio 1)
    assert.equal(y.expect.a.p, null); assert.equal(y.expect.a.basis, 'scaled'); assert.equal(Math.round(y.expect.a.min), 4);
    assert.deepEqual(y.expectFrom, { odds: null, time: null });
    // nothing to read: the grid as it was
    const bare = X.expectations({ set: { problems: [{ id: 'a' }] }, rows: [{ cells: {} }] }, {});
    assert.equal(bare.set.problems[0].difficulty, undefined);
});

test('the grid draws a column\'s difficulty and each box\'s expected odds and time: result first, expectation second; an empty box shows the expectation alone', async () => {
    const document = page();
    try {
        const G = await ui('official/grid.js');
        const a = { n: 1, status: 'pass', solved: true, wall_s: 60, tokens_in: 1, tokens_out: 2, dir: 'd' };
        const data = { kind: 'rows', compact: true, title: 'T', generatedAt: 1,
            set: { id: 'rows', attempts: 3, problems: [{ id: 'p1', task: 'p1', level: 'L2', difficulty: 47.3, band: 'hard', bandText: '#fdba74' }, { id: 'p2', task: 'p2', level: 'L2' }] },
            rows: [{ entry: 'r', model: 'Row', free: true, counted: 1, passes: 1, problemsRun: 1, problemsPassed: 1, cells: { p1: [a] }, running: {}, pending: {}, strength: null, noFit: true,
                expect: { p1: { p: 0.623, min: 4, basis: 'measured' }, p2: { p: 0.2, min: 95, basis: 'scaled' } }, expectFrom: { odds: { label: 'Row Q4', strength: 55 }, time: 'm:x|1' } }] };
        const holder = document.createElement('div'); holder.innerHTML = G.gridHtml(data);
        const heads = holder.querySelectorAll('thead th.og-ph');
        assert.match(heads[0].textContent, /d 47/); assert.match(heads[0].querySelector('.og-diff').getAttribute('style') || '', /#fdba74/);
        assert.equal(heads[1].querySelector('.og-diff'), null, 'no difficulty: nothing drawn');
        const [c1, c2] = holder.querySelectorAll('tbody td.og-c');
        assert.ok(c1.querySelector('.og-a') && c1.lastElementChild.classList.contains('og-exp'), 'the result first, the expectation under it');
        assert.equal(c1.querySelector('.og-exp').textContent, '~62% · ~4m');
        assert.ok(c2.classList.contains('is-empty') && c2.querySelector('.og-exp').textContent === '~20% · ~1h35', 'an empty box: the expectation alone');
        assert.match(c2.querySelector('.og-exp').getAttribute('title'), /Row Q4/);
    } finally { done(); }
});

// 2026-12-04 (Kyle: "always only show 1 problem planned, because we're interleaving problems so often ... show the queue for the upcoming
// problems in the lane that it is in (which means the config model/row should show in that table now as well)"). lib/experiments.js
// laneQueue(): per lane this experiment's items are in (or its queueing lanes), what runs now, the next pending items in lane order (each
// with its problem, its row when it is this experiment's, its estimate and start), and the lane's held items apart (this experiment's listed).
test('laneQueue: the lanes the experiment is in, their running and next pending items in order, its own marked with their row, held apart', () => {
    const now = Date.parse('2026-12-04T12:00:00Z');
    const it = (id, lane, status, position, label, tasks, extra = {}) => ({ id, lane, status, position, kind: 'run', label, runner: 'opencode', model: 'local-128k',
        launch_cmd: '/x/llama-server -m /m/Qwen4-35B-A3B-UD-IQ4_XS.gguf -c 131072', env: { CODEBENCH_PROMPT_LEVEL: 'L2', SECRET: 'no' }, tasks, est: { hours: 0.25 }, ...extra });
    const rows = [
        it(1, 'gpu', 'running', 1, 'expA-r1', ['t1'], { started_at: '2026-12-04T11:55:00Z' }),
        it(2, 'gpu', 'pending', 2, 'other-x', ['t2'], { env: { CODEBENCH_PROMPT_LEVEL: 'L3' } }),
        it(3, 'gpu', 'pending', 3, 'expA-r2', ['t3']),
        it(4, 'gpu', 'paused', 4, 'expA-r3', ['t4']),
        it(5, 'gpu', 'paused', 5, 'other-y', ['t5']),
        it(6, 'rocm', 'pending', 1, 'other-z', ['t6']),
        ...Array.from({ length: 25 }, (_, i) => it(100 + i, 'gpu', 'pending', 10 + i, `fill-${i}`, ['a', 'b', 'c'])),
    ];
    const e = { id: 'expA', grid: { arms: [{ label: 'Arm A', battery_like: ['expA-%'] }] }, queueing: null };
    const g = { rows: [{ entry: 'expA:0', model: 'Arm A' }] };
    const out = X.laneQueue(e, g, { rows, pausedLanes: new Set(), now });
    assert.deepEqual(out.lanes.map((l) => l.lane), ['gpu'], 'only the lane its items are in');
    const [gpu] = out.lanes;
    assert.deepEqual(gpu.running.map((x) => [x.id, x.mine]), [[1, ['Arm A']]]);
    assert.equal(gpu.pending, 27); assert.deepEqual(gpu.next.slice(0, 3).map((x) => [x.id, x.n, x.mine]), [[2, 1, null], [3, 2, ['Arm A']], [100, 3, null]]);
    assert.deepEqual(gpu.next[0].problems, ['t2@L3']); assert.equal(gpu.next[2].nProblems, 3);
    assert.equal(gpu.next[0].est_min, 15);
    assert.ok(Date.parse(gpu.next[1].starts_at) > Date.parse(gpu.next[0].starts_at), 'starts in lane order (the queue\'s own clock)');
    assert.equal(gpu.next[0].env.SECRET, undefined, 'only the env a run name reads');
    assert.equal(gpu.next[0].launch_cmd, '-m /m/Qwen4-35B-A3B-UD-IQ4_XS.gguf -c 131072', 'only what describeRun reads to name the model');
    assert.deepEqual([gpu.held, gpu.heldMine.map((x) => [x.id, x.mine])], [2, [[4, ['Arm A']]]], 'held items apart: how many, this experiment\'s listed');
    // its queueing lanes are listed too; a paused lane says so and gives no start times
    const out2 = X.laneQueue({ ...e, queueing: { lanes: ['rocm'] } }, g, { rows, pausedLanes: new Set(['rocm']), now });
    assert.deepEqual(out2.lanes.map((l) => [l.lane, l.paused]), [['gpu', false], ['rocm', true]]);
    assert.equal(out2.lanes[1].next[0].starts_at, null);
    // an official entry's arm (its fresh prefixes) and an experiment with nothing queued
    const board = { entries: [{ id: 'oe', fresh_prefixes: ['other-z'] }] };
    const out3 = X.laneQueue({ id: 'b', grid: { arms: [{ label: 'Official', official_entry: 'oe' }] } }, { rows: [{ entry: 'b:0', model: 'Official', armLabel: 'pass 1' }] }, { rows, board, now });
    assert.deepEqual(out3.lanes.map((l) => [l.lane, l.next[0].mine]), [['rocm', ['Official · pass 1']]]);
    assert.deepEqual(X.laneQueue({ id: 'c', grid: { arms: [{ label: 'none', battery_like: ['zzz%'] }] } }, { rows: [] }, { rows, now }).lanes, []);
});

test('the lane queue table: per lane what runs now and the next 20 with a "more", each item\'s config and problem, this experiment\'s marked, held apart', async () => {
    const V = await ui('benchmarks/experiments.js');
    const mk = (id, n, mine = null, extra = {}) => ({ id, n, status: 'pending', kind: 'run', label: `lbl-${id}`, runner: 'opencode', model: 'local-128k',
        launch_cmd: '/x/llama-server -m /m/Qwen4-35B-A3B-UD-IQ4_XS.gguf -c 131072', env: { CODEBENCH_PROMPT_LEVEL: 'L3' }, problems: [`t${id}@L3`], nProblems: 1, est_min: 15, starts_at: null, mine, ...extra });
    const lq = { lanes: [{ lane: 'local-gpu', paused: false, running: [{ ...mk(1, 0, ['Arm A']), status: 'running' }],
        next: Array.from({ length: 24 }, (_, i) => mk(10 + i, i + 1, i === 1 ? ['Arm A'] : null)), pending: 30, held: 7, heldMineTotal: 4, heldMine: [{ ...mk(99, 0, ['Arm B']), status: 'paused' }] }] };
    assert.equal(V.laneQueueHtml(null), '');
    assert.equal(V.laneQueueHtml({ lanes: [] }), '');
    const document = page();
    try {
        const holder = document.createElement('div'); holder.innerHTML = V.laneQueueHtml(lq, { now: Date.now() });
        const rows = holder.querySelectorAll('[data-lq-table] tbody tr[data-item]');
        assert.equal(rows.length, 1 + 20, 'what runs now + the next 20');
        assert.match(rows[0].textContent, /now/); assert.match(rows[0].textContent, /Qwen4-35B-A3B/);
        assert.ok(rows[2].hasAttribute('data-mine') && /Arm A/.test(rows[2].textContent), 'this experiment\'s own item: marked, its row named');
        assert.ok(!rows[1].hasAttribute('data-mine'));
        assert.match(rows[1].textContent, /t10@L3/); assert.match(rows[1].textContent, /15m/);
        assert.match(holder.querySelector('[data-lq-more]').textContent, /10 more/, '30 pending, 20 shown');
        assert.match(holder.textContent, /held: 7/); assert.match(holder.querySelector('[data-held]').textContent, /Arm B/);
        assert.match(holder.querySelector('[data-held]').textContent, /3 more of this experiment's held/, 'held: the first few listed, the rest counted');
        const all = document.createElement('div'); all.innerHTML = V.laneQueueHtml(lq, { now: Date.now(), expanded: new Set(['local-gpu']) });
        assert.equal(all.querySelectorAll('[data-lq-table] tbody tr[data-item]').length, 1 + 24);
        assert.match(all.textContent, /6 more not listed/);
        const p = document.createElement('div'); p.innerHTML = V.laneQueueHtml({ lanes: [{ ...lq.lanes[0], paused: true }] });
        assert.match(p.textContent, /lane paused/);
    } finally { done(); }
});
