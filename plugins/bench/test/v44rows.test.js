'use strict';
// V4.4 AND B4 COUNT THE SAME (2026-12-08, Kyle: "Yes 4.4 and B4 runs count the same."). Task driver v4.4 is candidate B4's
// build released (cand-1203b4, only its version changed) and system prompt v1-3b is cand-1201b2's text byte for byte, so a run
// recorded under the released names files in the SAME row as the candidate's runs: one identity, by part, in the row key and
// the schedule key (lib/models.js promptWithoutLevel + rowVariant; the browser's ui/shared/leaderboard.js promptVariant), in
// the official board's variant entries (lib/officialboard.js) and in official-fill.py. The row keeps the candidate's keys
// (every stored row, board entry and floor key stays what it was); `taskdriver-cand-1201b2` (B2, a DRIVER) is another build
// and stays apart. A declared row variant v44-<x> is the B4 floor's candb4-<x>.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const M = require('../lib/models');
const ID = require('../lib/configid');

const lb = () => import('../ui/shared/leaderboard.js');
const Q4 = '/m/Qwen4-35B-A3B-UD-IQ4_XS-00001-of-00002.gguf';
const LAUNCH = `/b/llama-server -m ${Q4} -c 131072 -ngl 999 -fa on -np 1 --jinja --cache-type-k q8_0 --cache-type-v q8_0 -dev ROCm1`;
const cfg = (o = {}) => ({ runner: 'opencode', model: 'llama-local/local-128k', prompt_level: 'L2', harness_mode: 'agentic', timeout_s: 7200, ...o });
const B4 = '+sysprompt-cand-1201b2+taskdriver-cand-1203b4', V44 = '+sysprompt-v1-3b+taskdriver-v4.4';

test('the prompt facet: v1-3b + v4.4 is cand-1201b2 + cand-1203b4, by part, server and browser alike; B2 as a driver is not', async () => {
    const L = await lb();
    const same = [[`L3+docs${V44}`, `L3+docs${B4}`, `L2+docs${B4}`], [`L2${V44}`, `L2${B4}`, `L2${B4}`],
        ['L2+sysprompt-v1-3b+taskdriver-cand-1203b4', `L2${B4}`, `L2${B4}`], ['L2+sysprompt-cand-1201b2+taskdriver-v4.4', `L2${B4}`, `L2${B4}`]];
    for (const [a, b, want] of same) {
        assert.equal(M.promptWithoutLevel(a), want, a); assert.equal(M.promptWithoutLevel(b), want, b);
        assert.equal(`L2+${L.promptVariant(a)}`, want, `browser: ${a}`);
    }
    // B2's driver key, v1-3 and v4.3-2 are other rows
    assert.equal(M.promptWithoutLevel('L2+sysprompt-v1-3b+taskdriver-cand-1201b2'), 'L2+sysprompt-cand-1201b2+taskdriver-cand-1201b2');
    assert.equal(M.promptWithoutLevel('L2+sysprompt-v1-3+taskdriver-v4.3-2'), 'L2+sysprompt-v1-3+taskdriver-v4.3-2');
    assert.equal(L.promptVariant('L3+sysprompt-v1-3+taskdriver-v4.3-2'), 'sysprompt-v1-3+taskdriver-v4.3-2');
    assert.deepEqual(M.PROMPT_BIT_ALIAS, L.PROMPT_BIT_ALIAS, 'one table in both copies');
});

test('a declared row variant v44-<x> is the B4 floor row candb4-<x>; other variants are as written', () => {
    assert.equal(M.rowVariant('/b/llama-server -m x #row-variant=v44-qwen4-polystrata').key, 'rv:candb4-qwen4-polystrata');
    assert.equal(M.rowVariant('/b/llama-server -m x #row-variant=candb4-qwen4-polystrata').key, 'rv:candb4-qwen4-polystrata');
    assert.equal(M.rowVariant('/b/llama-server -m x #row-variant=v44-avalon3f0b').key, 'rv:candb4-avalon3f0b');
    assert.equal(M.rowVariant('/b/llama-server -m x #row-variant=q4-reasoning-0.9').key, 'rv:q4-reasoning-0.9');
});

