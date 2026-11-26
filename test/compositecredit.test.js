'use strict';
// COMPOSITES BY BUGS FIXED ON THE LEADERBOARD (2026-11-25). Kyle 11-24: composites belong on the Leaderboard, "scored by bugs
// fixed (member-level pass/fail), not all-or-nothing"; single-bug problems stay pass/fail. It was never built: a failed
// 232/233-check composite run had credit 0 on the Leaderboard and on the official board, as an empty run did.
//   lib/composites.js        task.yaml `members` -> the bugs; a run's cases -> bugs fixed (tools/multitask-report.py's rule);
//                            the per-attempt rule (a pass = every bug, any other run its own cases at most bugs - 1, none = 0)
//   lib/codebench.js         taskRow `bugs` ({ of, fixed }) from the configured root's task.yaml
//   lib/models.js            the fold: a composite cell's `bugs` over its scored runs (credit / passes untouched)
//   ui/shared/leaderboard.js mergeTasks sums it; bugsText ("23/27 bugs over 3 attempts (9/9, 8/9, 6/9)")
//   ui/shared/curated.js     the Leaderboard's fit groups and raw rate read bugs fixed / bugs for a composite
//   lib/officialboard.js     an official attempt's credit by bugs; score = summed credit / needed
// ALSO (same day) lib/officialboard.js: an attempt whose recorded agent window (agent_window.effective_ctx) is outside the
// entry's context never counts (FN IQ3_XXS's window128 runs: a 128k window on the 262k server).
// Every name and file below is invented; nothing under the real codebench tree is read.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

let uiDir = null;
async function ui(rel) {
    if (!uiDir) {
        uiDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-composite-'));
        fs.cpSync(path.join(__dirname, '..', 'ui'), path.join(uiDir, 'ui'), { recursive: true, filter: (s) => !/\.bak/.test(s) });
        fs.writeFileSync(path.join(uiDir, 'package.json'), JSON.stringify({ type: 'module' }));
        if (globalThis.window === undefined) globalThis.window = { addEventListener() {} };
    }
    return import(`file://${path.join(uiDir, 'ui', rel)}`);
}
test.after(() => { if (uiDir) fs.rmSync(uiDir, { recursive: true, force: true }); });
const composites = () => require('../plugins/bench/lib/composites') /* TRANSITIONAL-BENCH */;

// an invented composite: 3 bugs, the third with two test files, in yaml.dump's block form (items at the key's own indent)
const YAML = `id: demo-multi3
category:
- multi
fail_to_pass:
- app/test/alpha.test.js
- app/test/beta.test.js
pass_to_pass: []
members:
  demo-alpha-bug:
  - app/test/alpha.test.js
  demo-beta-bug:
  - app/test/beta.test.js
  demo-gamma-bug:
  - app/test/gamma.test.js
  - svc/test_gamma.py
member_prompt_levels:
  demo-alpha-bug: custom
oracle_note: x
`;
const NAMES = { a: 'app/test/alpha.test.js > alpha works', a2: 'app/test/alpha.test.js > alpha edge', b: 'app/test/beta.test.js > beta works',
    g: 'app/test/gamma.test.js > gamma works', gp: 'svc/test_gamma.py::test_gamma_db' };
const cases = (pass) => Object.entries(NAMES).map(([k, name]) => ({ name, status: pass.includes(k) ? 'pass' : 'fail' }));

// ---------------------------------------------------------------- lib/composites.js
test('parseMembers: block form at the key\'s own indent and flow form; stops at the next top-level key; null without members', () => {
    const m = composites().parseMembers(YAML);
    assert.deepEqual(m, [['demo-alpha-bug', ['app/test/alpha.test.js']], ['demo-beta-bug', ['app/test/beta.test.js']],
        ['demo-gamma-bug', ['app/test/gamma.test.js', 'svc/test_gamma.py']]]);
    assert.deepEqual(composites().parseMembers('id: x\nmembers:\n    one: [a/x.test.js, "a/y.test.js"]\n    two:\n      - b/z.py\nnext: 1\n'),
        [['one', ['a/x.test.js', 'a/y.test.js']], ['two', ['b/z.py']]]);
    assert.equal(composites().parseMembers('id: single-bug\nfail_to_pass:\n- t/a.test.js\n'), null);
});

