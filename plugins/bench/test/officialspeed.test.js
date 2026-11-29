'use strict';
// AN OFFICIAL ENTRY'S SPEED IS ONE CARD'S (2026-11-29). Bonsai's and Inkling's official passes 2-3 run on the other laptop card
// (their entries' fresh_prefix lists both cards' prefixes), so lib/officialboard.js freshSpeed must never pool the two:
// speed only ever comes from one exact serving config. Each fresh run's card is its queue item's CODEBENCH_DEVICES, else its
// result's server (a remote lane names its card); a request counts for a run when its own server logged it (csv_run_id names
// the run's battery), or -- logged by no run's server -- when it fell inside the windows of only one card's runs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const FILTER = { model_path_like: ['%Bonsai%PTQ1_0%'], n_ctx: [97280, 97280] };

test('official speed: one figure per card, never pooled; the row shows the first prefix\'s card and says which', () => {
    const OB = require('../lib/officialboard');
    const Database = require('better-sqlite3');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'official-speed-'));
    const db = new Database(path.join(dir, 'bench.sqlite'));
    try {
        db.exec(`CREATE TABLE runs (result_path TEXT, battery TEXT, task TEXT, prompt_level TEXT, status TEXT, wall_s REAL, timeout_s REAL, started_at TEXT,
                launch_command TEXT, model_path TEXT, n_ctx INTEGER, excluded INTEGER, build_info TEXT, runner TEXT);
            CREATE TABLE requests (id INTEGER PRIMARY KEY, csv_run_id TEXT, completed_at TEXT, model_path TEXT, prompt_tokens INTEGER, depth_end INTEGER, gen_tokens INTEGER,
                prefill_tps REAL, gen_tps REAL, aborted INTEGER);
            CREATE TABLE queue_items (label TEXT, launch_cmd TEXT, env_json TEXT);`);
        const P3060 = 'official-v1-bonsai-her8gb-3060-plain-', P4090 = 'official-v1-bonsai-her8gb-4090-plain-';
        const f = path.join(dir, 'official-board.json');
        fs.writeFileSync(f, JSON.stringify({ current: 'official-v1', sets: { 'official-v1': { status: 'current', problems: ['t1', 't2', 't3'], attempts: 3, cap_s: 7200 } },
            entries: [{ set: 'official-v1', id: 'bonsai-plain', label: 'Bonsai plain', row: 'local|bonsai|ptq1|prism:b12232', fresh_prefix: [P3060, P4090], filter: FILTER }] }));
        const MODEL = '/m/Bonsai2.5-27B/Ternary-Bonsai-2.5-27B-PTQ1_0-mtp.gguf';
        const run = db.prepare('INSERT INTO runs VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
        // pass 1 on the 3060 and pass 2 on the 4090, at the same time (the two lanes run side by side)
        const B1 = `${P3060}l2-pass1-t1-1`, B2 = `${P4090}l2-pass2-t1-1`, B3 = `${P3060}l2-pass1-t2-1`;
        run.run(`results/${B1}/t1.json`, B1, 't1', 'L2', 'pass', 3000, 7200, '2026-11-29T10:00:00Z', 'llama-server', MODEL, 97280, 0, 'b12232', 'opencode');
        run.run(`results/${B2}/t1.json`, B2, 't1', 'L2', 'pass', 3000, 7200, '2026-11-29T10:00:00Z', 'llama-server', MODEL, 97280, 0, 'b12232', 'opencode');
        run.run(`results/${B3}/t2.json`, B3, 't2', 'L2', 'fail', 600, 7200, '2026-11-29T12:00:00Z', 'llama-server', MODEL, 97280, 0, 'b12232', 'opencode');
        // B3's result does not say (unreadable): its queue item's CODEBENCH_DEVICES names the same card in another spelling
        const server = { [B1]: { remote: { lane: 'laptop-3060' }, devices: 'CUDA1', machine: { host: 'laptop' } }, [B2]: { remote: { lane: 'laptop-4090' }, devices: 'CUDA0', machine: { host: 'laptop' } } };
        db.prepare('INSERT INTO queue_items VALUES (?,?,?)').run(B3, 'x', JSON.stringify({ CODEBENCH_DEVICES: 'LAPTOP3060' }));
        const readers = { members: () => null, readResult: (rp) => { const b = Object.keys(server).find((x) => rp.includes(`/${x}/`)); return b ? { server: server[b], agent_window: { effective_ctx: 97280 } } : null; } };
        const req = db.prepare('INSERT INTO requests (csv_run_id, completed_at, model_path, prompt_tokens, depth_end, gen_tokens, prefill_tps, gen_tps, aborted) VALUES (?,?,?,?,?,?,?,?,0)');
        for (let i = 0; i < 6; i++) {
            req.run(`log:queue/11-${B1}:${i}`, `2026-11-29T10:1${i}:00Z`, MODEL, 30000, 30000, 500, 300, 20);   // the 3060's own server
            req.run(`log:queue/12-${B2}:${i}`, `2026-11-29T10:1${i}:30Z`, MODEL, 30000, 30000, 500, 900, 40);   // the 4090's, same window
            req.run(null, `2026-11-29T10:2${i}:00Z`, MODEL, 30000, 30000, 500, 600, 30);                           // logged by no run's server, in both windows
        }
        for (let i = 0; i < 3; i++) req.run(null, `2026-11-29T12:0${i}:00Z`, MODEL, 30000, 30000, 500, 300, 21);  // unattributed, in a 3060 window only
        const e = OB.compute(OB.load(f), db, readers).entries[0];
        assert.equal(e.fresh, 3);
        const s = e.speed;
        assert.ok(s, 'a speed');
        assert.deepEqual([s.card, s.band, s.genTps, s.prefillTps, s.n], ['laptop-3060', '32k', 20, 300, 9], 'the first prefix\'s card alone: its own server\'s requests and the unattributed ones only its runs saw');
        assert.match(s.config, /on laptop-3060$/, 'the row says which card');
        assert.deepEqual(s.cards.map((c) => [c.card, c.genTps, c.n]), [['laptop-3060', 20, 9], ['laptop-4090', 40, 6]], 'each card on its own, labelled');
        assert.ok(!JSON.stringify(s).includes('laptop"') && !/pop-os/.test(JSON.stringify(s)), 'no host names in the labels');
    } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('official speed: a requests table without csv_run_id (an older import) still gives one card\'s speed by its windows; the queue item names the card', () => {
    const OB = require('../lib/officialboard');
    const Database = require('better-sqlite3');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'official-speed-old-'));
    const db = new Database(path.join(dir, 'bench.sqlite'));
    try {
        db.exec(`CREATE TABLE runs (result_path TEXT, battery TEXT, task TEXT, prompt_level TEXT, status TEXT, wall_s REAL, timeout_s REAL, started_at TEXT,
                launch_command TEXT, model_path TEXT, n_ctx INTEGER, excluded INTEGER, build_info TEXT, runner TEXT);
            CREATE TABLE requests (completed_at TEXT, model_path TEXT, prompt_tokens INTEGER, depth_end INTEGER, gen_tokens INTEGER, prefill_tps REAL, gen_tps REAL, aborted INTEGER);
            CREATE TABLE queue_items (label TEXT, launch_cmd TEXT, env_json TEXT);`);
        const f = path.join(dir, 'official-board.json');
        fs.writeFileSync(f, JSON.stringify({ current: 'official-v1', sets: { 'official-v1': { status: 'current', problems: ['t1'], attempts: 3, cap_s: 7200 } },
            entries: [{ set: 'official-v1', id: 'x', label: 'X', row: 'local|x|q|e', fresh_prefix: 'official-v1-x-', filter: { model_path_like: ['%x.gguf'] } }] }));
        db.prepare('INSERT INTO runs VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run('results/official-v1-x-1/t1.json', 'official-v1-x-1', 't1', 'L2', 'pass', 600, 7200, '2026-11-29T10:00:00Z', '', '/m/x.gguf', 131072, 0, '', 'opencode');
        // the lane shows the server one card, which it calls ROCm0: the queue item names the physical one
        db.prepare('INSERT INTO queue_items VALUES (?,?,?)').run('official-v1-x-1', 'x', JSON.stringify({ CODEBENCH_DEVICES: 'ROCm1', HIP_VISIBLE_DEVICES: '1' }));
        for (let i = 0; i < 5; i++) db.prepare('INSERT INTO requests VALUES (?,?,?,?,?,?,?,0)').run(`2026-11-29T10:0${i}:00Z`, '/m/x.gguf', 5000, 6000, 300, 1000, 50);
        const e = OB.compute(OB.load(f), db, { members: () => null, readResult: () => ({ server: { devices: 'ROCm0', machine: { host: 'pop-os' } } }) }).entries[0];
        assert.deepEqual([e.speed.card, e.speed.band, e.speed.genTps, e.speed.cards.length], ['ROCm1', '8k', 50, 1]);
        assert.ok(!/pop-os/.test(JSON.stringify(e.speed)));
    } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
