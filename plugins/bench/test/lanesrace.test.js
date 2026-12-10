'use strict';
// The monitor.lanes hook failed with "Cannot read properties of undefined (reading 'id')" (12-10, the pm2 error log). lanes()
// listed the busy lanes from the queue state, then read `info.running[lane]` per lane -- but `info` is the state's own cache
// object, which any laneInfo() call inside the loop (relayForLane, laneBatteryLive, ...) refreshes in place once its 5 s are
// up (or empties when the database is busy for a moment). A lane whose item finished meanwhile read as undefined and its
// `.id` threw: the whole answer was lost (the Monitor and the sidebar saw no lanes). One snapshot per answer, and a lane
// whose item is gone is left out of the next one.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

test('lanes(): an item that finishes while the answer is being built no longer loses the whole answer', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lanesrace-'));
    const dbPath = path.join(dir, 'bench.sqlite');
    process.env.BENCH_DB = dbPath;   // before lib/db.js is first loaded
    const Database = require('better-sqlite3');
    const db = new Database(dbPath);
    db.exec(fs.readFileSync(path.join(__dirname, '..', '..', '..', 'db', 'schema.sql'), 'utf-8'));
    for (const [lane, tap] of [['local-gpu', 18181], ['local-rocm1', 18182]]) {
        db.prepare('INSERT INTO queue_lanes (lane, paused, runtime_json) VALUES (?, 0, ?)').run(lane, JSON.stringify({ tap_port: tap, server_port: tap - 100 }));
        db.prepare("INSERT INTO queue_items (lane, kind, status, label, model, position) VALUES (?, 'run', 'running', ?, 'local-128k', 1)").run(lane, `leg-${lane}`);
    }
    const realNow = Date.now;
    let skew = 0;
    Date.now = () => realNow() + skew;
    const { createLanes } = require('../lib/lanes');
    let moved = false;
    // the first lane's card lookup is where time passes: 6 s later (the state's cache is stale) the second lane's item has finished
    const ctx = { config: () => ({}), externalServer: () => null, externalPrefill: () => null, telemetry: () => null, lanesChanged() {}, broadcastLaneCompletion() {},
        requestSamples: { identity: () => null, put() {} },
        topology: () => { if (!moved) { moved = true; skew += 6000; db.prepare("UPDATE queue_items SET status='done' WHERE lane='local-rocm1'").run(); } return null; } };
    const state = { catalog: () => ({ peek: () => null }), queue: () => ({ runningFor: () => null }) };
    const L = createLanes(ctx, state);
    try {
        let out;
        assert.doesNotThrow(() => { out = L.lanes(); });
        assert.deepStrictEqual(out.map((r) => [r.lane, r.item]), [['local-gpu', 'leg-local-gpu'], ['local-rocm1', 'leg-local-rocm1']], 'the answer is one snapshot: both lanes, as they were when it began');
        assert.deepStrictEqual(out[0].experiment, { id: null, title: 'no experiment', kind: 'none' }, 'each lane record names the experiment of its item (lib/itemexperiment.js)');
        assert.ok(!L.lanes().some((r) => r.lane === 'local-rocm1'), 'the next answer reads the finished item and lists only the lane still running');
    } finally {
        Date.now = realNow; L.stop(); db.close(); fs.rmSync(dir, { recursive: true, force: true });
    }
});
