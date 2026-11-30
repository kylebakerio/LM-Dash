'use strict';
// An extended TIMEOUT counts once (Kyle 2026-11-29): Bonsai's 8 h composite (TIMEOUT) and its 3 h continuation were shown as two attempts.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const OB = require('../lib/officialboard');
const Database = require('better-sqlite3');

function fixture() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'official-cont-'));
    const db = new Database(path.join(dir, 'bench.sqlite'));
    db.exec(`CREATE TABLE runs (result_path TEXT, battery TEXT, task TEXT, prompt_level TEXT, status TEXT, wall_s REAL, timeout_s REAL, started_at TEXT,
        launch_command TEXT, model_path TEXT, n_ctx INTEGER, excluded INTEGER, build_info TEXT, runner TEXT);
        CREATE TABLE requests (completed_at TEXT, model_path TEXT, prompt_tokens INTEGER, depth_end INTEGER, gen_tokens INTEGER, prefill_tps REAL, gen_tps REAL, aborted INTEGER);
        CREATE TABLE queue_items (label TEXT, launch_cmd TEXT, env_json TEXT);`);
    const board = path.join(dir, 'official-board.json');
    fs.writeFileSync(board, JSON.stringify({ current: 'official-v1',
        sets: { 'official-v1': { status: 'current', problems: ['multi-clubapp-tewaza9-L3'], attempts: 3, cap_s: 7200 } },
        entries: [{ set: 'official-v1', id: 'b', label: 'B', row: 'local|B||x', fresh_prefix: 'b-', filter: { model_path_like: ['%B.gguf%'] } }] }));
    const results = {};
    let n = 0;
    const run = (bat, status, at, cf) => {
        const p = `results/${bat}/t.json`; results[p] = cf ? { status, continued_from: cf } : { status };
        db.prepare('INSERT INTO queue_items VALUES (?,?,?)').run(bat, 'x', '{}');
        db.prepare('INSERT INTO runs VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(p, bat, 'multi-clubapp-tewaza9-L3', 'L2', status, 3000, 7200, at, 'server -m /m/B.gguf', '/m/B.gguf', null, 0, null, 'opencode');
        n++;
    };
    const rd = { readResult: (p) => results[p] || null, members: () => null };
    return { dir, db, board, run, rd };
}
const count = ({ db, board, rd }) => OB.compute(OB.load(board), db, rd).entries[0].problems['multi-clubapp-tewaza9-L3'];

test('a TIMEOUT and the counted continuation of it are one attempt: the continuation', () => {
    const f = fixture();
    try {
        f.run('b-1', 'TIMEOUT', '2026-11-29T06:35:17Z');
        f.run('b-1-cont', 'fail', '2026-11-29T18:00:00Z', { battery: 'b-1', previous_status: 'TIMEOUT' });
        assert.equal(count(f).attempts, 1); assert.equal(count(f).passes, 0);
    } finally { f.db.close(); fs.rmSync(f.dir, { recursive: true, force: true }); }
});

test('a chain of extended TIMEOUTs counts once; an unrelated TIMEOUT and a continuation of an aborted run count as they did', () => {
    const f = fixture();
    try {
        f.run('b-2', 'TIMEOUT', '2026-11-29T01:00:00Z');
        f.run('b-2-cont', 'TIMEOUT', '2026-11-29T10:00:00Z', { battery: 'b-2', previous_status: 'TIMEOUT' });
        f.run('b-2-cont-cont', 'pass', '2026-11-29T20:00:00Z', { battery: 'b-2-cont', previous_status: 'TIMEOUT' });
        assert.deepEqual([count(f).attempts, count(f).passes], [1, 1]);
        f.run('b-3', 'TIMEOUT', '2026-11-30T01:00:00Z');                                                // never continued: its own attempt
        f.run('b-4-cont', 'fail', '2026-11-30T05:00:00Z', { battery: 'b-4', previous_status: 'ABORTED' });   // the source was excluded already
        assert.deepEqual([count(f).attempts, count(f).passes], [3, 1]);
    } finally { f.db.close(); fs.rmSync(f.dir, { recursive: true, force: true }); }
});