test('one row and one schedule key: a v4.4 run and a B4 run of the same config are the same identity (docs either way, any level)', () => {
    M.configure({ queueLaunch: new Map(), weightsRegistry: { paths: {} } });
    try {
        const spec = (pl, rv) => ({ dir: 'b', config: cfg({ prompt_level: pl }), launch: LAUNCH, env: rv ? { CODEBENCH_ROW_VARIANT: rv } : {} });
        const k = (pl, rv) => ID.identityOfSpec(spec(pl, rv)).key;
        assert.equal(k(`L3+docs${V44}`), k(`L3+docs${B4}`));
        assert.equal(k(`L2${V44}`), k(`L2${B4}`));
        assert.equal(k(`L2${V44}`, 'v44-qwen4'), k(`L2${B4}`, 'candb4-qwen4'));
        assert.notEqual(k(`L2${V44}`), k('L2+sysprompt-v1-3+taskdriver-v4.3-2'), '4.3-2 is another config');
        assert.notEqual(k(`L2${V44}`), k('L2+sysprompt-cand-1201b2+taskdriver-cand-1201b2'), 'B2 is another config');
        assert.notEqual(k(`L2${V44}`, 'v44-qwen4'), k(`L2${V44}`), 'a declared variant is still its own row');
        // the candidate's key is the one every stored B4 row already has: byte for byte
        assert.match(k(`L2${B4}`), /"prompt_level":"L2\+sysprompt-cand-1201b2\+taskdriver-cand-1203b4"/);
    } finally { M.configure({}); }
});

