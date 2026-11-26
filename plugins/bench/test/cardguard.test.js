'use strict';
// Which queue work holds this machine's cards (lib/cardguard.js; moved from LL-Dash lib/gpusafety.js, 2026-11-26), and
// the plugin's answers to the core's card questions (deviceProbe.busy / hardBusy, launch.busyCards) from a queue
// database.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const core = require('../lib/core');
const g = require('../lib/cardguard');

// A process table of 2026-10-17, trimmed: the local-gpu lane serving Strata on 18080 behind the agent proxy on
// 127.0.0.1:8080, two idle local runners, a laptop lane, the dashboard and its monitor.py.
const P = (pid, ppid, cmd) => ({ pid, ppid, cmd });
const PROCS = [
    P(1468, 1, 'PM2 v7.0.3: God Daemon (/home/u/.pm2)'),
    P(227397, 1468, 'python3 /home/u/code/codebench/tools/queue_runner.py --lane local-rocm1'),
    P(227525, 1468, 'python3 /home/u/code/codebench/tools/queue_runner.py --lane local-xtx'),
    P(332738, 1468, 'python3 /home/u/code/codebench/tools/queue_runner.py --lane local-gpu'),
    P(3565284, 332738, '/home/u/AI/Strata/.venv/bin/python serve/server.py --engine strata --config /home/u/AI/Strata/x.json --port 18080'),
    P(3565398, 3565284, '/home/u/AI/Strata/engine/strata --serve --pack /p'),
    P(3567309, 332738, 'node /home/u/code/codebench/tools/record-proxy.js --listen 8080 --upstream 18080 --tap 18090'),
    P(3567335, 332738, 'flock /tmp/codebench-lldash.lock timeout 259200 python3 /home/u/code/codebench/harness/run.py --runner opencode'),
    P(476515, 1468, 'python3 /home/u/code/codebench/tools/queue_runner.py --lane laptop-4090'),
    P(2977351, 476515, 'node /home/u/code/codebench/tools/record-proxy.js --listen 18480 --upstream 18180'),
    P(2151007, 1468, 'node /home/u/dashboard/server4.js'),
    P(2151039, 2151007, 'python3 monitor.py'),
];

test('localQueueWork: a local lane counts when its runner has processes under it; idle runners and other machines\' lanes do not', () => {
    const w = g.localQueueWork(PROCS);
    assert.deepStrictEqual(w.map((x) => x.lane), ['local-gpu']);
    assert.ok(w[0].pids.includes(3565398) && !w[0].pids.includes(332738), 'the engine counts, the runner itself does not');
    assert.deepStrictEqual(g.localQueueWork(PROCS.filter((p) => p.ppid !== 332738 && p.ppid !== 3565284)), []);
});

test('hardBusyReason: running local items, queue runners with work, the battery lock, an unreadable queue', () => {
    assert.strictEqual(g.hardBusyReason({}), null);
    assert.match(g.hardBusyReason({ runningItems: [{ id: 1076, lane: 'local-gpu' }] }), /queue item 1076 is running on lane local-gpu/);
    assert.strictEqual(g.hardBusyReason({ runningItems: [{ id: 1054, lane: 'laptop-4090' }, { id: 9, lane: 'cloud' }] }), null);
    assert.match(g.hardBusyReason({ queueWork: g.localQueueWork(PROCS) }), /the local-gpu queue runner has work running/);
    assert.match(g.hardBusyReason({ lockHeld: true }), /battery holds the model server/);
    assert.match(g.hardBusyReason({ queueUnread: true }), /could not be read/);
});

// The plugin registered against a fake core whose database is a scratch file with the queue's two tables.
function withPlugin(rows, fn) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-cards-'));
    const dbPath = path.join(dir, 'q.sqlite');
    const Database = require('better-sqlite3');
    const d = new Database(dbPath);
    d.exec("CREATE TABLE queue_lanes (lane TEXT PRIMARY KEY, runtime_json TEXT); CREATE TABLE queue_items (id INTEGER PRIMARY KEY, lane TEXT, label TEXT, model TEXT, launch_cmd TEXT, env_json TEXT, status TEXT)");
    for (const [lane, rt] of Object.entries(rows.lanes || {})) d.prepare('INSERT INTO queue_lanes VALUES (?, ?)').run(lane, JSON.stringify(rt));
    for (const it of rows.items || []) d.prepare('INSERT INTO queue_items (id, lane, label, model, launch_cmd, env_json, status) VALUES (?,?,?,?,?,?,?)').run(it.id, it.lane, it.label || null, null, it.launch_cmd || null, it.env_json || null, 'running');
    d.close();
    const hooks = {};
    const ctx = {
        name: 'bench', log: { info() {}, warn() {} }, config: () => ({}),
        lib: (n) => (n === 'db' ? { DB_PATH: dbPath } : core.checkout(n)),
        hook: (n, f) => { hooks[n] = f; }, configKeys() {}, route() {}, timer() {}, tab() {}, page() {}, cli() {}, tables() {}, onStart() {}, onShutdown() {},
        topology: () => ({ cards: [] }), modelRoots: () => [], parseBody: async () => '', launchState: () => ({ state: 'stopped' }),
        broadcastEvent() {}, cachedDevices: () => null, deviceNames: () => null, loopback: () => ({ port: 0, session: 'x' }),
        telemetry: () => null, externalServer: () => null, externalPrefill() {}, lanesChanged() {}, broadcastLaneCompletion() {}, requestSamples: { put() {}, identity: () => null },
    };
    delete require.cache[require.resolve('../index.js')];
    require('../index.js').register(ctx);
    try { return fn(hooks); } finally { core.init(null); fs.rmSync(dir, { recursive: true, force: true }); }
}

test('the hooks answer from the queue database: a local item makes probes wait and holds its lane\'s card for launches', () => {
    withPlugin({ lanes: { 'local-gpu': {} }, items: [{ id: 7, lane: 'local-gpu', label: 'b1', env_json: '{}' }] }, (h) => {
        assert.match(h['deviceProbe.busy'](), /queue item 7 is running on lane local-gpu/);
        assert.match(h['deviceProbe.hardBusy'](), /queue item 7/);
        // a local item that names no card holds every card; the core refuses a launch that needs one of them
        const busy = h['launch.busyCards']({ cards: [{ key: 'id:CUDA0', label: 'RTX 3060' }] });
        assert.deepStrictEqual(busy.map((b) => [b.cardKey, b.itemId, b.label]), [['id:CUDA0', 7, 'b1']]);
        const guard = core.checkout('launchguard');
        assert.match(guard.describe(guard.conflicts(['id:CUDA0'], busy)), /the RTX 3060 is running queue item 7 \(b1\)/);
    });
    withPlugin({ lanes: { 'laptop-4090': {} }, items: [{ id: 8, lane: 'laptop-4090' }] }, (h) => {
        assert.strictEqual(h['deviceProbe.busy'](), null, 'another machine\'s lane is not this machine\'s cards');
    });
    withPlugin({}, (h) => {
        assert.strictEqual(h['deviceProbe.busy'](), null);
        assert.deepStrictEqual(h['launch.busyCards']({ cards: [] }), []);
    });
});
