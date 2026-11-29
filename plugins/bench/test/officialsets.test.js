'use strict';
// SEVERAL OFFICIAL SETS (2026-11-29). Kyle 11-29 approved a new problem set ("hybrid A'", official-v1.1) for the 8 official rows (and
// the 9th, Inkling 262K) only; the other entries stay on official-v1, judged as before. So every reader judges an entry on its OWN
// set -- the board's counts (lib/officialboard.js compute, as before), the Leaderboard's official rows (ui/shared/curated.js
// curatedPrepare), the grid's strengths and column points (ui/shared/officialfit.js gridFit) and the grid's set (lib/officialgrid.js
// gridSetId) -- and `current` is only the set the Leaderboard names first and a grid with no set and no rows falls back to.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.OFFICIAL_ORDER_FILE = path.join(os.tmpdir(), `no-such-info-order-${process.pid}.json`);

let uiDir = null;
async function ui(rel) {
    if (!uiDir) {
        uiDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-officialsets-'));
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
const probs = (o) => Object.fromEntries(Object.entries(o).map(([k, [passes, attempts]]) => [k, { passes, attempts, fresh: 0 }]));
// a computed board entry (lib/officialboard.js compute's shape) on set `set`, judged on that set's problems x 3
const entry = (set, nProblems, id, row, problems) => ({ set, id, label: id, row, needed: nProblems * 3, counted: Object.values(problems).reduce((s, p) => s + p.attempts, 0),
    complete: Object.values(problems).length === nProblems && Object.values(problems).every((p) => p.attempts >= 3), problems, score: 0, leveraged: 0, fresh: 0, atCap: 0,
    freshBatteries: [], speed: null });
const V1 = { status: 'current', problems: ['t1', 't2', 't3'], attempts: 3, cap_s: 7200, note: null };
const V11 = { status: 'current', problems: ['t1', 't2', 't3', 't4'], attempts: 3, cap_s: 7200, note: null };
const A = model('local:qwen3.8-27b:q4-k-xl', 'Qwen3.8-27B', 'Q4_K_XL', [cfg({ t1: cell(1, 1), t2: cell(0, 1), t3: cell(0, 1), t4: cell(0, 1) })]);
const B = model('local:other:q8', 'Other', 'Q8_0', [cfg({ t1: cell(1, 1), t2: cell(1, 1), t3: cell(1, 1), t4: cell(0, 1) })]);
const C = model('local:third:q6', 'Third', 'Q6_K', [cfg({ t1: cell(0, 1), t2: cell(1, 1), t3: cell(0, 1), t4: cell(1, 1) })]);

test('the board counts each entry on its own set (problems and needed attempts)', () => {
    const OB = require('../lib/officialboard');
    const Database = require('better-sqlite3');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'official-sets-'));
    const db = new Database(path.join(dir, 'bench.sqlite'));
    try {
        db.exec(`CREATE TABLE runs (result_path TEXT, battery TEXT, task TEXT, prompt_level TEXT, status TEXT, wall_s REAL, timeout_s REAL, started_at TEXT,
            launch_command TEXT, model_path TEXT, n_ctx INTEGER, excluded INTEGER, build_info TEXT, runner TEXT);
            CREATE TABLE requests (completed_at TEXT, model_path TEXT, prompt_tokens INTEGER, depth_end INTEGER, gen_tokens INTEGER, prefill_tps REAL, gen_tps REAL, aborted INTEGER);
            CREATE TABLE queue_items (label TEXT, launch_cmd TEXT, env_json TEXT);`);
        const ins = db.prepare('INSERT INTO runs VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
        for (const t of ['t1', 't2', 't3', 't4']) ins.run(`results/official-v1-m-a/${t}.json`, 'official-v1-m-a', t, 'L2', 'pass', 60, 7200, '2026-11-29T01:00:00Z', 'x', '/m/m.gguf', 8192, 0, '', 'opencode');
        const filter = { model_path_like: ['%m.gguf'] };
        const board = OB.normalise({ current: 'official-v1', sets: { 'official-v1': { status: 'current', problems: ['t1', 't2'], attempts: 3 }, 'official-v1.1': { status: 'current', problems: ['t2', 't3', 't4'], attempts: 3 } },
            entries: [{ set: 'official-v1', id: 'old', row: 'local|M|Q', fresh_prefix: 'official-v1-m-', filter }, { set: 'official-v1.1', id: 'new', row: 'local|M|Q', fresh_prefix: 'official-v1-m-', filter }] });
        const out = OB.compute(board, db, { readResult: () => null, members: () => null });
        const [o, n] = ['old', 'new'].map((id) => out.entries.find((e) => e.id === id));
        assert.deepEqual([o.needed, o.counted, Object.keys(o.problems)], [6, 2, ['t1', 't2']]);
        assert.deepEqual([n.needed, n.counted, Object.keys(n.problems)], [9, 3, ['t2', 't3', 't4']], 'the newer set\'s entry on its own problems');
        assert.equal(out.current, 'official-v1');
    } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the Leaderboard: an entry on a set that is not `current` is an official row judged on its own set; B.sets lists the official sets', async () => {
    const { curatedBoard, curatedPrepare } = await ui('shared/curated.js');
    const done = entry('official-v1.1', 4, 'q27-v11', 'local|Qwen3.8-27B|Q4_K_XL|llama.cpp:b11815', probs({ t1: [3, 3], t2: [1, 3], t3: [1, 3], t4: [0, 3] }));
    const old = entry('official-v1', 3, 'other-v1', 'local|Other|Q8_0|llama.cpp:b11815', probs({ t1: [3, 3], t2: [3, 3], t3: [2, 3] }));
    const catalog = { models: [A, B, C], allTaskIds: ['t1', 't2', 't3', 't4'], diagnosticTaskIds: [], taskTotal: 4,
        officialBoard: { current: 'official-v1', sets: { 'official-v1': V1, 'official-v1.1': V11, 'official-v2': { status: 'draft', problems: ['t1'], attempts: 3, cap_s: 7200 } }, entries: [done, old] } };
    const P = curatedPrepare(catalog);
    assert.equal(P.set.id, 'official-v1', 'the current set: still the one the page names first');
    assert.deepEqual(Object.keys(P.sets).sort(), ['official-v1', 'official-v1.1'], 'every official (not draft) set');
    const b = curatedBoard(catalog);
    const rows = b.rows.filter((r) => r.kind === 'official');
    const n = rows.find((r) => r.official.id === 'q27-v11'), o = rows.find((r) => r.official.id === 'other-v1');
    assert.ok(n && o, 'both complete entries are official rows, whatever set they are on');
    assert.deepEqual([n.setId, n.setProblems, n.problems, n.attempts], ['official-v1.1', 4, 4, 12]);
    assert.deepEqual([o.setId, o.setProblems, o.problems, o.attempts], ['official-v1', 3, 3, 9]);
    assert.deepEqual(b.sets.map((s) => [s.id, s.problems, s.attempts, s.current]), [['official-v1', 3, 3, true], ['official-v1.1', 4, 3, false]]);
    assert.deepEqual(b.drafts.map((d) => d.id), ['official-v2']);
    // an entry on a set the board does not have is no official row (lib/officialboard.js normalise drops it; a hand-made one too)
    const stray = entry('official-v9', 4, 'stray', 'local|Third|Q6_K|llama.cpp:b11815', probs({ t1: [3, 3], t2: [3, 3], t3: [3, 3], t4: [3, 3] }));
    const b2 = curatedBoard({ ...catalog, officialBoard: { ...catalog.officialBoard, entries: [done, old, stray] } });
    assert.ok(!b2.rows.some((r) => r.official && r.official.id === 'stray'));
});

test('the grid\'s strengths and column points: its entries on their own set, the points over the grid\'s set', async () => {
    const F = await ui('shared/officialfit.js');
    const filling = entry('official-v1.1', 4, 'q27-v11', 'local|Qwen3.8-27B|Q4_K_XL~sysprompt-v1-3|llama.cpp:b11815', probs({ t1: [1, 1], t4: [0, 1] }));
    const catalog = { models: [A, B, C], allTaskIds: ['t1', 't2', 't3', 't4'], diagnosticTaskIds: [], taskTotal: 4,
        officialBoard: { current: 'official-v1', sets: { 'official-v1': V1, 'official-v1.1': V11 }, entries: [filling] } };
    for (const opts of [{ setId: 'official-v1.1' }, {}]) {
        const fit = F.gridFit(catalog, ['q27-v11', 'nope'], opts);
        assert.ok(fit.strengths['q27-v11'] && Number.isFinite(fit.strengths['q27-v11'].strength), `an entry off the current set is fitted (${JSON.stringify(opts)})`);
        assert.equal(fit.strengths.nope, null);
        assert.deepEqual(Object.keys(fit.points).sort(), ['t1', 't2', 't3', 't4'], 'the grid\'s set\'s problems (v1.1 has t4), its own set when none is named');
    }
    assert.deepEqual(Object.keys(F.gridFit(catalog, ['q27-v11'], { setId: 'official-v1' }).points).sort(), ['t1', 't2', 't3'], 'a named set\'s problems');
});

test('the grid\'s set: its own `set`, else its rows\' entries\' set, else `current`; rows on another set than the grid\'s are errors', () => {
    const OB = require('../lib/officialboard');
    const OG = require('../lib/officialgrid');
    const board = OB.normalise({ current: 'official-v1', sets: { 'official-v1': { status: 'current', problems: ['t1'], attempts: 3 }, 'official-v1.1': { status: 'current', problems: ['t1', 't2'], attempts: 3 } },
        entries: [{ set: 'official-v1.1', id: 'a', row: 'local|M|Q', filter: { model_path_like: ['%m'] } }, { set: 'official-v1.1', id: 'b', row: 'local|M|Q', filter: { model_path_like: ['%m'] } },
            { set: 'official-v1', id: 'c', row: 'local|N|Q', filter: { model_path_like: ['%n'] } }] });
    const grid = (set, ids) => OG.normaliseConfig({ ...(set ? { set } : {}), title: 'T', rows: ids.map((entry) => ({ entry, model: entry, arm: 'plain' })) });
    assert.equal(OG.gridSetId(board, grid('official-v1.1', ['a', 'b'])), 'official-v1.1');
    assert.equal(OG.gridSetId(board, grid(null, ['a', 'b'])), 'official-v1.1', 'no set named: the one its rows are on');
    assert.equal(OG.gridSetId(board, grid(null, ['a', 'c'])), 'official-v1', 'rows on several sets: current');
    assert.equal(OG.gridSetId(board, grid('official-v9', ['nobody'])), 'official-v1', 'an unknown set and no row on the board: current');
    const Database = require('better-sqlite3');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'official-sets-grid-'));
    const db = new Database(path.join(dir, 'bench.sqlite'));
    try {
        db.exec(`CREATE TABLE runs (result_path TEXT, battery TEXT, task TEXT, prompt_level TEXT, status TEXT, wall_s REAL, timeout_s REAL, started_at TEXT,
            launch_command TEXT, model_path TEXT, n_ctx INTEGER, excluded INTEGER, build_info TEXT, runner TEXT);
            CREATE TABLE queue_items (label TEXT, launch_cmd TEXT, env_json TEXT, status TEXT, lane TEXT, position REAL, id INTEGER, tasks_json TEXT, started_at TEXT, result_dir TEXT);`);
        const g = OG.buildGrid({ board, db, cfg: grid(null, ['a', 'c']), readers: { readResult: () => null, members: () => null } });
        assert.equal(g.set.id, 'official-v1');
        assert.match(g.rows[0].error, /entry a is on set official-v1\.1, not official-v1/);
        const g2 = OG.buildGrid({ board, db, cfg: grid(null, ['a', 'b']), readers: { readResult: () => null, members: () => null } });
        assert.deepEqual([g2.set.id, g2.set.problems.length, g2.rows[0].needed, g2.rows[0].error], ['official-v1.1', 2, 6, undefined]);
    } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
