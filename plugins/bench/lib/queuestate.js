'use strict';
// What the benchmark queue is doing now, from its tables in the shared database (codebench tools/queue_runner.py
// writes them): each lane's published runtime (queue_lanes.runtime_json: its tap, server and proxy ports, its card) and
// the item running on each lane (queue_items). Read-only, on its own connection, cached `ttlMs`.
// Moved from server4.js laneInfo() (2026-11-26).
//   { at, ok, taps: {lane: port}, running: {lane: item}, runtimes: {lane: runtime} }
// ok = false: the database is there but could not be read (the card checks read that as busy).
const fs = require('fs');

function createQueueState({ dbPath, ttlMs = 5000, now = () => Date.now() } = {}) {
    const cache = { at: 0, ok: true, taps: {}, running: {}, runtimes: {} };
    function read() {
        if (cache.at && now() - cache.at < ttlMs) return cache;
        const taps = {}, running = {}, runtimes = {};
        let ok = true;
        try {
            const Database = require('better-sqlite3');
            const ro = new Database(dbPath(), { readonly: true, fileMustExist: true });
            try {
                const cols = ro.prepare('PRAGMA table_info(queue_lanes)').all().map((c) => c.name);
                if (cols.includes('runtime_json')) for (const r of ro.prepare('SELECT lane, runtime_json FROM queue_lanes').all()) {
                    let j = {}; try { j = JSON.parse(r.runtime_json || '{}') || {}; } catch { j = {}; }
                    if (Number(j.tap_port)) taps[r.lane] = Number(j.tap_port);
                    runtimes[r.lane] = j;
                }
                for (const r of ro.prepare("SELECT id, lane, label, model, launch_cmd, env_json FROM queue_items WHERE status='running'").all()) running[r.lane] = r;
            } finally { ro.close(); }
        } catch { ok = !fs.existsSync(dbPath()); /* no database: no queue */ }
        Object.assign(cache, { at: now(), taps, running, runtimes, ok });
        return cache;
    }
    return { read };
}
module.exports = { createQueueState };