test('bugsFixed: a bug is fixed when every case of its files passed (vitest "file >", pytest "file::"); no case of its own = not fixed', () => {
    const m = composites().parseMembers(YAML);
    assert.equal(composites().bugsFixed(cases(['a', 'a2', 'b', 'g', 'gp']), m), 3);
    assert.equal(composites().bugsFixed(cases(['a', 'b', 'g', 'gp']), m), 2, 'alpha has a failing case');
    assert.equal(composites().bugsFixed(cases(['a', 'a2', 'b', 'g']), m), 2, 'gamma\'s pytest case failed');
    assert.equal(composites().bugsFixed(cases(['a', 'a2', 'b', 'g', 'gp']).filter((c) => !c.name.startsWith('app/test/beta')), m), 2, 'beta has no case: not fixed');
    assert.equal(composites().bugsFixed([{ name: 'app/test/alpha.test.js.orig > x', status: 'pass' }], [['x', ['app/test/alpha.test.js']]]), 0, 'a longer file name is not the file');
    assert.equal(composites().bugsFixed(null, m), null, 'no case list recorded');
    assert.equal(composites().bugsFixed([], m), 0, 'an empty case list: nothing fixed');
});

test('attemptBugs: a pass is every bug; any other run its own cases, never all; no case record is 0 by its status', () => {
    const A = composites().attemptBugs;
    assert.deepEqual(A('pass', { of: 9, fixed: 7 }), { fixed: 9, of: 9, byStatus: false }, 'a stamped conditional / hand verdict pass');
    assert.deepEqual(A('pass*', { of: 9, fixed: null }), { fixed: 9, of: 9, byStatus: false });
    assert.deepEqual(A('fail', { of: 9, fixed: 8 }), { fixed: 8, of: 9, byStatus: false });
    assert.deepEqual(A('TIMEOUT', { of: 9, fixed: 5 }), { fixed: 5, of: 9, byStatus: false }, 'a timeout\'s tree at its cap');
    assert.deepEqual(A('fail', { of: 9, fixed: 9 }), { fixed: 8, of: 9, byStatus: false }, 'a non-pass never reads as every bug');
    assert.deepEqual(A('fail', { of: 9, fixed: null }), { fixed: 0, of: 9, byStatus: true });
    assert.equal(A('fail', null), null, 'no composite');
});

// ---------------------------------------------------------------- lib/codebench.js + lib/models.js
test('taskRow carries a composite\'s bugs from the configured root\'s task.yaml (counts only); a single-bug task has none', (t) => {
    const C = require('../plugins/bench/lib/codebench') /* TRANSITIONAL-BENCH */;
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-composite-'));
    t.after(() => { fs.rmSync(root, { recursive: true, force: true }); C.configure({}); C._resetForTests(); });
    fs.mkdirSync(path.join(root, 'tasks', 'multi', 'demo-multi3'), { recursive: true });
    fs.writeFileSync(path.join(root, 'tasks', 'multi', 'demo-multi3', 'task.yaml'), YAML);
    fs.mkdirSync(path.join(root, 'tasks', 'app', 'demo-single'), { recursive: true });
    fs.writeFileSync(path.join(root, 'tasks', 'app', 'demo-single', 'task.yaml'), 'id: demo-single\n');
    C.configure({ root }); C._resetForTests();
    const row = C.taskRow({ file: 'demo-multi3__r2.json', data: { task: 'demo-multi3', status: 'fail', run: {}, score: { fail_to_pass: { cases: cases(['a', 'a2', 'g', 'gp']) } } } });
    assert.deepEqual(row.bugs, { of: 3, fixed: 2 });
    assert.equal(JSON.stringify(row.bugs).includes('alpha'), false, 'no member name or file leaves');
    assert.equal(C.taskRow({ file: 'demo-single.json', data: { task: 'demo-single', status: 'fail', run: {}, score: {} } }).bugs, null);
    assert.deepEqual(C.taskRow({ file: 'demo-multi3.json', data: { task: 'demo-multi3', status: 'TIMEOUT', run: {}, score: {} } }).bugs, { of: 3, fixed: null });
});

