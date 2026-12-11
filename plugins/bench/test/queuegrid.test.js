'use strict';
// THE QUEUE AS A GRID (2026-11-30). Kyle 11-30: "the live lab section, likewise, should have an option to view the queue in this format? And
// gray rectangle fill-in with the number the upcoming runs have in the queue...", "queue numbers should be card (lane, really, as a
// lane can be multi-card) + number, yes." lib/queuegrid.js, GET /api/queue-grid (routes/official.js), ui/official/queue.js, grid.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.OFFICIAL_ORDER_FILE = path.join(os.tmpdir(), `no-such-info-order-qg-${process.pid}.json`);
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'queuegrid-'));
process.env.BENCH_DB = path.join(TMP, 'bench.sqlite');
process.env.OFFICIAL_BOARD_FILE = path.join(TMP, 'official-board.json');
process.env.OFFICIAL_GRID_FILE = path.join(TMP, 'official-grid.json');
test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));
const QG = require('../lib/queuegrid');
const N = () => import(require('url').pathToFileURL(path.join(__dirname, '..', 'ui', 'benchmarks', 'runname.js')).href);

function fixture() {
    const Database = require('better-sqlite3');
    const db = new Database(path.join(TMP, `q-${Math.random().toString(36).slice(2)}.sqlite`));
    db.exec(`CREATE TABLE runs (result_path TEXT, battery TEXT, task TEXT, prompt_level TEXT, status TEXT, wall_s REAL, timeout_s REAL, started_at TEXT,
        launch_command TEXT, model_path TEXT, n_ctx INTEGER, excluded INTEGER, build_info TEXT, runner TEXT, runner_model TEXT,
        tokens_in INTEGER, tokens_out INTEGER, tool_calls INTEGER, assertions_passed INTEGER, assertions_total INTEGER, indexed_at TEXT);
        CREATE TABLE queue_items (id INTEGER PRIMARY KEY, lane TEXT, position REAL, status TEXT, kind TEXT DEFAULT 'run', label TEXT, runner TEXT, model TEXT, launch_cmd TEXT, env_json TEXT,
            tasks_json TEXT, resolved_tasks_json TEXT, task_source_json TEXT, started_at TEXT, result_dir TEXT, updated_at TEXT);
        CREATE TABLE queue_lanes (lane TEXT PRIMARY KEY, paused INTEGER NOT NULL DEFAULT 0);`);
    const ins = db.prepare('INSERT INTO queue_items (id, lane, position, status, kind, label, runner, model, launch_cmd, env_json, tasks_json, resolved_tasks_json, task_source_json, started_at, result_dir, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
    let n = 0;
    const item = (o) => ins.run(o.id ?? ++n, o.lane ?? 'local-gpu', o.pos ?? ++n, o.status ?? 'pending', o.kind ?? 'run', o.label ?? `b-${n}`, o.runner ?? 'opencode', o.model ?? 'llama-local/local-128k',
        o.cmd ?? '/opt/eng-1.0/build/bin/llama-server -m /m/Alpha-Q4_K_M.gguf -c 131072', JSON.stringify(o.env ?? {}), JSON.stringify(o.tasks ?? []), null, o.source ? '{"from":"sql"}' : null, o.started ?? null, o.dir ?? null, 'u');
    const run = (bat, task, o = {}) => db.prepare('INSERT INTO runs VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(`results/${bat}/${task}.json`, bat, task, o.lvl ?? 'L2', o.status ?? 'pass', 600, 7200, o.at ?? '2026-11-29T00:00:00Z',
        'x', '/m/alpha.gguf', 131072, 0, 'b', 'opencode', null, 1000, 100, 5, 1, 1, '2026-11-30');
    return { db, item, run };
}
const READ = { readResult: () => null, members: () => null };
const grid = async (o) => QG.buildQueueGrid({ N: await N(), readers: READ, order: null, now: 1, exists: () => false, ...o });
const pend = (g, i, pid) => (g.rows[i].pending[pid] || []).map((x) => `${x.short} ${x.n}`);

test('numbers: each lane counts its own upcoming items, 1 is next to start; a wait or shell item holds a place, a held item and a paused lane have none; a two-card lane is one lane', async () => {
    const { db, item } = fixture();
    try {
        db.exec("INSERT INTO queue_lanes VALUES ('local-gpu', 0), ('laptop-4090', 0), ('local-rocm1', 1)");
        const env2 = { CODEBENCH_DEVICES: 'ROCm0,ROCm1' };   // a lane of two cards
        item({ label: 'b-run', tasks: ['a'], status: 'running', started: '2026-11-30T00:00:00Z', env: env2 });
        item({ kind: 'wait', label: 'w', tasks: [] });                                                        // place 1: a stage of the lane, no box
        item({ label: 'b-1', tasks: ['b'], env: env2 });                                                      // place 2
        item({ label: 'b-held', tasks: ['c'], status: 'paused', env: env2 });                                 // held: no place, no box
        item({ kind: 'shell', label: 'sh' }); item({ label: 'b-2', tasks: ['c'], env: env2 });                 // places 3 and 4
        item({ label: 'b-3', tasks: ['b'], lane: 'laptop-4090' }); item({ label: 'b-4', tasks: ['c'], lane: 'laptop-4090' });
        item({ label: 'b-5', tasks: ['b'], lane: 'local-rocm1' });                                            // its lane is paused
        const g = await grid({ db });
        assert.equal(g.kind, 'queue');
        assert.deepEqual(g.lanes.map((l) => [l.lane, l.short, l.pending, l.held, l.running, l.paused]), [['laptop-4090', '4090', 2, 0, 0, false], ['local-gpu', 'gpu', 4, 1, 1, false], ['local-rocm1', 'rocm1', 0, 0, 0, true]].sort());
        assert.equal(g.lanes.find((l) => l.lane === 'local-rocm1').off, 1, 'what waits in a paused lane');
        assert.deepEqual(g.rows.map((r) => [r.entry.startsWith('c:'), pend(g, g.rows.indexOf(r), 'b'), pend(g, g.rows.indexOf(r), 'c'), pend(g, g.rows.indexOf(r), 'a')]), [[true, ['4090 1', 'gpu 2'], ['4090 2', 'gpu 4'], []]], 'the same config on both lanes is one row');
        assert.deepEqual(g.notes, ['local-rocm1 is paused: its 1 queued item is not shown', '1 held item is not shown']);
        assert.equal(Object.keys(g.rows[0].running).join(), 'a');
        assert.deepEqual([g.rows[0].running.a.lane, g.rows[0].running.a.dir], ['local-gpu', 'b-run']);
    } finally { db.close(); }
});

test('lane short names: local- and laptop- dropped, the full name when two lanes would share one', () => {
    assert.deepEqual([...QG.laneShorts(['local-gpu', 'laptop-4090', 'local-rocm1', 'cloud', 'local-xtx']).values()], ['gpu', '4090', 'rocm1', 'cloud', 'xtx']);
    const s = QG.laneShorts(['local-3060', 'laptop-3060', 'local-gpu']);
    assert.deepEqual([s.get('local-3060'), s.get('laptop-3060'), s.get('local-gpu')], ['local-3060', 'laptop-3060', 'gpu']);
});

test('rows: an official entry by its prefixes on any lane, other items by what they run (problem level and task apart, arm and engine not); L3 is another problem; a several-task item; tasks chosen at start', async () => {
    const { db, item } = fixture();
    try {
        const OB = require('../lib/officialboard'), OG = require('../lib/officialgrid');
        fs.writeFileSync(process.env.OFFICIAL_BOARD_FILE, JSON.stringify({ current: 'official-v1', sets: { 'official-v1': { status: 'current', problems: ['a', 'b'], attempts: 3, cap_s: 7200 } },
            entries: [{ set: 'official-v1', id: 'p', label: 'P', row: 'local|alpha|q4|x', fresh_prefix: ['official-v1-p3060-', 'official-v1-p4090-'], filter: { model_path_like: ['%alpha%'] } }] }));
        const board = OB.load(process.env.OFFICIAL_BOARD_FILE);
        const cfg = OG.normaliseConfig({ set: 'official-v1', rows: [{ entry: 'p', model: 'Alpha entry', arm: 'upgraded', armLabel: 'v1.3', detail: 'cfg' }] });
        item({ label: 'official-v1-p3060-l2-pass1-a-1', tasks: ['a'], lane: 'laptop-3060', env: { CODEBENCH_SYSPROMPT: 'v1-3' } });
        item({ label: 'official-v1-p4090-l3-pass2-b-2', tasks: ['b'], lane: 'laptop-4090', env: { CODEBENCH_PROMPT_LEVEL: 'L3', CODEBENCH_SYSPROMPT: 'v1-3' } });
        item({ label: 'x-1', tasks: ['a'] }); item({ label: 'x-2', tasks: ['a', 'b'], env: { CODEBENCH_PROMPT_LEVEL: 'L3' } });          // the same config, another problem level
        item({ label: 'x-3', tasks: ['a'], env: { CODEBENCH_TASK_DRIVER: 'v4.3-2' } });                                                    // another arm
        item({ label: 'x-4', tasks: ['a'], cmd: '/opt/eng-2.0/build/bin/llama-server -m /m/Alpha-Q4_K_M.gguf -c 131072' });                // another engine
        item({ label: 'x-5', tasks: [], source: true });
        const g = await grid({ db, board, cfg });
        assert.deepEqual(g.rows.map((r) => [r.entry === 'p', r.model, r.arm]).filter((x) => x[0]), [[true, 'Alpha entry', 'upgraded']]);
        const p = g.rows.findIndex((r) => r.entry === 'p');
        assert.deepEqual([pend(g, p, 'a'), pend(g, p, 'b@L3')], [['3060 1'], ['4090 1']], 'one row, each box on its own lane');
        const others = g.rows.filter((r) => r.entry !== 'p');
        assert.equal(others.length, 3, 'the prompt level and the problem are not part of a config; the arm and the engine are');
        const x = others.find((r) => r.pending['a@L3']);
        assert.deepEqual([x.pending['a@L3'].map((q) => `${q.short} ${q.n}`), x.pending['b@L3'].map((q) => `${q.short} ${q.n}`), x.pending.a.map((q) => `${q.short} ${q.n}`)], [['gpu 2'], ['gpu 2'], ['gpu 1']], 'each task of a several-task item has its item\'s place');
        assert.ok(g.notes.some((n) => /1 queued item chooses its problems when it starts/.test(n)), g.notes.join('; '));
        assert.ok(!JSON.stringify(g.rows.map((r) => r.cells)).includes('x-9'));
    } finally { db.close(); }
});

test('boxes: a finished run, a running one and an upcoming one in one row; an official row counts its entry, any other the batteries the queue ran for it; the queue does not count itself twice', async () => {
    const { db, item, run } = fixture();
    try {
        const OB = require('../lib/officialboard');
        item({ label: 'done-1', status: 'done', tasks: ['a'] }); item({ label: 'running-1', status: 'running', tasks: ['b'], started: '2026-11-30T00:00:00Z', dir: '/r/running-1' });
        item({ label: 'next-1', tasks: ['c'] }); item({ label: 'next-2', tasks: ['a'] });
        run('done-1', 'a'); run('other', 'c');
        const g = await grid({ db });
        assert.deepEqual([g.rows.length, Object.keys(g.rows[0].cells), Object.keys(g.rows[0].running), Object.keys(g.rows[0].pending).sort()], [1, ['a'], ['b'], ['a', 'c']]);
        assert.equal(g.rows[0].cells.a[0].dir, 'done-1'); assert.ok(!JSON.stringify(g).includes('"other"'));
        assert.deepEqual(g.set.problems.map((p) => p.id).sort(), ['a', 'b', 'c']);
        assert.equal(g.rows[0].running.b.prior.legs, 1);
        // an official row's boxes are its entry's counted attempts, not the queue's labels
        fs.writeFileSync(process.env.OFFICIAL_BOARD_FILE, JSON.stringify({ current: 's', sets: { s: { status: 'current', problems: ['a', 'b'], attempts: 3, cap_s: 7200 } }, entries: [{ set: 's', id: 'p', label: 'P', row: 'local|x', fresh_prefix: 'official-p-', filter: { model_path_like: ['%alpha%'] } }] }));
        const board = OB.load(process.env.OFFICIAL_BOARD_FILE);
        item({ label: 'official-p-l2-pass1-b-1', tasks: ['b'] });
        const h = await grid({ db, board });
        const r = h.rows.find((x) => x.entry === 'p');
        assert.deepEqual([Object.keys(r.pending), Object.keys(r.cells), r.needed, r.free], [['b'], ['a'], 6, false]);
    } finally { db.close(); }
});

test('the queue and the runs empty: a grid that says nothing is queued', async () => {
    const { db } = fixture();
    try {
        const g = await grid({ db });
        assert.deepEqual([g.rows, g.set.problems, g.notes], [[], [], []]);
    } finally { db.close(); }
});

test('the signature moves with a status, a place, a lane\'s pause or a run, and not with the clock', () => {
    const { db, item, run } = fixture();
    try {
        item({ label: 'x', tasks: ['a'] });
        db.exec("INSERT INTO queue_lanes VALUES ('local-gpu', 0)");
        const s = () => QG.signature({ db, catalogTag: 'e' }), seen = [s()];
        const step = (sql) => { db.exec(sql); const n = s(); assert.ok(!seen.includes(n), sql); seen.push(n); };
        assert.equal(s(), seen[0]);
        item({ label: 'y', tasks: ['b'], pos: 20 }); item({ label: 'z', tasks: ['b'], pos: 21 }); seen.push(s());
        // idle-guard and cloud-quota-watch write a place or a status and leave updated_at alone
        step("UPDATE queue_items SET position = CASE label WHEN 'y' THEN 21 ELSE 20 END WHERE label IN ('y', 'z')");
        step("UPDATE queue_items SET status = CASE label WHEN 'y' THEN 'paused' ELSE status END"); step("UPDATE queue_items SET status = CASE label WHEN 'y' THEN 'pending' WHEN 'z' THEN 'paused' ELSE status END");
        step("UPDATE queue_items SET position = 9 WHERE label = 'x'"); step("UPDATE queue_items SET status = 'paused', updated_at = 'v' WHERE label = 'x'"); step("UPDATE queue_lanes SET paused = 1");
        run('b', 'a'); assert.ok(!seen.includes(s()));
    } finally { db.close(); }
});

test('a row is one exact serving config and arm: docs on or off, the agent\'s config, the engine behind a lane\'s wrapper, KV and the number of cards tell rows apart; the card, the port and a continuation do not; a finished run of another arm is not the row\'s', async () => {
    const { db, item, run } = fixture();
    try {
        const cmd = (x = '') => `/w/laptop-3060-llama-server.py -m /m/Alpha-Q4_K_M.gguf -c 131072 ${x}`;
        const on = { CODEBENCH_DOCS: 'on', LAPTOP_LANE_BIN: '/e/bin-prism-b1/llama-server' };
        item({ label: 'p-1', tasks: ['a'], env: on, cmd: cmd('-dev ROCm0 --port 8001') });
        item({ label: 'p-2', tasks: ['b'], env: { ...on, CODEBENCH_DEVICES: 'ROCm1', CODEBENCH_CONTINUE_FROM: 'x', CODEBENCH_ALLOW_RERUN: '1' }, cmd: cmd('-dev ROCm1 --port 8002') });
        assert.equal((await grid({ db })).rows.length, 1, 'card, port, continuation: the same row');
        item({ label: 'd-on', status: 'done', tasks: ['c'], env: on, cmd: cmd('-dev ROCm1') }); item({ label: 'd-off', status: 'done', tasks: ['d'], env: { ...on, CODEBENCH_DOCS: 'off' }, cmd: cmd('-dev ROCm0') });
        run('d-on', 'c'); run('d-off', 'd');
        assert.deepEqual((await grid({ db })).rows.map((r) => Object.keys(r.cells)), [['c']], 'a docs-off run is another arm');
        item({ label: 'p-3', tasks: ['a'], env: { ...on, CODEBENCH_DOCS: 'off' }, cmd: cmd() });
        item({ label: 'p-4', tasks: ['a'], env: { ...on, LAPTOP_LANE_BIN: '/e/bin-prism-b2/llama-server' }, cmd: cmd() });
        item({ label: 'p-5', tasks: ['a'], env: on, cmd: cmd('--cache-type-k q8_0') });
        item({ label: 'p-6', tasks: ['a'], env: on, cmd: cmd('-dev ROCm0,ROCm1') });
        item({ label: 'p-7', tasks: ['a'], env: { ...on, OPENCODE_CONFIG_CONTENT: '{"tools":{"task":false}}' }, cmd: cmd() });
        const g = await grid({ db }), heads = g.rows.map((r) => `${r.model} | ${r.detail}`);
        assert.equal(g.rows.length, 6, heads.join('\n')); assert.equal(new Set(heads).size, 6, `each row says what tells it apart:\n${heads.join('\n')}`);
        assert.ok(heads.some((h) => /docs off/.test(h)), heads.join('\n'));
    } finally { db.close(); }
});

test('the Radiance launcher dir bin-radiance270 ran the 2.8.0 image from 2026-12-10 20:59Z: an item that started then (or has not started) is the config of bin-radiance280, an earlier one is not', async () => {
    const n = await N();
    const flags = '-m /m/rad.rad -c 262144 -dev ROCm0';
    const of = (dir, started) => QG.configOf({ label: 'x', runner: 'opencode', model: 'm', launch_cmd: `/o/sw/${dir}/llama-server ${flags}`, started_at: started, env: {} }, n);
    const now = of('bin-radiance280', null);
    assert.equal(of('bin-radiance270', '2026-12-10T21:19:11Z').key, now.key, 'after the cutover: the same config');
    assert.equal(of('bin-radiance270', null).key, now.key, 'not started: it will run 2.8.0');
    assert.notEqual(of('bin-radiance270', '2026-12-10T10:00:00Z').key, now.key, 'before the cutover: the 2.7.0 era is its own config');
    assert.deepEqual(of('bin-radiance270', '2026-12-10T21:19:11Z').parts, now.parts);
});

test('two cloud items of other models with the same settings are two rows, finished ones too', async () => {
    const { db, item, run } = fixture();
    try {
        for (const [l, m, st, t] of [['c-1', 'claude-a', 'pending', 'a'], ['c-2', 'claude-b', 'pending', 'a'], ['c-3', 'claude-a', 'done', 'b'], ['c-4', 'claude-b', 'done', 'c']]) item({ label: l, lane: 'cloud', cmd: '', model: m, runner: 'claude-cli', status: st, tasks: [t] });
        run('c-3', 'b'); run('c-4', 'c');
        const g = await grid({ db });
        assert.deepEqual(g.rows.map((r) => [Object.keys(r.pending).join(), Object.keys(r.cells).join()]).sort(), [['a', 'b'], ['a', 'c']]);
    } finally { db.close(); }
});

// ------------------------------------------------------------------------------------------------ the route and the page
let uiDir = null;
async function ui(rel) {
    if (!uiDir) {
        uiDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-queuegrid-'));
        require('./uicopy')(path.join(uiDir, 'ui'), { recursive: true, filter: (s) => !/\.bak/.test(s) });
        fs.writeFileSync(path.join(uiDir, 'package.json'), JSON.stringify({ type: 'module' }));
        if (globalThis.window === undefined) globalThis.window = { addEventListener() {} };
    }
    return import(`file://${path.join(uiDir, 'ui', rel)}`);
}
test.after(() => { if (uiDir) fs.rmSync(uiDir, { recursive: true, force: true }); });

test('lane numbers in names only of lanes with something queued or running: an idle lane of the same card does not lengthen a name', async () => {
    const { db, item } = fixture();
    try {
        db.exec("INSERT INTO queue_lanes VALUES ('local-3060', 1), ('laptop-3060', 0), ('local-gpu', 0)");
        item({ label: 'x', tasks: ['a'], lane: 'laptop-3060' });
        assert.deepEqual(pend(await grid({ db }), 0, 'a'), ['3060 1']);
        assert.deepEqual((await grid({ db })).lanes.map((l) => [l.lane, l.short]), [['laptop-3060', '3060'], ['local-3060', 'local-3060']], 'the lanes line: the lane with boxes is named as its boxes are, the idle one that would read the same in full');
        item({ label: 'y', tasks: ['a'], lane: 'local-3060', pos: 1 });   // paused lane: not upcoming, still no reason to lengthen
        assert.deepEqual(pend(await grid({ db }), 0, 'a'), ['3060 1']);
    } finally { db.close(); }
});

test('two rows of the same model say what differs: the row variant and the plugins', async () => {
    const { db, item } = fixture();
    try {
        item({ label: 'x', tasks: ['a'], env: { CODEBENCH_ROW_VARIANT: 'reasoning-high' } }); item({ label: 'y', tasks: ['a'], env: { CODEBENCH_OC_PLUGINS: 'slim' } });
        const g = await grid({ db });
        assert.deepEqual(g.rows.map((r) => r.detail).sort(), ['128k · eng-1.0 · oc plugins slim', '128k · eng-1.0 · row variant reasoning-high'].sort());
    } finally { db.close(); }
});

test('GET /api/queue-grid: the worker builds it, the server adds the running boxes\' counts; a changed queue asks again; a worker that fails is answered here', async () => {
    fs.writeFileSync(process.env.OFFICIAL_BOARD_FILE, JSON.stringify({ current: 's', sets: { s: { status: 'current', problems: ['a'], attempts: 3, cap_s: 7200 } }, entries: [] }));
    fs.rmSync(process.env.OFFICIAL_GRID_FILE, { force: true });
    const Database = require('better-sqlite3');
    fs.rmSync(process.env.BENCH_DB, { force: true });
    const mk = new Database(process.env.BENCH_DB);
    mk.exec(`CREATE TABLE runs (result_path TEXT, battery TEXT, task TEXT, prompt_level TEXT, status TEXT, wall_s REAL, timeout_s REAL, started_at TEXT, launch_command TEXT, model_path TEXT, n_ctx INTEGER, excluded INTEGER, build_info TEXT, runner TEXT, runner_model TEXT,
        tokens_in INTEGER, tokens_out INTEGER, tool_calls INTEGER, assertions_passed INTEGER, assertions_total INTEGER, indexed_at TEXT);
        CREATE TABLE queue_items (id INTEGER PRIMARY KEY, lane TEXT, position REAL, status TEXT, kind TEXT, label TEXT, runner TEXT, model TEXT, launch_cmd TEXT, env_json TEXT, tasks_json TEXT, resolved_tasks_json TEXT, task_source_json TEXT, started_at TEXT, result_dir TEXT, updated_at TEXT);
        CREATE TABLE queue_lanes (lane TEXT PRIMARY KEY, paused INTEGER NOT NULL DEFAULT 0);
        INSERT INTO queue_lanes VALUES ('local-gpu', 0);`);
    mk.exec("INSERT INTO queue_items (id, lane, position, status, kind, label, runner, model, launch_cmd, env_json, tasks_json, started_at, updated_at) VALUES (1,'local-gpu',1,'running','run','b-1','opencode','m','/o/e/build/bin/llama-server -m /m/A-Q4_K_M.gguf -c 4096','{}','[\"a\"]','2026-11-30T00:00:00Z','u'), (2,'local-gpu',2,'pending','run','b-2','opencode','m','/o/e/build/bin/llama-server -m /m/A-Q4_K_M.gguf -c 4096','{}','[\"b\"]',null,'u')");
    mk.close();
    const handlers = {}, ctx = { route: ({ method, path: p, handle }) => { handlers[`${method} ${p}`] = handle; } };
    const cat = { models: [], allTaskIds: ['a', 'b'], diagnosticTaskIds: [] };
    const entry = { etag: '"e1"', body: Buffer.from(JSON.stringify(cat)) };
    let builds = 0, fail = false, slow = null;
    const N2 = await N(), L = await require('../lib/autoqueue').leaderboardModule();
    const build = async (e) => {
        builds++; if (slow) await slow; if (fail) throw new Error('worker gone');
        const db = new Database(process.env.BENCH_DB, { readonly: true });
        try { return await QG.answer({ catalog: JSON.parse(e.body.toString()), L, N: N2, db }); } finally { db.close(); }
    };
    const state = { aqCatalog: async () => cat, aqCatalogEtag: () => '"e1"', catalog: () => ({ get: async () => ({ entry, refresh: null }) }), queueGrid: async (e) => { try { return await build(e); } catch { builds += 100; return QG.answer({ catalog: cat, L, N: N2, db: new Database(process.env.BENCH_DB, { readonly: true }) }); } } };
    require('../routes/official')(ctx, state);
    const get = () => new Promise((resolve) => { const res = { writeHead(c) { this.code = c; }, end(b) { resolve({ code: this.code, body: JSON.parse(String(b)) }); } }; handlers['GET /api/queue-grid']({ url: '/api/queue-grid', headers: {} }, res); });
    const a = await get();
    assert.equal(a.code, 200); assert.equal(a.body.kind, 'queue'); assert.equal(builds, 1);
    assert.equal(a.body.rows[0].pending.b[0].short, 'gpu'); assert.deepEqual(Object.keys(a.body.rows[0].running.a).sort(), ['dir', 'lane', 'since']);   // the lab's internals (task, result_dir, prior) are stripped, no counts yet
    await get(); assert.equal(builds, 1, 'kept');
    const db = new Database(process.env.BENCH_DB); db.prepare("UPDATE queue_items SET position = 3, updated_at = 'v' WHERE id = 2").run(); db.close();
    await get(); assert.equal(builds, 2, 'the queue moved: asked again');
    // an answer in flight for an earlier queue is not this one's
    let go; const gate = new Promise((r) => { go = r; }); slow = gate;
    const set = (v) => { const d = new Database(process.env.BENCH_DB); d.prepare('UPDATE queue_items SET position = ? WHERE id = 2').run(v); d.close(); };
    set(4); const p1 = get(); await new Promise((r) => setTimeout(r, 30)); slow = null;
    set(5); const p2 = get(); await p2; go(); await p1;
    assert.equal(builds, 4, 'the second question was asked of the moved queue');
    await get(); assert.equal(builds, 4, 'and the late answer of the earlier one does not replace it');
    fail = true;
    const db2 = new Database(process.env.BENCH_DB); db2.prepare("UPDATE queue_items SET updated_at = 'w' WHERE id = 2").run(); db2.close();
    const b = await get(); assert.equal(b.code, 200); assert.ok(builds >= 102, 'the worker failed: answered here');
});

test('the page: gray boxes with lane and place, the running marker and the result in one cell; a click lists the places; the switch is off at first and asks nothing until it is on', async () => {
    const G = await ui('official/grid.js');
    const { parseHTML } = require('linkedom');
    const a = { n: 1, status: 'pass', solved: true, wall_s: 60, tokens_in: 1, tokens_out: 2, assertions: { passed: 1, total: 1 }, dir: 'd', started_at: '2026-11-30T00:00:00Z', fresh: false };
    const row = { entry: 'c:x', model: 'Alpha Q4', detail: '128k', free: true, queue: true, arm: null, counted: 1, needed: null, passes: 1, problemsRun: 1, problemsPassed: 1, strength: null, cells: { a: [a] }, running: { b: { since: '2026-11-30T00:00:00Z', lane: 'local-gpu', dir: 'x', tokens_in: 1000, tokens_out: 50 } },
        pending: { a: [{ lane: 'local-gpu', short: 'gpu', n: 1, item: 5, label: 'b-1' }, { lane: 'laptop-4090', short: '4090', n: 3, item: 6, label: 'b-2' }, { lane: 'laptop-4090', short: '4090', n: 4, item: 7, label: 'b-3' }, { lane: 'laptop-4090', short: '4090', n: 5, item: 8, label: 'b-4' }], c: [{ lane: 'local-gpu', short: 'gpu', n: 2, item: 9, label: 'b-5' }] } };
    const set = { id: 'queue', attempts: 3, points: null, order: 'completed', problems: ['a', 'b', 'c', 'd'].map((id) => ({ id, task: id, level: 'L2', points: null, held: false })) };
    const data = { kind: 'queue', title: 'The queue', generatedAt: 1, set, rows: [row], lanes: [{ lane: 'local-gpu', short: 'gpu', pending: 2, running: 1, held: 0, paused: false }, { lane: 'laptop-4090', short: '4090', pending: 3, running: 0, held: 4, paused: false }, { lane: 'local-rocm1', short: 'rocm1', pending: 0, running: 0, held: 208, paused: true, off: 2 }, { lane: 'local-xtx', short: 'xtx', pending: 0, running: 0, held: 0, paused: true, off: 0 }], notes: ['4 held items are not shown', '<b>x</b>'] };
    const html = G.gridHtml(data);
    assert.match(html, /<span class="og-q"[^>]*>gpu 1<\/span><span class="og-q"[^>]*>4090 3<\/span><span class="og-q"[^>]*>4090 4<\/span><span class="og-q og-qmore"[^>]*>\+1<\/span>/, 'the next three and how many more');
    assert.match(html, /✓ 1\/1.*og-q/s, 'the result, then the rectangles'); assert.match(html, /og-runnow/);
    assert.match(html, /class="og-c" data-row="0" data-pid="c"/); assert.match(html, /is-empty/);
    assert.match(html, /row · time per problem · counts/); assert.ok(!/strength \/100/.test(html), 'nor in the corner');
    assert.ok(!/og-str/.test(html), 'no strength to show in the queue'); assert.match(html, /pass 1\/1 · ran 1 · queued 5</);
    const panel = G.panelHtml(row, set.problems[0], [a], set, { pending: row.pending.a });
    assert.match(panel, /in the queue/); assert.match(panel, /local-gpu: place 1/); assert.match(panel, /b-1/);
    const { document } = parseHTML('<!doctype html><html><head></head><body><div id="h"></div></body></html>');
    const el = document.getElementById('h');
    const m = G.mountGrid(el, { load: async () => structuredClone(data), intervalMs: 0 });
    await new Promise((r) => setTimeout(r, 20));
    assert.match(el.textContent, /The queue/); assert.match(el.textContent, /5 upcoming runs · 2 lanes/); assert.match(el.textContent, /4 held items are not shown/);
    assert.match(el.textContent, /gpu: 2 queued, 1 running · 4090: 3 queued, 4 held · rocm1: paused, 2 waiting, 208 held · xtx: paused/);
    assert.ok(el.innerHTML.includes('&lt;b&gt;x&lt;/b&gt;'), 'escaped');
    const td = [...el.querySelectorAll('td.og-c[data-pid]')].find((x) => x.dataset.pid === 'c');
    td.click(); assert.match(document.body.textContent, /in the queue/); m.stop();
    // the switch on Lab › Live
    const Q = await ui('official/queue.js');
    assert.equal(typeof Q.queueSwitch, 'function');
    const host = document.createElement('div'); document.body.append(host);
    let asked = 0;
    const sw = Q.queueSwitch(host, { load: async () => { asked++; return structuredClone(data); } });
    assert.equal(host.querySelector('button').getAttribute('aria-checked'), 'false'); assert.equal(asked, 0, 'off: nothing is asked');
    host.querySelector('button').click(); await new Promise((r) => setTimeout(r, 20));
    assert.equal(asked, 1); assert.equal(host.querySelector('button').getAttribute('aria-checked'), 'true'); assert.match(host.textContent, /The queue/);
    sw.setVisible(false); await new Promise((r) => setTimeout(r, 20));
    assert.equal(host.querySelector('[data-queue-grid]').classList.contains('hidden'), true, 'another Lab page: hidden, and no longer polled');
    sw.setVisible(true); host.querySelector('button').click();
    assert.equal(host.querySelector('button').getAttribute('aria-checked'), 'false'); assert.match(host.innerHTML, /data-queue-grid/);
    sw.stop();
});

test('Lab › Live only: the page module draws the switch there and nowhere else, off, and leaving the page stops the polling', async () => {
    await ui('official/queue.js');
    const { parseHTML } = require('linkedom');
    const was = { window: globalThis.window, document: globalThis.document, fetch: globalThis.fetch };
    const { document } = parseHTML('<!doctype html><html><head></head><body><div id="lab-queue-grid" class="hidden"></div></body></html>');
    let go = null, asked = 0;
    globalThis.document = document; globalThis.window = { addEventListener() {}, Nav: { on(f) { go = f; } } };
    globalThis.fetch = async (u) => { asked++; assert.equal(u, '/api/queue-grid'); return { ok: true, status: 200, json: async () => ({ kind: 'queue', title: 'The queue', generatedAt: 1, set: { id: 'queue', attempts: 3, problems: [], order: 'info' }, rows: [], lanes: [], notes: [] }) }; };
    try {
        await import(`file://${path.join(uiDir, 'ui', 'official', 'queue.js')}?page`);
        const el = document.getElementById('lab-queue-grid');
        go({ tab: 'models', page: 'official-grid' }); assert.equal(el.innerHTML, '');
        go({ tab: 'lab', view: 'queue' }); assert.equal(el.innerHTML, '', 'the Queue page has no switch');
        go({ tab: 'lab', view: 'live' });
        assert.equal(el.classList.contains('hidden'), false); assert.equal(asked, 0);
        el.querySelector('button').click(); await new Promise((r) => setTimeout(r, 20)); assert.equal(asked, 1);
        go({ tab: 'lab', view: 'live', task: 't' }); assert.equal(el.classList.contains('hidden'), true, 'a run\'s page is not Live\'s own');
        assert.equal(el.querySelector('[data-queue-grid]').innerHTML, '', 'stopped');
        go({ tab: 'models' }); go({ tab: 'lab', view: 'live' }); await new Promise((r) => setTimeout(r, 20));
        assert.equal(asked, 2, 'back on Live: shown again'); go({ tab: 'models' });
    } finally { Object.assign(globalThis, was); }
    const pl = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8'), html = fs.readFileSync(path.join(__dirname, '..', 'ui', 'lab', 'view.html'), 'utf8');
    assert.match(pl, /'ui\/official\/queue\.js'/); assert.match(html, /id="lab-queue-grid"/);
});
