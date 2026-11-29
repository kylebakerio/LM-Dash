'use strict';
// OFFICIAL BOARD: PER-BATTERY OVERRIDES (2026-11-29). Kyle 11-29, of an upgraded Inkling run that finished at 262K just before
// the Inkling rows moved to 131K: "Actually count it as run 2/3 on the 131k row". filter.include_batteries counts a named
// battery's runs whatever their context; filter.exclude_batteries never counts a named battery. Exact names only: the 131K
// entry's context filter still keeps every other 262K run out.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SUF = '+sysprompt-v1-3+taskdriver-v4.3-2';
const V13 = { CODEBENCH_SYSPROMPT: 'v1-3', CODEBENCH_TASK_DRIVER: 'v4.3-2' };
const ENGINE = 'bin-polystrata-v0\\.2\\.20-poly\\.6-sampled/llama-server\\b';
const B262 = 'official-v1-ink-262k-v13-td432-l3-pass1-p-1';        // the 262K run Kyle moved to the 131K row
const OTHER262 = 'official-v1-ink-262k-v13-td432-l3-pass1-q-1';    // another 262K run: stays where it is
const B131 = 'official-v1-ink-131k-v13-td432-l3-pass1-p-1';

function board(dir, { overrides = true } = {}) {
    const f = path.join(dir, 'official-board.json');
    const base = { model_path_like: ['%Inkling-2-Mini-UD-Q3_K_XL.gguf'], engine: ENGINE, level_suffix: SUF, variant_env: V13 };
    fs.writeFileSync(f, JSON.stringify({ current: 'official-v1',
        sets: { 'official-v1': { status: 'current', problems: ['p@L3', 'q@L3'], attempts: 3, cap_s: 7200 } },
        entries: [
            { set: 'official-v1', id: 'ink131', label: 'Inkling 131K', row: 'local|Inkling-2-Mini|UD-Q3_K_XL-131k~x|polystrata:v0.2.20-poly.6', fresh_prefix: 'official-v1-ink-131k-',
                filter: { ...base, n_ctx: 131072, ...(overrides ? { include_batteries: [B262] } : {}) } },
            { set: 'official-v1', id: 'ink262', label: 'Inkling 262K', row: 'local|Inkling-2-Mini|UD-Q3_K_XL~x|polystrata:v0.2.20-poly.6', fresh_prefix: 'official-v1-ink-262k-',
                filter: { ...base, n_ctx: 262144, ...(overrides ? { exclude_batteries: [B262] } : {}) } }] }));
    return f;
}

function fixture() {
    const Database = require('better-sqlite3');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'official-override-'));
    const db = new Database(path.join(dir, 'bench.sqlite'));
    db.exec(`CREATE TABLE runs (result_path TEXT, battery TEXT, task TEXT, prompt_level TEXT, status TEXT, wall_s REAL, timeout_s REAL, started_at TEXT,
        launch_command TEXT, model_path TEXT, n_ctx INTEGER, excluded INTEGER, build_info TEXT, runner TEXT);
        CREATE TABLE requests (completed_at TEXT, model_path TEXT, prompt_tokens INTEGER, depth_end INTEGER, gen_tokens INTEGER, prefill_tps REAL, gen_tps REAL, aborted INTEGER);
        CREATE TABLE queue_items (label TEXT, launch_cmd TEXT, env_json TEXT);`);
    const ins = db.prepare('INSERT INTO runs VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
    const qi = db.prepare('INSERT INTO queue_items VALUES (?,?,?)');
    const run = (bat, task, ctx, at, status) => {
        const launch = `/x/bin-polystrata-v0.2.20-poly.6-sampled/llama-server -m /m/Inkling-2-Mini-UD-Q3_K_XL.gguf -c ${ctx}`;
        qi.run(bat, launch, JSON.stringify(V13));
        ins.run(`results/${bat}/${task}.json`, bat, task, `L3${SUF}`, status, 300, 7200, at, launch, '/m/Inkling-2-Mini-UD-Q3_K_XL.gguf', ctx, 0, '', 'opencode');
    };
    run(B262, 'p', 262144, '2026-11-29T06:09:28Z', 'pass');
    run(OTHER262, 'q', 262144, '2026-11-29T06:15:00Z', 'fail');
    run(B131, 'p', 131072, '2026-11-29T06:29:58Z', 'pass');
    return { dir, db };
}
// the stored results record the agent's window: the 262K runs' is 262144, outside the 131K entry's context
const READERS = { members: () => null, readResult: (rp) => ({ agent_window: { effective_ctx: /262k/.test(rp) ? 262144 : 131072 } }) };

test('official board: include_batteries counts a named battery whatever its context; exclude_batteries drops it; nothing else moves', () => {
    const OB = require('../lib/officialboard');
    const { dir, db } = fixture();
    try {
        const before = OB.compute(OB.load(board(dir, { overrides: false })), db, READERS);
        const [b131, b262] = before.entries;
        assert.deepEqual([b131.problems['p@L3'].attempts, b131.problems['q@L3'].attempts], [1, 0], 'without the override the 131K entry has only its own run');
        assert.deepEqual([b262.problems['p@L3'].attempts, b262.problems['q@L3'].attempts], [1, 1]);
        const after = OB.compute(OB.load(board(dir)), db, READERS);
        const [a131, a262] = after.entries;
        assert.deepEqual(a131.problems['p@L3'], { attempts: 2, passes: 2, fresh: 1 }, 'the 262K run counts on the 131K row; it is not fresh there');
        assert.equal(a131.problems['q@L3'].attempts, 0, 'another 262K run stays out: the context filter is not loosened');
        assert.deepEqual([a262.problems['p@L3'].attempts, a262.problems['q@L3'].attempts], [0, 1], 'and leaves the 262K row');
        // the grid's detail mode: earliest first, so the moved run (it started first) is the row's first attempt
        const set = OB.load(path.join(dir, 'official-board.json')).sets['official-v1'];
        const c = OB.countEntry(db, set, OB.load(path.join(dir, 'official-board.json')).entries[0], OB.queueLaunches(db), READERS, null, { detail: true });
        assert.deepEqual(c._per['p@L3'].map((a) => a.battery), [B262, B131]);
        // normalise: the keys only where given, exact strings
        const n = OB.normalise(JSON.parse(fs.readFileSync(path.join(dir, 'official-board.json'), 'utf8')));
        assert.deepEqual(n.entries[0].filter.include_batteries, [B262]); assert.equal(n.entries[0].filter.exclude_batteries, undefined);
        assert.deepEqual(n.entries[1].filter.exclude_batteries, [B262]); assert.equal(n.entries[1].filter.include_batteries, undefined);
    } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