const frow = (task, status, bugs, ended) => ({ dir: `b${ended}`, ended, invalid: false,
    row: { task, status, solved: status === 'pass', tokens_out: 1000, wall_s: 600, tool_calls: 10, ran_at: ended, bugs,
        assertions: null, progress: null, p2p: null, p2p_broken: null, anomalies: [], status_derived: false } });

test('the fold: a composite cell\'s bugs over its scored runs, oldest first; credit / passes stay pass/fail; excluded runs are no attempt', () => {
    const M = require('../plugins/bench/lib/models') /* TRANSITIONAL-BENCH */;
    const META = new Map([['demo-multi3', { id: 'demo-multi3', tier: null, sample_group: null }], ['demo-single', { id: 'demo-single', tier: null, sample_group: null }]]);
    const [s] = M.foldQualityRows([
        frow('demo-multi3', 'fail', { of: 3, fixed: 2 }, 3000),
        frow('demo-multi3', 'pass', { of: 3, fixed: 3 }, 1000),
        frow('demo-multi3', 'TIMEOUT', { of: 3, fixed: 1 }, 2000),
        frow('demo-multi3', 'PROVIDER_ERROR', { of: 3, fixed: 0 }, 4000),
    ], META);
    assert.deepEqual(s.bugs, { fixed: 6, of: 9, runs: [[3, 3], [1, 3], [2, 3]], byStatus: 0 });
    assert.equal(s.attempts, 3); assert.equal(s.passes, 1); assert.equal(s.credit, 1 / 3, 'the pass rate is untouched');
    const [one] = M.foldQualityRows([frow('demo-single', 'fail', null, 1000)], META);
    assert.equal(one.bugs, null);
});