test('the official board: a B4 variant entry counts the v4.4 runs (level suffix and item env alike); B2 and 4.3-2 never', () => {
    const OB = require('../lib/officialboard');
    const Database = require('better-sqlite3');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v44rows-'));
    const db = new Database(path.join(dir, 'bench.sqlite'));
    try {
        db.exec(`CREATE TABLE runs (result_path TEXT, battery TEXT, task TEXT, prompt_level TEXT, status TEXT, wall_s REAL, timeout_s REAL, started_at TEXT,
            launch_command TEXT, model_path TEXT, n_ctx INTEGER, excluded INTEGER, build_info TEXT, runner TEXT);
            CREATE TABLE requests (completed_at TEXT, model_path TEXT, prompt_tokens INTEGER, depth_end INTEGER, gen_tokens INTEGER, prefill_tps REAL, gen_tps REAL, aborted INTEGER);
            CREATE TABLE queue_items (label TEXT, launch_cmd TEXT, env_json TEXT);`);
        const qi = db.prepare('INSERT INTO queue_items VALUES (?,?,?)'), ins = db.prepare('INSERT INTO runs VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
        let n = 0;
        const run = (bat, task, lvl, env, at, status = 'fail') => {
            qi.run(bat, LAUNCH, JSON.stringify({ CODEBENCH_DOCS: 'on', ...env }));
            ins.run(`results/${bat}/${task}-${n++}.json`, bat, task, lvl, status, 900, 7200, at, LAUNCH, Q4, 131072, 0, 'b12973', 'opencode');
        };
        const VB4 = { CODEBENCH_SYSPROMPT: 'cand-1201b2', CODEBENCH_TASK_DRIVER: 'cand-1203b4' }, VE44 = { CODEBENCH_SYSPROMPT: 'v1-3b', CODEBENCH_TASK_DRIVER: 'v4.4' };
        run('official-v1-qwen4-candb4-l2-pass1-1', 't1', `L2+docs${B4}`, VB4, '2026-12-04T00:00:00Z', 'pass');
        run('floor-qwen4-high-rocm1-v44-l3-1', 't2', `L3+docs${V44}`, { ...VE44, CODEBENCH_PROMPT_LEVEL: 'L3' }, '2026-12-08T12:00:00Z', 'pass');
        run('floor-qwen4-high-rocm1-v44-l2-2', 't1', `L2+docs${V44}`, VE44, '2026-12-08T13:00:00Z');
        run('b2-run', 't1', 'L2+docs+sysprompt-cand-1201b2+taskdriver-cand-1201b2', { CODEBENCH_SYSPROMPT: 'cand-1201b2', CODEBENCH_TASK_DRIVER: 'cand-1201b2' }, '2026-12-02T00:00:00Z');
        run('v432-run', 't1', 'L2+docs+sysprompt-v1-3+taskdriver-v4.3-2', { CODEBENCH_SYSPROMPT: 'v1-3', CODEBENCH_TASK_DRIVER: 'v4.3-2' }, '2026-12-03T00:00:00Z');
        const f = path.join(dir, 'official-board.json');
        fs.writeFileSync(f, JSON.stringify({ current: 'official-v1.1', sets: { 'official-v1.1': { status: 'current', problems: ['t1', 't2@L3'], attempts: 3, cap_s: 7200 } },
            entries: [{ set: 'official-v1.1', id: 'qwen4-candb4', label: 'Qwen4 + B4', row: `local|Qwen4-35B-A3B|UD-IQ4_XS~${B4.slice(1)}|llama.cpp:b12973`,
                fresh_prefix: 'official-v1-qwen4-candb4-', filter: { model_path_like: ['%Qwen4-35B-A3B-UD-IQ4_XS%'], n_ctx: 131072, level_suffix: B4, variant_env: VB4 } }] }));
        const [e] = OB.compute(OB.load(f), db, { readResult: () => null, members: () => null }).entries;
        assert.deepEqual(e.problems, { t1: { attempts: 2, passes: 1, fresh: 1 }, 't2@L3': { attempts: 1, passes: 1, fresh: 0 } });
    } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('v4.4b: the -preedge twin battery is its item\'s (launch, row variant, env), so the pre-edge grade files in the B4 row; the final grade is its own v4.4b row', () => {
    const m = M.addPreedgeTwins(new Map([['floor-qwen4-l2-1', '/b/llama-server -m x #row-variant=v44-qwen4'], ['floor-qwen4-l2-1-preedge', 'own']]));
    assert.equal(m.get('floor-qwen4-l2-1-preedge'), 'own', 'a battery of that name keeps its own');
    const m2 = M.addPreedgeTwins(new Map([['floor-qwen4-l2-2', '/b/llama-server -m x #row-variant=v44-qwen4']]));
    assert.equal(m2.get('floor-qwen4-l2-2-preedge'), '/b/llama-server -m x #row-variant=v44-qwen4');
    assert.equal(m2.has('floor-qwen4-l2-2-preedge-preedge'), false);
    // v4.4c: the -preimprove twin (the v4.4b row's attempt) is its item's too
    assert.equal(m2.get('floor-qwen4-l2-2-preimprove'), '/b/llama-server -m x #row-variant=v44-qwen4');
    assert.equal(m2.has('floor-qwen4-l2-2-preedge-preimprove') || m2.has('floor-qwen4-l2-2-preimprove-preedge'), false);
    // the final grade's level is v4.4b: its own row, never the B4 one
    assert.equal(M.promptWithoutLevel('L3+docs+sysprompt-v1-3b+taskdriver-v4.4b'), 'L2+docs+sysprompt-cand-1201b2+taskdriver-v4.4b');
});

test('the official board: a v4.4b run\'s pre-edge twin counts in the B4 entry through its item; the final v4.4b grade does not', () => {
    const OB = require('../lib/officialboard');
    const Database = require('better-sqlite3');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v44brows-'));
    const db = new Database(path.join(dir, 'bench.sqlite'));
    try {
        db.exec(`CREATE TABLE runs (result_path TEXT, battery TEXT, task TEXT, prompt_level TEXT, status TEXT, wall_s REAL, timeout_s REAL, started_at TEXT,
            launch_command TEXT, model_path TEXT, n_ctx INTEGER, excluded INTEGER, build_info TEXT, runner TEXT);
            CREATE TABLE requests (completed_at TEXT, model_path TEXT, prompt_tokens INTEGER, depth_end INTEGER, gen_tokens INTEGER, prefill_tps REAL, gen_tps REAL, aborted INTEGER);
            CREATE TABLE queue_items (label TEXT, launch_cmd TEXT, env_json TEXT);`);
        const qi = db.prepare('INSERT INTO queue_items VALUES (?,?,?)'), ins = db.prepare('INSERT INTO runs VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
        qi.run('floor-qwen4-rocm1-v44b-l2-1', LAUNCH, JSON.stringify({ CODEBENCH_DOCS: 'on', CODEBENCH_SYSPROMPT: 'v1-3b', CODEBENCH_TASK_DRIVER: 'v4.4b' }));
        let n = 0;
        const run = (bat, task, lvl, status) => ins.run(`results/${bat}/${task}-${n++}.json`, bat, task, lvl, status, 900, 7200, '2026-12-08T20:00:00Z', LAUNCH, Q4, 131072, 0, 'b12973', 'opencode');
        run('floor-qwen4-rocm1-v44b-l2-1-preedge', 't1', `L2+docs${V44}`, 'fail');                  // the pre-edge grade: the B4 row's attempt
        run('floor-qwen4-rocm1-v44b-l2-1', 't1', 'L2+docs+sysprompt-v1-3b+taskdriver-v4.4b', 'pass'); // the final grade: the v4.4b row's
        const f = path.join(dir, 'official-board.json');
        const VB4 = { CODEBENCH_SYSPROMPT: 'cand-1201b2', CODEBENCH_TASK_DRIVER: 'cand-1203b4' };
        fs.writeFileSync(f, JSON.stringify({ current: 'official-v1.1', sets: { 'official-v1.1': { status: 'current', problems: ['t1'], attempts: 3, cap_s: 7200 } },
            entries: [{ set: 'official-v1.1', id: 'qwen4-candb4', label: 'Qwen4 + B4', row: `local|Qwen4-35B-A3B|UD-IQ4_XS~${B4.slice(1)}|llama.cpp:b12973`,
                fresh_prefix: 'official-v1-qwen4-candb4-', filter: { model_path_like: ['%Qwen4-35B-A3B-UD-IQ4_XS%'], n_ctx: 131072, level_suffix: B4, variant_env: VB4 } }] }));
        const [e] = OB.compute(OB.load(f), db, { readResult: () => null, members: () => null }).entries;
        assert.deepEqual(e.problems, { t1: { attempts: 1, passes: 0, fresh: 0 } });
    } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
