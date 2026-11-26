'use strict';
// OFFICIAL BOARD: PLAIN ROW ONLY (2026-11-25). Kyle 11-25 added multi-clubapp-tewaza9-L3 to official-v1 (46 problems). Its
// "3 of 3" on the laptop Qwen3.8-27B UD-Q4_K_XL entry were a tau-harness run (runs.runner 'tau', item 1018) and two row
// variants (CODEBENCH_ROW_VARIANT subagents / taskfile, items 1146 / 1211); the FN IQ3_XXS entry's included a
// transcript-ctl row variant (item 1539, Kyle 10-29: its own row). None is the plain row, and as the EARLIEST attempts they
// held the slots a fresh plain attempt needs. lib/officialboard.js countEntry now skips a run whose battery's queue item
// sets a variant key (as sweeps/official-set-1122/official-fill.py PLAIN_ONLY_ENV) or whose runner is not opencode.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

function board(dir) {
    const f = path.join(dir, 'official-board.json');
    fs.writeFileSync(f, JSON.stringify({ current: 'official-v1',
        sets: { 'official-v1': { status: 'current', problems: ['multi-clubapp-tewaza9-L3'], attempts: 3, cap_s: 7200 } },
        entries: [{ set: 'official-v1', id: 'q27-laptop', label: 'Q4', row: 'local|Qwen3.8-27B|Q4_K_XL|llama.cpp:b300-06cad0b', fresh_prefix: 'official-v1-q27-',
            filter: { model_path_like: ['%Qwen3.8-27B-UD-Q4_K_XL%'], n_ctx: [128000, 131072], kv: 'q8_0', engine: 'llama-rpc/moecache-06cad0b/bin' } }] }));
    return f;
}
// 2026-11-25 (compositecredit-1125): compute() now reads each attempt's stored result (agent window, a composite's bugs) from the
// codebench tree by default; these tests are about the plain-row filter, so they read none (pass/fail, no window check)
const NO_STORED = { readResult: () => null, members: () => null };
const BIN = { LAPTOP_LANE_BIN: '/home/u/llama-rpc/moecache-06cad0b/bin/llama-server', CODEBENCH_DEVICES: 'LAPTOP4090' };

function fixture(withRunner) {
    const Database = require('better-sqlite3');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'official-plain-'));
    const db = new Database(path.join(dir, 'bench.sqlite'));
    db.exec(`CREATE TABLE runs (result_path TEXT, battery TEXT, task TEXT, prompt_level TEXT, status TEXT, wall_s REAL, timeout_s REAL, started_at TEXT,
        launch_command TEXT, model_path TEXT, n_ctx INTEGER, excluded INTEGER, build_info TEXT${withRunner ? ', runner TEXT' : ''});
        CREATE TABLE requests (completed_at TEXT, model_path TEXT, prompt_tokens INTEGER, depth_end INTEGER, gen_tokens INTEGER, prefill_tps REAL, gen_tps REAL, aborted INTEGER);
        CREATE TABLE queue_items (label TEXT, launch_cmd TEXT, env_json TEXT);`);
    const qi = db.prepare('INSERT INTO queue_items VALUES (?,?,?)');
    const ins = db.prepare(`INSERT INTO runs VALUES (${new Array(withRunner ? 14 : 13).fill('?').join(',')})`);
    let n = 0;
    const run = (bat, env, at, o = {}) => {
        qi.run(bat, 'tools/laptop-llama-server.py -m /m/Qwen3.8-27B-UD-Q4_K_XL.gguf -c 131072', JSON.stringify({ ...BIN, ...env }));
        const row = [`results/${bat}/t-${n++}.json`, bat, 'multi-clubapp-tewaza9-L3', 'L2', o.status || 'fail', 3000, 10800, at,
            'llama-server -m /m/Qwen3.8-27B-UD-Q4_K_XL.gguf -c 131072 --cache-type-k q8_0', '/m/Qwen3.8-27B-UD-Q4_K_XL.gguf', 131072, 0, null];
        if (withRunner) row.push(o.runner || 'opencode');
        ins.run(...row);
    };
    return { dir, db, run };
}

test('official board: variant rows and other harnesses never count; the plain runs after them do', () => {
    const OB = require('../plugins/bench/lib/officialboard') /* TRANSITIONAL-BENCH */;
    const { dir, db, run } = fixture(true);
    try {
        // the October variants come FIRST (earliest-3 rule): before the fix they were the entry's three attempts
        run('tau-q27-composites', {}, '2026-10-17T10:00:00Z', { runner: 'tau' });
        run('subcomp-q27-composites', { CODEBENCH_ROW_VARIANT: 'subagents' }, '2026-10-20T05:00:00Z');
        run('taskfile-q27-composites', { CODEBENCH_ROW_VARIANT: 'taskfile', CODEBENCH_TASK_FILE: '1' }, '2026-10-20T22:00:00Z');
        run('driver-q27', { CODEBENCH_TASK_DRIVER: 'enforce' }, '2026-10-21T00:00:00Z');
        run('plugins-q27', { CODEBENCH_OC_PLUGINS: 'checklist' }, '2026-10-22T00:00:00Z');
        run('oc2-q27', { CODEBENCH_RUNNER: 'opencode2' }, '2026-10-23T00:00:00Z', { runner: 'opencode2' });
        // plain attempts
        run('ref-q27-composites', {}, '2026-10-24T00:00:00Z', { status: 'pass' });
        run('official-v1-q27-l2-pass2-20261125', {}, '2026-11-26T00:00:00Z');
        const out = OB.compute(OB.load(board(dir)), db, NO_STORED);
        const e = out.entries[0];
        assert.deepEqual(e.problems['multi-clubapp-tewaza9-L3'], { attempts: 2, passes: 1, fresh: 1 }, 'only the two plain runs count');
        assert.equal(e.counted, 2); assert.equal(e.needed, 3); assert.equal(e.complete, false);
    } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('official board: a runs table without a runner column still counts (env checks only)', () => {
    const OB = require('../plugins/bench/lib/officialboard') /* TRANSITIONAL-BENCH */;
    const { dir, db, run } = fixture(false);
    try {
        run('subcomp-q27-composites', { CODEBENCH_ROW_VARIANT: 'subagents' }, '2026-10-20T05:00:00Z');
        run('ref-q27-composites', {}, '2026-10-24T00:00:00Z', { status: 'pass' });
        const e = OB.compute(OB.load(board(dir)), db, NO_STORED).entries[0];
        assert.equal(e.error, undefined, String(e.error));
        assert.deepEqual(e.problems['multi-clubapp-tewaza9-L3'], { attempts: 1, passes: 1, fresh: 0 });
    } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