// ---------------------------------------------------------------- ui/shared/leaderboard.js
test('mergeTasks sums a composite\'s bugs across configs; bugsText always shows the denominator', async () => {
    const L = await ui('shared/leaderboard.js');
    const t = (passes, attempts, bugs) => ({ attempts, passes, credit: passes / attempts, bugs });
    const merged = L.mergeTasks([{ x: t(1, 2, { fixed: 4, of: 6, runs: [[3, 3], [1, 3]], byStatus: 0 }) }, { x: t(0, 1, { fixed: 2, of: 3, runs: [[2, 3]], byStatus: 1 }) }]);
    assert.deepEqual(merged.x.bugs, { fixed: 6, of: 9, runs: [[3, 3], [1, 3], [2, 3]], byStatus: 1 });
    assert.equal(merged.x.credit, 1 / 3, 'the merged pass rate is untouched');
    assert.equal(L.mergeTasks([{ x: t(1, 1, null) }, { x: t(0, 1, { fixed: 1, of: 3, runs: [[1, 3]] }) }]).x.bugs, undefined, 'only when every member has it');
    assert.equal(L.bugsText({ fixed: 8, of: 9, runs: [[8, 9]] }), '8/9 bugs');
    assert.equal(L.bugsText({ fixed: 23, of: 27, runs: [[9, 9], [8, 9], [6, 9]] }), '23/27 bugs over 3 attempts (9/9, 8/9, 6/9)');
    assert.equal(L.bugsText(null), '');
    assert.match(L.bugsText({ fixed: 13, of: 27, runs: [[8, 9], [5, 9], [0, 9]], atCap: 1 }), /^13\/27 bugs over 3 attempts \(8\/9, 5\/9, 0\/9\) \(1 ran past the 2 h cap/);
});

// ---------------------------------------------------------------- ui/shared/curated.js
const cell = (passes, attempts, bugs) => ({ status: passes ? 'pass' : 'fail', solved: passes > 0, excluded: false, attempts, passes, credit: passes / attempts, ran_at: 1790000000000, ...(bugs ? { bugs } : {}) });
const cfg = (tasks) => ({ key: JSON.stringify(Math.random()), facets: { harness: { prompt_level: 'L2', harness_mode: 'agentic', timeout_s: 7200 }, build: { build_info: 'b10499-6d0549831', dir: 'llama.cpp/build-all' }, output: ['--jinja'] },
    prompt_level: 'L2', harness_mode: 'agentic', timeout_s: 7200, n_ctx: 131072, ctx_label: '128k', runner: 'opencode', dirs: ['b'], agg: { attempted: Object.keys(tasks).length, scored: Object.keys(tasks).length }, tasks });
const model = (key, family, quant, configs) => ({ key, display: `${family} ${quant}`, family, quant, provider: 'local', efforts: [], counts: { qualityTasks: 1, requests: 0 }, quality: {}, configs, speedConfigs: [] });
const ALL = ['t1', 't2', 't3', 't4', 'multi9'];
const catOf = (models, extra = {}) => ({ models, allTaskIds: ALL, diagnosticTaskIds: [], taskTotal: 5, ...extra });

test('Leaderboard: a composite counts its bugs fixed (8/9 = 0.89) in the fit and the raw rate; a single-bug problem stays pass/fail', async () => {
    const CU = await ui('shared/curated.js');
    const near = { fixed: 8, of: 9, runs: [[8, 9]], byStatus: 0 };
    const tasks = { t1: cell(1, 1), t2: cell(0, 1), t3: cell(1, 2), multi9: cell(0, 1, near) };
    const others = [model('m2', 'Other', 'Q4', [cfg({ t1: cell(1, 1), t2: cell(1, 1), t3: cell(0, 1), t4: cell(1, 1), multi9: cell(1, 1, { fixed: 9, of: 9, runs: [[9, 9]], byStatus: 0 }) })]),
        model('m3', 'Third', 'Q4', [cfg({ t1: cell(0, 1), t2: cell(0, 1), t4: cell(0, 1), multi9: cell(0, 1, { fixed: 2, of: 9, runs: [[2, 9]], byStatus: 0 }) })])];
    const cat = catOf([model('m1', 'Demo', 'Q4', [cfg(tasks)]), ...others]);
    const P = CU.curatedPrepare(cat);
    const g = P.groups.find((x) => x.key.includes('local|Demo|Q4'));
    assert.equal(g.tasks.multi9.credit, 8 / 9, 'the composite at its share of bugs fixed, not 0');
    assert.equal(g.tasks.t3.credit, 0.5, 'a single-bug problem: its pass rate'); assert.equal(g.tasks.t2.credit, 0);
    assert.ok(Object.values(g.tasks).every((t) => t.attempts === 1), 'each problem weighs once in the fit');
    const B = CU.curatedBoard(cat);
    const row = B.rows.find((r) => r.key === 'local|Demo|Q4');
    assert.ok(Math.abs(row.rawRate - (1 + 0 + 0.5 + 8 / 9) / 4) < 1e-12, String(row.rawRate));
    assert.deepEqual(row.composites, [{ id: 'multi9', fixed: 8, of: 9, attempts: 1, runs: [[8, 9]], byStatus: 0 }]);
    // the fit sees the near miss: the same row with the composite at 0/9 bugs is weaker
    const flat = catOf([model('m1', 'Demo', 'Q4', [cfg({ ...tasks, multi9: cell(0, 1, { fixed: 0, of: 9, runs: [[0, 9]], byStatus: 0 }) })]), ...others]);
    const rowFlat = CU.curatedBoard(flat).rows.find((r) => r.key === 'local|Demo|Q4');
    assert.ok(row.strength > rowFlat.strength, `${row.strength} > ${rowFlat.strength}`);
});

test('Leaderboard: a complete official entry\'s composite counts its summed credit (bugs) per attempt', async () => {
    const CU = await ui('shared/curated.js');
    const tasks = { t1: cell(1, 1), multi9: cell(0, 1, { fixed: 8, of: 9, runs: [[8, 9]], byStatus: 0 }) };
    const board = { current: 'official-v1', sets: { 'official-v1': { status: 'current', problems: ['t1', 'multi9'], attempts: 3, cap_s: 7200 } },
        entries: [{ set: 'official-v1', id: 'demo', label: 'Demo Q4', row: 'local|Demo|Q4|llama.cpp:b10499-6d0549831', needed: 6, counted: 6, complete: true, score: (2 + 25 / 9) / 6,
            problems: { t1: { attempts: 3, passes: 2, fresh: 3 }, multi9: { attempts: 3, passes: 1, fresh: 3, credit: 1 + 8 / 9 + 7 / 9, bugs: { fixed: 24, of: 27, runs: [[9, 9], [8, 9], [7, 9]], byStatus: 0 } } },
            leveraged: 0, fresh: 6, atCap: 0, from: null, to: null, predates: null, freshBatteries: [], speed: null }] };
    const cat = catOf([model('m1', 'Demo', 'Q4', [cfg(tasks)]), model('m2', 'Other', 'Q4', [cfg({ t1: cell(0, 1), multi9: cell(1, 1, { fixed: 9, of: 9, runs: [[9, 9]], byStatus: 0 }) })])], { officialBoard: board });
    const P = CU.curatedPrepare(cat);
    assert.equal(P.officialGroups.length, 1);
    assert.ok(Math.abs(P.officialGroups[0].tasks.multi9.credit - 24 / 27) < 1e-12, String(P.officialGroups[0].tasks.multi9.credit));
    assert.equal(P.officialGroups[0].tasks.t1.credit, 2 / 3);
    const row = CU.curatedBoard(cat).rows.find((r) => r.kind === 'official');
    assert.deepEqual(row.composites.map((x) => [x.id, x.fixed, x.of, x.attempts]), [['multi9', 24, 27, 3]]);
    assert.ok(Math.abs(row.rawRate - (2 / 3 + 24 / 27) / 2) < 1e-12);
});

// ---------------------------------------------------------------- lib/officialboard.js
function boardFile(dir, { problems = ['multi9', 't1'], nctx = 262144 } = {}) {
    const f = path.join(dir, 'official-board.json');
    fs.writeFileSync(f, JSON.stringify({ current: 'official-v1',
        sets: { 'official-v1': { status: 'current', problems, attempts: 3, cap_s: 7200 } },
        entries: [{ set: 'official-v1', id: 'fn', label: 'FN', row: 'local|FN|IQ3|strata:1', fresh_prefix: 'official-v1-fn-',
            filter: { model_path_like: ['%FN-IQ3%'], n_ctx: nctx, kv: null, engine: null } }] }));
    return f;
}
function fixtureDb(dir) {
    const Database = require('better-sqlite3');
    const db = new Database(path.join(dir, 'bench.sqlite'));
    db.exec(`CREATE TABLE runs (result_path TEXT, battery TEXT, task TEXT, prompt_level TEXT, status TEXT, wall_s REAL, timeout_s REAL, started_at TEXT,
        launch_command TEXT, model_path TEXT, n_ctx INTEGER, excluded INTEGER, build_info TEXT, runner TEXT);
        CREATE TABLE requests (completed_at TEXT, model_path TEXT, prompt_tokens INTEGER, depth_end INTEGER, gen_tokens INTEGER, prefill_tps REAL, gen_tps REAL, aborted INTEGER);
        CREATE TABLE queue_items (label TEXT, launch_cmd TEXT, env_json TEXT);`);
    const ins = db.prepare('INSERT INTO runs VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
    const results = new Map();
    let n = 0;
    const run = (bat, task, status, at, { wall = 3000, cap = 7200, nctx = 262144, data = null } = {}) => {
        const rp = `results/${bat}/${task}-${n++}.json`;
        ins.run(rp, bat, task, 'L2', status, wall, cap, at, 'strata --config x.json', '/m/FN-IQ3.gguf', nctx, 0, 'Strata 1', 'opencode');
        if (data) results.set(rp, data);
        return rp;
    };
    return { db, run, results };
}
const MEMBERS9 = Array.from({ length: 9 }, (_, i) => [`bug${i}`, [`t/b${i}.test.js`]]);
const caseData = (fixedN, extra = {}) => ({ task: 'multi9', score: { fail_to_pass: { cases: MEMBERS9.map(([, [f]], i) => ({ name: `${f} > works`, status: i < fixedN ? 'pass' : 'fail' })) } }, ...extra });

test('official board: a composite attempt counts bugs fixed / bugs, past 2 h under a longer cap too (Kyle 11-25); a single-bug problem stays 1 / 0', () => {
    const OB = require('../plugins/bench/lib/officialboard') /* TRANSITIONAL-BENCH */;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'official-composite-'));
    const { db, run, results } = fixtureDb(dir);
    try {
        run('ref-a', 'multi9', 'fail', '2026-10-01T00:00:00Z', { data: caseData(8) });                       // 8/9
        run('ref-b', 'multi9', 'TIMEOUT', '2026-10-02T00:00:00Z', { wall: 7200, data: caseData(5) });         // its tree at the cap: 5/9
        run('ref-c', 'multi9', 'fail', '2026-10-03T00:00:00Z', { wall: 9000, cap: 10800, data: caseData(7) }); // ran past 2 h under 3 h: its own 7/9 (11-25)
        run('ref-d', 'multi9', 'pass', '2026-10-04T00:00:00Z', { data: caseData(9) });                        // a 4th attempt: not counted
        run('ref-a', 't1', 'pass', '2026-10-01T00:00:00Z'); run('ref-b', 't1', 'fail', '2026-10-02T00:00:00Z');
        const readers = { readResult: (rp) => results.get(rp) || null, members: (t) => (t === 'multi9' ? MEMBERS9 : null) };
        const e = OB.compute(OB.load(boardFile(dir)), db, readers).entries[0];
        assert.equal(e.error, undefined, String(e.error));
        assert.deepEqual(e.problems.multi9, { attempts: 3, passes: 0, fresh: 0, credit: 8 / 9 + 5 / 9 + 7 / 9, bugs: { fixed: 20, of: 27, runs: [[8, 9], [5, 9], [7, 9]], byStatus: 0 } });
        assert.deepEqual(e.problems.t1, { attempts: 2, passes: 1, fresh: 0 }, 'a single-bug problem: pass/fail, no bugs');
        assert.ok(Math.abs(e.score - (20 / 9 + 1) / 6) < 1e-12, `score ${e.score}`);
        assert.equal(e.atCap, 0);
    } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('official board: a composite attempt with no stored result counts by its status (pass = every bug, else 0)', () => {
    const OB = require('../plugins/bench/lib/officialboard') /* TRANSITIONAL-BENCH */;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'official-composite-'));
    const { db, run } = fixtureDb(dir);
    try {
        run('ref-a', 'multi9', 'pass', '2026-10-01T00:00:00Z'); run('ref-b', 'multi9', 'fail', '2026-10-02T00:00:00Z');
        const e = OB.compute(OB.load(boardFile(dir, { problems: ['multi9'] })), db, { readResult: () => null, members: () => MEMBERS9 }).entries[0];
        assert.deepEqual(e.problems.multi9.bugs, { fixed: 9, of: 18, runs: [[9, 9], [0, 9]], byStatus: 1 });
        assert.equal(e.problems.multi9.credit, 1);
    } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('official board: a run whose recorded agent window is outside the entry\'s context never counts (window128); none recorded = the server\'s', () => {
    const OB = require('../plugins/bench/lib/officialboard') /* TRANSITIONAL-BENCH */;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'official-window-'));
    const { db, run, results } = fixtureDb(dir);
    try {
        // the 128k-window runs come FIRST (earliest-3 rule): before the fix they held the 262k entry's slots
        const aw = (eff) => ({ agent_window: { asked: 'as-asked', model: 'local-128k', window: 131072, server_n_ctx: 262144, effective_ctx: eff } });
        run('window128-fn-l2', 't1', 'pass', '2026-10-29T00:00:00Z', { data: aw(131072) });
        run('window128-fn-l2-b', 't1', 'pass', '2026-10-29T01:00:00Z', { data: { manifest: aw(131072) } });   // recorded in the manifest
        run('ref-fn-old', 't1', 'fail', '2026-10-30T00:00:00Z');                                             // before the record: the server's n_ctx
        run('ref-fn', 't1', 'fail', '2026-10-31T00:00:00Z', { data: aw(262144) });
        const readers = { readResult: (rp) => results.get(rp) || null, members: () => null };
        const e = OB.compute(OB.load(boardFile(dir, { problems: ['t1'] })), db, readers).entries[0];
        assert.deepEqual(e.problems.t1, { attempts: 2, passes: 0, fresh: 0 }, 'only the two 262k-window runs');
    } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('official board: an Ornith-style run (a 128k window on a 262k server) still counts for an entry whose context range holds it', () => {
    const OB = require('../plugins/bench/lib/officialboard') /* TRANSITIONAL-BENCH */;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'official-window-'));
    const { db, run, results } = fixtureDb(dir);
    try {
        run('ref-ornith15-a', 't1', 'pass', '2026-10-20T00:00:00Z', { data: { agent_window: { model: 'local-128k', effective_ctx: 131072, server_n_ctx: 262144 } } });
        run('ctx128mirror-ornith15-a', 't1', 'fail', '2026-10-25T00:00:00Z', { data: { agent_window: { asked: 'as-asked', model: 'local-128k', effective_ctx: 131072, server_n_ctx: 262144 } } });
        const e = OB.compute(OB.load(boardFile(dir, { problems: ['t1'], nctx: [131072, 262144] })), db, { readResult: (rp) => results.get(rp) || null, members: () => null }).entries[0];
        assert.deepEqual(e.problems.t1, { attempts: 2, passes: 1, fresh: 0 });
    } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('official board, default readers: the stored result and the task\'s members come from the configured codebench root', (t) => {
    const C = require('../plugins/bench/lib/codebench') /* TRANSITIONAL-BENCH */;
    const OB = require('../plugins/bench/lib/officialboard') /* TRANSITIONAL-BENCH */;
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-official-'));
    t.after(() => { fs.rmSync(root, { recursive: true, force: true }); C.configure({}); C._resetForTests(); });
    fs.mkdirSync(path.join(root, 'tasks', 'multi', 'demo-multi3'), { recursive: true });
    fs.writeFileSync(path.join(root, 'tasks', 'multi', 'demo-multi3', 'task.yaml'), YAML);
    fs.mkdirSync(path.join(root, 'results', 'ref-demo'), { recursive: true });
    fs.writeFileSync(path.join(root, 'results', 'ref-demo', 'demo-multi3.json'), JSON.stringify({ task: 'demo-multi3', status: 'fail', run: {},
        agent_window: { effective_ctx: 262144 }, score: { solved: false, fail_to_pass: { cases: cases(['a', 'a2', 'b']) } } }));
    C.configure({ root }); C._resetForTests();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'official-default-'));
    const Database = require('better-sqlite3');
    const db = new Database(path.join(dir, 'bench.sqlite'));
    try {
        db.exec(`CREATE TABLE runs (result_path TEXT, battery TEXT, task TEXT, prompt_level TEXT, status TEXT, wall_s REAL, timeout_s REAL, started_at TEXT,
            launch_command TEXT, model_path TEXT, n_ctx INTEGER, excluded INTEGER, build_info TEXT, runner TEXT);
            CREATE TABLE requests (completed_at TEXT, model_path TEXT, prompt_tokens INTEGER, depth_end INTEGER, gen_tokens INTEGER, prefill_tps REAL, gen_tps REAL, aborted INTEGER);`);
        db.prepare('INSERT INTO runs VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run('results/ref-demo/demo-multi3.json', 'ref-demo', 'demo-multi3', 'L2', 'fail', 3000, 7200,
            '2026-10-01T00:00:00Z', 'strata --config x.json', '/m/FN-IQ3.gguf', 262144, 0, 'Strata 1', 'opencode');
        const e = OB.compute(OB.load(boardFile(dir, { problems: ['demo-multi3'] })), db).entries[0];
        assert.deepEqual(e.problems['demo-multi3'], { attempts: 1, passes: 0, fresh: 0, credit: 2 / 3, bugs: { fixed: 2, of: 3, runs: [[2, 3]], byStatus: 0 } });
    } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
