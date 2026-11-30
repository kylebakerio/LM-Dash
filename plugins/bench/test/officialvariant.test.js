'use strict';
// OFFICIAL BOARD: VARIANT ENTRIES (2026-11-27). Kyle 11-27: "let's move all tests and her kit to 1.2 + 4.2"; 11-26: "official
// rows will get the upgraded v1.1 and 4.1 (or 4.2, etc.); we want them the strongest they can be". A v1.2 system prompt + task
// driver v4.2 entry (filter.level_suffix "+sysprompt-v1-2+taskdriver-v4.2", filter.variant_env) counts ONLY runs at that prompt
// whose item set exactly those values; the plain entry of the same config never counts them; the Leaderboard gives the variant
// a row of its own (memory leaderboard-variant-rows), never pooled with the plain row. Before this, countEntry skipped every
// L2+<x> level and every battery whose item set CODEBENCH_SYSPROMPT / CODEBENCH_TASK_DRIVER, so such an entry counted nothing --
// and, written with only the plain fields, it would have counted the PLAIN runs under the variant's label.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SUF = '+sysprompt-v1-2+taskdriver-v4.2';
const V12 = { CODEBENCH_SYSPROMPT: 'v1-2', CODEBENCH_TASK_DRIVER: 'v4.2' };
const NO_STORED = { readResult: () => null, members: () => null };
const FILTER = { model_path_like: ['%hipfire/qwen3.8-27b.mq4-xts'], n_ctx: [128000, 131072], engine: '--kv-mode q8 [\\s\\S]*165cf0e962' };

function board(dir, variantFilter = { level_suffix: SUF, variant_env: V12 }, extra = {}) {
    const f = path.join(dir, 'official-board.json');
    fs.writeFileSync(f, JSON.stringify({ current: 'official-v1',
        sets: { 'official-v1': { status: 'current', problems: ['t1', 't2@L3'], attempts: 3, cap_s: 7200 } },
        entries: [
            { set: 'official-v1', id: 'plain', label: 'hipfire plain', row: 'local|qwen3.8-27b.mq4-xts||hipfire:165cf0e962', fresh_prefix: 'official-v1-hipfire-', filter: FILTER },
            { set: 'official-v1', id: 'v12', label: 'Qwen3.8-27B (hipfire) + v1.2 + v4.2', row: `local|qwen3.8-27b.mq4-xts|~${SUF.slice(1)}|hipfire:165cf0e962`,
                fresh_prefix: ['official-v1-hipfire-v12-td42-', 'floor-hipfire-q27-rocm0-v12td42-'], filter: { ...FILTER, ...variantFilter }, ...extra }] }));
    return f;
}

function fixture() {
    const Database = require('better-sqlite3');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'official-variant-'));
    const db = new Database(path.join(dir, 'bench.sqlite'));
    db.exec(`CREATE TABLE runs (result_path TEXT, battery TEXT, task TEXT, prompt_level TEXT, status TEXT, wall_s REAL, timeout_s REAL, started_at TEXT,
        launch_command TEXT, model_path TEXT, n_ctx INTEGER, excluded INTEGER, build_info TEXT, runner TEXT);
        CREATE TABLE requests (completed_at TEXT, model_path TEXT, prompt_tokens INTEGER, depth_end INTEGER, gen_tokens INTEGER, prefill_tps REAL, gen_tps REAL, aborted INTEGER);
        CREATE TABLE queue_items (label TEXT, launch_cmd TEXT, env_json TEXT);`);
    const launch = '/home/u/codebench/tools/hipfire_shim.py -m /data/models/hipfire/qwen3.8-27b.mq4-xts -c 131072 --kv-mode q8 -dev ROCm0 --bin /home/u/hipfire-165cf0e962-home/bin/hipfire';
    const qi = db.prepare('INSERT INTO queue_items VALUES (?,?,?)');
    const ins = db.prepare('INSERT INTO runs VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
    let n = 0;
    // env: the battery's queue item env (null = no queue item); lvl: the stored prompt_level
    const run = (bat, task, lvl, env, at, o = {}) => {
        if (env) qi.run(bat, launch, JSON.stringify({ CODEBENCH_DEVICES: 'ROCm0', CODEBENCH_DOCS: 'off', ...env }));
        ins.run(`results/${bat}/${task}-${n++}.json`, bat, task, lvl, o.status || 'fail', 900, 7200, at, `/usr/bin/python3 ${launch}`,
            '/data/models/hipfire/qwen3.8-27b.mq4-xts', 131072, 0, 'hipfire v0.4.6 165cf0e962 (gfx1100)', 'opencode');
    };
    return { dir, db, run };
}

test('official board: a v1.2 + v4.2 entry counts only its own prompt and env; the plain entry never counts it', () => {
    const OB = require('../lib/officialboard');
    const { dir, db, run } = fixture();
    try {
        run('ref-plain', 't1', 'L2', {}, '2026-11-20T00:00:00Z', { status: 'pass' });
        run('v42pilot-v12-hipfire', 't1', `L2${SUF}`, V12, '2026-11-27T01:00:00Z', { status: 'pass' });                // the pilot: leveraged
        run('official-v1-hipfire-v12-td42-l2-pass1-c1-202611270200', 't1', `L2${SUF}`, V12, '2026-11-27T02:00:00Z');   // fresh (official-fill)
        run('floor-hipfire-q27-rocm0-v12td42-l3-11271000-1', 't2', `L3${SUF}`, { ...V12, CODEBENCH_PROMPT_LEVEL: 'L3' }, '2026-11-27T03:00:00Z', { status: 'pass' });   // fresh (floor)
        run('manual-v12-noitem', 't2', `L3${SUF}`, null, '2026-11-27T04:00:00Z');                                       // no item: its level decides
        // never the v1.2 + v4.2 row:
        run('v11-v41', 't1', 'L2+sysprompt-v1-1+taskdriver-v4.1', { CODEBENCH_SYSPROMPT: 'v1-1', CODEBENCH_TASK_DRIVER: 'v4.1' }, '2026-11-26T00:00:00Z');
        run('cr-v12', 't1', 'L2+checklist+reinsert+sysprompt-v1-2', { CODEBENCH_SYSPROMPT: 'v1-2', CODEBENCH_OC_PLUGINS: 'checklist,reinsert' }, '2026-11-26T01:00:00Z');
        run('v12-rowvariant', 't2', `L3${SUF}`, { ...V12, CODEBENCH_ROW_VARIANT: 'subagents' }, '2026-11-26T02:00:00Z');
        run('v12-level-but-v11-item', 't2', `L3${SUF}`, { CODEBENCH_SYSPROMPT: 'v1-1', CODEBENCH_TASK_DRIVER: 'v4.2' }, '2026-11-26T03:00:00Z');
        // 11-29: with the offline docs it IS the row (Kyle 11-29: "Only failed official attempts..." -- one row with or without them)
        run('docs-v12', 't1', `L2+docs${SUF}`, { ...V12, CODEBENCH_DOCS: 'on' }, '2026-11-26T04:00:00Z');
        const out = OB.compute(OB.load(board(dir)), db, NO_STORED);
        const [plain, v12] = out.entries;
        assert.deepEqual(plain.problems, { t1: { attempts: 1, passes: 1, fresh: 0 }, 't2@L3': { attempts: 0, passes: 0, fresh: 0 } }, 'the plain entry: its plain run only');
        assert.deepEqual(v12.problems, { t1: { attempts: 3, passes: 1, fresh: 1 }, 't2@L3': { attempts: 2, passes: 1, fresh: 1 } });
        assert.equal(v12.counted, 5); assert.equal(v12.fresh, 2); assert.equal(v12.leveraged, 3);
        assert.deepEqual(v12.freshBatteries.sort(), ['floor-hipfire-q27-rocm0-v12td42-l3-11271000-1', 'official-v1-hipfire-v12-td42-l2-pass1-c1-202611270200']);
        assert.equal(v12.filter, undefined, 'the catalog never carries the filters');
    } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('official board: a variant entry missing its suffix or its env, or with a suffix that is no suffix, is no entry', () => {
    const OB = require('../lib/officialboard');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'official-variant-'));
    try {
        for (const bad of [{ level_suffix: SUF }, { variant_env: V12 }, { level_suffix: 'sysprompt-v1-2', variant_env: V12 }, { level_suffix: SUF, variant_env: {} },
            { level_suffix: SUF, variant_env: { CODEBENCH_SYSPROMPT: 2 } }, { level_suffix: SUF, variant_env: ['CODEBENCH_SYSPROMPT'] }]) {
            const b = OB.normalise(JSON.parse(fs.readFileSync(board(dir, bad), 'utf8')));
            assert.deepEqual(b.entries.map((e) => e.id), ['plain'], JSON.stringify(bad));
        }
        const ok = OB.normalise(JSON.parse(fs.readFileSync(board(dir), 'utf8')));
        assert.deepEqual(ok.entries.map((e) => [e.id, e.filter.level_suffix || null, e.fresh_prefixes]),
            [['plain', null, ['official-v1-hipfire-']], ['v12', SUF, ['official-v1-hipfire-v12-td42-', 'floor-hipfire-q27-rocm0-v12td42-']]]);
        assert.equal(ok.entries[1].fresh_prefix, 'official-v1-hipfire-v12-td42-', 'the first prefix stays the entry\'s fresh_prefix');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------- the Leaderboard (ui/shared/curated.js): a row of its own
let uiDir = null;
async function ui(rel) {
    if (!uiDir) {
        uiDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-officialvariant-'));
        require('./uicopy')(path.join(uiDir, 'ui'), { recursive: true, filter: (s) => !/\.bak/.test(s) });
        fs.writeFileSync(path.join(uiDir, 'package.json'), JSON.stringify({ type: 'module' }));
        if (globalThis.window === undefined) globalThis.window = { addEventListener() {} };
    }
    return import(`file://${path.join(uiDir, 'ui', rel)}`);
}
test.after(() => { if (uiDir) fs.rmSync(uiDir, { recursive: true, force: true }); });

const cell = (passes, attempts) => ({ status: passes ? 'pass' : 'fail', solved: passes > 0, excluded: false, attempts, passes, credit: passes / attempts, ran_at: 1790000000000 });
const cfg = (tasks, pl = 'L2') => ({ key: JSON.stringify(Math.random()), facets: { harness: { prompt_level: pl, harness_mode: 'agentic', timeout_s: 7200 }, build: { build_info: 'b11815-b11815-tarball', dir: 'llama.cpp-b11815/build-hip' }, output: ['--jinja'] },
    prompt_level: pl, harness_mode: 'agentic', timeout_s: 7200, n_ctx: 131072, ctx_label: '128k', runner: 'opencode', dirs: ['some-battery'], agg: { attempted: Object.keys(tasks).length, scored: Object.keys(tasks).length }, tasks });
const model = (key, family, quant, configs) => ({ key, display: `${family} ${quant}`, family, quant, provider: 'local', efforts: [], counts: { qualityTasks: 1, requests: 0 }, quality: {}, configs, speedConfigs: [] });
const ALL = ['t1', 't2', 't3', 't4'];
const cat = (models, extra = {}) => ({ models, allTaskIds: ALL, diagnosticTaskIds: [], taskTotal: 4, ...extra });
const probs = (o) => Object.fromEntries(Object.entries(o).map(([k, [passes, attempts]]) => [k, { passes, attempts, fresh: 0 }]));
const entry = (id, row, label, problems) => ({ set: 'official-v1', id, label, row, needed: 12, counted: Object.values(problems).reduce((s, p) => s + p.attempts, 0),
    complete: Object.values(problems).every((p) => p.attempts >= 3), problems, score: Object.values(problems).reduce((s, p) => s + p.passes, 0) / 12,
    leveraged: 0, fresh: 0, atCap: 0, from: null, to: null, predates: 0, freshBatteries: [], speed: null });

test('curatedBoard: a v1.2 + v4.2 entry shares the model row with the plain one, never pooled: the row shows the strongest ready one (Kyle 11-30)', async () => {
    const { curatedBoard } = await ui('shared/curated.js');
    const set = { status: 'current', problems: ['t1', 't2', 't3', 't4'], attempts: 3, cap_s: 7200, note: null };
    // the catalog's plain config, and a v1.2 + v4.2 config of the same model (its own config, never pooled with the plain one)
    const A = model('local:qwen3.8-27b:q4-k-xl', 'Qwen3.8-27B', 'Q4_K_XL', [cfg({ t1: cell(1, 1), t2: cell(0, 1), t3: cell(0, 1), t4: cell(0, 1) }), cfg({ t1: cell(1, 1), t2: cell(1, 1) }, `L2${SUF}`)]);
    const plainE = entry('q27', 'local|Qwen3.8-27B|Q4_K_XL|llama.cpp:b11815', 'q27 official', probs({ t1: [3, 3], t2: [0, 3], t3: [1, 3], t4: [0, 3] }));
    const vRow = `local|Qwen3.8-27B|Q4_K_XL~${SUF.slice(1)}|llama.cpp:b11815`;
    const vLabel = 'Qwen3.8-27B UD-Q4_K_XL (llama.cpp b11815) + v1.2 + v4.2';
    const filling = entry('q27-v12', vRow, vLabel, probs({ t1: [2, 2], t2: [1, 1], t3: [0, 0], t4: [0, 0] }));
    const done = entry('q27-v12', vRow, vLabel, probs({ t1: [3, 3], t2: [2, 3], t3: [2, 3], t4: [1, 3] }));
    // filling: only the plain row, whose official entry is still the plain one
    const b1 = curatedBoard(cat([A], { officialBoard: { current: 'official-v1', sets: { 'official-v1': set }, entries: [plainE, filling] } }));
    assert.deepEqual(b1.rows.map((r) => [r.key, r.kind, r.official && r.official.id]), [['local|Qwen3.8-27B|Q4_K_XL', 'official', 'q27']]);
    // both ready: one row (Kyle 11-30: "the strongest config of a given quant file"), showing the stronger entry
    const b2 = curatedBoard(cat([A], { officialBoard: { current: 'official-v1', sets: { 'official-v1': set }, entries: [plainE, done] } }));
    assert.deepEqual(b2.rows.map((r) => [r.key, r.kind, r.official.id]), [['local|Qwen3.8-27B|Q4_K_XL', 'official', 'q27-v12']]);
    const v = b2.rows[0];
    assert.equal(v.config.label, vLabel, 'the row says which entry it shows'); assert.equal(v.setScore, 8 / 12);
    assert.equal(v.otherConfigs >= 1, true, 'the plain entry is counted as another config');
    // and the weaker one when it is the stronger: swap the results
    const plainStrong = entry('q27', 'local|Qwen3.8-27B|Q4_K_XL|llama.cpp:b11815', 'q27 official', probs({ t1: [3, 3], t2: [3, 3], t3: [3, 3], t4: [2, 3] }));
    const b3 = curatedBoard(cat([A], { officialBoard: { current: 'official-v1', sets: { 'official-v1': set }, entries: [plainStrong, done] } }));
    assert.equal(b3.rows[0].official.id, 'q27');
});

// ---------------------------------------------------------------- 2026-11-29: the offline docs, one row either way
test('official board: a run with the offline docs counts in its row (plain and variant); a voided docs-off fail does not', () => {
    const OB = require('../lib/officialboard');
    const { dir, db, run } = fixture();
    try {
        run('official-v1-hipfire-l3-pass1-docsoff-pass', 't2', 'L3', { CODEBENCH_PROMPT_LEVEL: 'L3' }, '2026-11-28T01:00:00Z', { status: 'pass' });
        run('official-v1-hipfire-l2-pass1-docson', 't1', 'L2+docs', { CODEBENCH_DOCS: 'on' }, '2026-11-29T02:00:00Z', { status: 'pass' });
        run('official-v1-hipfire-l3-pass2-docson', 't2', 'L3+docs', { CODEBENCH_DOCS: 'on', CODEBENCH_PROMPT_LEVEL: 'L3' }, '2026-11-29T03:00:00Z');
        run('official-v1-hipfire-v12-td42-l3-pass1-docson', 't2', `L3+docs${SUF}`, { ...V12, CODEBENCH_DOCS: 'on', CODEBENCH_PROMPT_LEVEL: 'L3' }, '2026-11-29T04:00:00Z', { status: 'pass' });
        // never a row: another switch between the level and the docs mark, or a mark that is not the docs one
        run('seq-docs', 't1', 'L2+seq+docs', { CODEBENCH_DOCS: 'on', CODEBENCH_SEQUENTIAL: '1' }, '2026-11-29T05:00:00Z', { status: 'pass' });
        run('docsy', 't1', 'L2+docsy', { CODEBENCH_DOCS: 'on' }, '2026-11-29T06:00:00Z', { status: 'pass' });
        // a docs-off fail voided once its docs-on re-run is queued (prompt_void -> TASK_INVALID, excluded)
        run('official-v1-hipfire-l2-pass1-docsoff-fail', 't1', 'L2', {}, '2026-11-28T00:00:00Z');
        db.prepare("UPDATE runs SET status='TASK_INVALID', excluded=1 WHERE battery='official-v1-hipfire-l2-pass1-docsoff-fail'").run();
        const [plain, v12] = OB.compute(OB.load(board(dir)), db, NO_STORED).entries;
        assert.deepEqual(plain.problems, { t1: { attempts: 1, passes: 1, fresh: 1 }, 't2@L3': { attempts: 2, passes: 1, fresh: 2 } });
        assert.deepEqual(v12.problems, { t1: { attempts: 0, passes: 0, fresh: 0 }, 't2@L3': { attempts: 1, passes: 1, fresh: 1 } }, 'the variant row: its own docs run only');
    } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('official board: a declared row variant at a plain prompt is its own entry (no suffix); it never widens a plain entry or reads as "any prompt"', () => {
    const OB = require('../lib/officialboard');
    const raw = (e) => ({ current: 's', sets: { s: { status: 'current', problems: ['p@L3'], attempts: 3, cap_s: 7200 } }, entries: [{ set: 's', id: 'x', label: 'x', row: 'local|M|Q|e', fresh_prefix: 'b', ...e }] });
    const f = (variant_env, extra = {}) => ({ filter: { model_path_like: ['%M.gguf'], variant_env, ...extra } });
    assert.equal(OB.normalise(raw(f({ CODEBENCH_ROW_VARIANT: 'q4-reasoning-0.4' }))).entries.length, 1);
    assert.equal(OB.normalise(raw(f({ CODEBENCH_SYSPROMPT: 'v1-3' }))).entries.length, 0, 'a system prompt without its suffix is no entry');
    assert.equal(OB.normalise(raw(f({ CODEBENCH_ROW_VARIANT: 'a', CODEBENCH_SYSPROMPT: 'v1-3' }))).entries.length, 0);
    assert.equal(OB.normalise(raw(f({ CODEBENCH_ROW_VARIANT: 'a' }, { level_suffix: 'docs' }))).entries.length, 0, 'a suffix that is no suffix');
    const Database = require('better-sqlite3');
    const db = new Database(':memory:');
    db.exec(`CREATE TABLE runs (battery TEXT, task TEXT, prompt_level TEXT, status TEXT, excluded INTEGER, wall_s REAL, timeout_s REAL, started_at TEXT, model_path TEXT, n_ctx INTEGER,
        launch_command TEXT, build_info TEXT, result_path TEXT, runner TEXT);
        CREATE TABLE queue_items (label TEXT, lane TEXT, env_json TEXT)`);
    const ins = db.prepare('INSERT INTO runs VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
    ins.run('b-variant', 'p', 'L3+docs', 'pass', 0, 60, 7200, '2026-11-30T01:00:00Z', 'M.gguf', 131072, '', '', '/r/1', 'opencode');
    ins.run('b-plain', 'p', 'L3+docs', 'fail', 0, 60, 7200, '2026-11-30T02:00:00Z', 'M.gguf', 131072, '', '', '/r/2', 'opencode');
    const ql = new Map([['b-variant', '{"CODEBENCH_ROW_VARIANT":"q4"}'], ['b-plain', '{}']]);
    const qe = new Map([['b-variant', { CODEBENCH_ROW_VARIANT: 'q4' }], ['b-plain', {}]]);
    const e = (variant_env) => ({ id: 'x', set: 's', label: 'x', row: 'r', fresh_prefix: 'b', filter: { model_path_like: ['%M.gguf'], battery_like: [], n_ctx: null, kv: null, engine: null, ...(variant_env ? { variant_env, level_suffix: '' } : {}) } });
    const set = { problems: ['p@L3'], attempts: 3, cap_s: 7200 };
    assert.equal(OB.countEntry(db, set, e({ CODEBENCH_ROW_VARIANT: 'q4' }), ql, undefined, qe).problems['p@L3'].attempts, 1, 'its own run only');
    assert.equal(OB.countEntry(db, set, e(null), ql, undefined, qe).problems['p@L3'].attempts, 1, 'the plain entry: not the variant run');
    db.close();
});
