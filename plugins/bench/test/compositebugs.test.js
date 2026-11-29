'use strict';
// EACH BUG OF A COMPOSITE IS ITS OWN ITEM IN THE LEADERBOARD'S FIT (2026-11-29). Until then a composite was ONE item whose
// outcome was bugs fixed / bugs (compositecredit.test.js), which carried about a tenth of a run's bug-level information.
//   lib/composites.js        which bugs a run fixed, by POSITION (never a name): bugFlags, attemptItems, sumItems
//   lib/codebench.js         taskRow `bugFlags`; lib/models.js folds them into a cell's `bugItems` { n, fixed: [per bug] }
//   ui/shared/leaderboard.js mergeTasks sums it; difficultyAdjusted turns a cell's `bugItems` into items of their own, each at
//                            weight 1 / (1 + (bugs - 1) x COMPOSITE_RHO): bugs of one run are correlated
//   ui/shared/curated.js, officialfit.js   hand the fit the cells' bugItems (the Leaderboard and the grid only)
// Every name and file below is invented; nothing under the real codebench tree is read.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

let uiDir = null;
async function ui(rel) {
    if (!uiDir) {
        uiDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-compositebugs-'));
        require('./uicopy')(path.join(uiDir, 'ui'), { recursive: true, filter: (s) => !/\.bak/.test(s) });
        fs.writeFileSync(path.join(uiDir, 'package.json'), JSON.stringify({ type: 'module' }));
        if (globalThis.window === undefined) globalThis.window = { addEventListener() {} };
    }
    return import(`file://${path.join(uiDir, 'ui', rel)}`);
}
test.after(() => { if (uiDir) fs.rmSync(uiDir, { recursive: true, force: true }); });
const K = () => require('../lib/composites');
const MEMBERS = [['demo-alpha-bug', ['t/alpha.test.js']], ['demo-beta-bug', ['t/beta.test.js']], ['demo-gamma-bug', ['t/gamma.test.js', 's/test_gamma.py']]];
const cases = (o) => Object.entries(o).map(([name, ok]) => ({ name, status: ok ? 'pass' : 'fail' }));
const near = (a, b, e = 1e-9) => assert.ok(Math.abs(a - b) < e, `${a} ~ ${b}`);
const sum = (xs) => xs.reduce((a, x) => a + x, 0);

// ---------------------------------------------------------------- lib/composites.js
test('bugFlags: which bugs are fixed, by position (multitask-report\'s rule); null without a case list', () => {
    const c = cases({ 't/alpha.test.js > a': true, 't/beta.test.js > b': false, 't/gamma.test.js > g': true, 's/test_gamma.py::x': true });
    assert.deepEqual(K().bugFlags(c, MEMBERS), [1, 0, 1]);
    assert.deepEqual(K().bugFlags([], MEMBERS), [0, 0, 0], 'a bug with no case of its own is not fixed');
    assert.equal(K().bugFlags(null, MEMBERS), null);
    assert.equal(sum(K().bugFlags(c, MEMBERS)), K().bugsFixed(c, MEMBERS), 'the same count as bugsFixed');
});

test('attemptItems: pass = every bug, no case record = none, and they ALWAYS sum to attemptBugs\' count (a non-pass never reads as all)', () => {
    const I = K().attemptItems, A = K().attemptBugs;
    assert.deepEqual(I('pass', 3, [1, 0, 1]), [1, 1, 1]);
    assert.deepEqual(I('pass*', 3, null), [1, 1, 1]);
    assert.deepEqual(I('fail', 3, [1, 0, 1]), [1, 0, 1]);
    assert.deepEqual(I('TIMEOUT', 3, null), [0, 0, 0]);
    const all = I('fail', 3, [1, 1, 1]);
    near(sum(all), 2, 1e-12);
    assert.equal(new Set(all).size, 1, 'which bug the run really missed is not known: all share the missing one');
    for (const st of ['pass', 'pass*', 'fail', 'TIMEOUT']) for (const f of [null, [0, 0, 0], [1, 0, 0], [1, 1, 0], [1, 1, 1]]) {
        near(sum(I(st, 3, f)), A(st, { of: 3, fixed: f ? sum(f) : null }).fixed, 1e-12);
    }
});

test('sumItems: per-bug counts over attempts; null when attempts disagree on how many bugs there are', () => {
    assert.deepEqual(K().sumItems([[1, 0, 1], [1, 1, 0]]), { n: 2, fixed: [2, 1, 1] });
    assert.equal(K().sumItems([[1, 0, 1], [1, 0]]), null);
    assert.equal(K().sumItems([]), null);
});

// ---------------------------------------------------------------- lib/codebench.js + lib/models.js + the board
test('taskRow carries the flags by position only: no member name or file leaves', (t) => {
    const C = require('../lib/codebench');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-bugitems-'));
    t.after(() => { fs.rmSync(root, { recursive: true, force: true }); C.configure({}); C._resetForTests(); });
    fs.mkdirSync(path.join(root, 'tasks', 'multi', 'demo-multi3'), { recursive: true });
    fs.writeFileSync(path.join(root, 'tasks', 'multi', 'demo-multi3', 'task.yaml'), 'id: demo-multi3\nmembers:\n  demo-alpha-bug:\n  - t/alpha.test.js\n  demo-beta-bug:\n  - t/beta.test.js\n  demo-gamma-bug:\n  - t/gamma.test.js\n');
    C.configure({ root }); C._resetForTests();
    const row = C.taskRow({ file: 'demo-multi3.json', data: { task: 'demo-multi3', status: 'fail', run: {}, score: { fail_to_pass: { cases: cases({ 't/alpha.test.js > a': true, 't/beta.test.js > b': false, 't/gamma.test.js > g': true }) } } } });
    assert.deepEqual(row.bugFlags, [1, 0, 1]);
    assert.deepEqual(row.bugs, { of: 3, fixed: 2 }, 'the counts are unchanged');
    assert.doesNotMatch(JSON.stringify([row.bugs, row.bugFlags]), /alpha|beta|gamma/);
});
const frow = (task, status, bugs, bugFlags, ended) => ({ dir: `b${ended}`, ended, invalid: false,
    row: { task, status, solved: status === 'pass', tokens_out: 1000, wall_s: 600, tool_calls: 10, ran_at: ended, bugs, bugFlags,
        assertions: null, progress: null, p2p: null, p2p_broken: null, anomalies: [], status_derived: false } });
test('the fold: per-bug counts over the scored runs, summing to `bugs`; an excluded run is no attempt', () => {
    const M = require('../lib/models');
    const META = new Map([['demo-multi3', { id: 'demo-multi3', tier: null, sample_group: null }]]);
    const [s] = M.foldQualityRows([frow('demo-multi3', 'fail', { of: 3, fixed: 2 }, [1, 0, 1], 3000), frow('demo-multi3', 'pass', { of: 3, fixed: 3 }, [1, 1, 1], 1000),
        frow('demo-multi3', 'TIMEOUT', { of: 3, fixed: 1 }, [0, 0, 1], 2000), frow('demo-multi3', 'PROVIDER_ERROR', { of: 3, fixed: 0 }, [0, 0, 0], 4000)], META);
    assert.deepEqual(s.bugItems, { n: 3, fixed: [2, 1, 3] });
    assert.equal(sum(s.bugItems.fixed), s.bugs.fixed);
});
test('mergeTasks sums bugItems across configs, and drops it when a member lacks it or has another number of bugs', async () => {
    const L = await ui('shared/leaderboard.js');
    const t = (n, fixed) => ({ attempts: n, passes: 0, credit: 0, bugs: { fixed: sum(fixed), of: n * fixed.length, runs: [], byStatus: 0 }, bugItems: { n, fixed } });
    assert.deepEqual(L.mergeTasks([{ x: t(1, [1, 0, 1]) }, { x: t(2, [2, 1, 0]) }]).x.bugItems, { n: 3, fixed: [3, 1, 1] });
    assert.equal(L.mergeTasks([{ x: t(1, [1, 0, 1]) }, { x: t(1, [1, 0]) }]).x.bugItems, undefined);
    assert.equal(L.mergeTasks([{ x: t(1, [1, 0, 1]) }, { x: { ...t(1, [1, 0, 1]), bugItems: undefined } }]).x.bugItems, undefined);
});

// ---------------------------------------------------------------- difficultyAdjusted
const G = (key, tasks) => ({ key, m: { key }, c: {}, tasks });
const one = (credit, items) => ({ attempts: 1, credit, excluded: false, ...(items ? { bugItems: items } : {}) });
/** a small world: 14 configs over 12 single tasks; `comp(i)` gives config i's composite cell (or null) */
const world = (comp) => Array.from({ length: 14 }, (_, i) => G(`c${i}`, { ...Object.fromEntries(Array.from({ length: 12 }, (_, j) => [`t${j}`, one((i * 5 + j * 3) % 14 > 6 - (i - 7) / 2 ? 1 : 0)])), ...(comp(i) ? { multi: comp(i) } : {}) }));

test('a fit with no bugItems is unchanged (values from the code before this change, 3c5b23b)', async () => {
    const L = await ui('shared/leaderboard.js');
    const A = L.difficultyAdjusted(world((i) => one(i / 13)));
    const want = { c0: [-1.1063994641070165, 24.21964431917121, 0.07579548860737831, 0.4795078774330722, 0.5854783340674165, 13, 1],
        c6: [-0.3498340883291838, 40.7188441325261, 0.18284378004394417, 0.6563547135734603, 0.5193385905487861, 13, 1],
        c13: [1.0792340883923386, 74.47329231405756, 0.5048241946048319, 0.9181331152537495, 0.5792590643562185, 13, 1] };
    for (const [k, w] of Object.entries(want)) { const a = A.get(k); assert.deepEqual([a.theta, a.strength, a.lo, a.hi, a.se, a.n, a.coverage], w, k); }
    assert.deepEqual([A.meanB, A.taskPoints.get('multi'), A.taskDifficulty.get('t3'), A.taskDiscrimination.get('multi'), A.taskDifficulty100.get('t5'), [...A.models][3][1].strength],
        [0.012753321007328481, 7.608434232240513, -0.02184636255347709, 1.077299964684549, 49.24092337018046, 26.1614670117142]);
    assert.equal(A.bugItems.size, 0); assert.deepEqual(A.compositeOneItem, []);
});

test('each bug is its own item: the same total credit, but a different bug pattern, is a different ability', async () => {
    const L = await ui('shared/leaderboard.js');
    // bugs 1-3 are fixed by everyone, bug 4 by the strong half only
    const mk = (pat) => world((i) => { const it = i === 0 || i === 1 ? pat[i] : [1, 1, 1, i >= 8 ? 1 : 0]; return one(sum(it) / 4, it); });
    const A = L.difficultyAdjusted(mk({ 0: [0, 1, 1, 1], 1: [1, 1, 0, 1] }));
    const easy = A.bugItems.get('multi').items;
    assert.equal(easy.length, 4);
    assert.ok(easy[3].b > easy[0].b, `the rarely fixed bug is harder: ${easy[3].b} > ${easy[0].b}`);
    // two configs alike in every single task and in bugs fixed (3 of 4): the one that missed only the HARD bug is not the one that missed an easy one
    const twin = (pat) => world((i) => { const it = i < 2 ? pat[i] : [1, 1, 1, i >= 8 ? 1 : 0]; return one(sum(it) / 4, it); }).map((g, i, all) => (i === 1 ? { ...g, tasks: { ...all[0].tasks, multi: g.tasks.multi } } : g));
    const B = L.difficultyAdjusted(twin([[1, 1, 1, 0], [0, 1, 1, 1]]));
    const flat = L.difficultyAdjusted(twin([[1, 1, 1, 0], [0, 1, 1, 1]]).map((g) => ({ ...g, tasks: { ...g.tasks, multi: one(g.tasks.multi.credit) } })));
    near(flat.get('c0').theta, flat.get('c1').theta, 1e-9);
    assert.ok(Math.abs(B.get('c0').theta - B.get('c1').theta) > 0.005, `one item cannot tell them apart, the bugs can: ${B.get('c0').theta} vs ${B.get('c1').theta}`);
});

test('the design effect: a run\'s bugs weigh 1 / (1 + (bugs - 1) x COMPOSITE_RHO) each, so 9 bugs are far from 9 items and far from 1', async () => {
    const L = await ui('shared/leaderboard.js');
    assert.ok(L.COMPOSITE_RHO > 0.1 && L.COMPOSITE_RHO < 0.3, 'the measured within-run range 0.12-0.28');
    near(L.bugWeight(9), 1 / (1 + 8 * L.COMPOSITE_RHO), 1e-12);
    near(L.bugWeight(1), 1);
    const nine = (i) => Array.from({ length: 9 }, (_, k) => ((i * 7 + k * 5) % 13 < i ? 1 : 0));
    const se = (A) => A.get('c7').se, base = L.difficultyAdjusted(world(() => null)), oneItem = L.difficultyAdjusted(world((i) => one(sum(nine(i)) / 9)));
    const items = L.difficultyAdjusted(world((i) => one(sum(nine(i)) / 9, nine(i))));
    assert.ok(se(items) < se(oneItem), 'more information than one item');
    assert.ok(se(items) > se(base) * 0.5, 'but nowhere near nine independent items');
});

test('problem-level outputs: a composite stays one problem in n and coverage counts, its points are its bugs\' sum, ids stay the problem\'s', async () => {
    const L = await ui('shared/leaderboard.js');
    const nine = (i) => Array.from({ length: 9 }, (_, k) => ((i * 7 + k * 5) % 13 < i ? 1 : 0));
    const A = L.difficultyAdjusted(world((i) => one(sum(nine(i)) / 9, nine(i))));
    assert.equal(A.get('c3').n, 13, '12 singles + the composite once');
    assert.ok([...A.taskPoints.keys()].every((k) => /^(t\d+|multi)$/.test(k)), 'no member id leaks into the maps');
    near([...A.taskPoints.values()].reduce((a, x) => a + x, 0), 100, 1e-6);
    assert.ok(A.taskPoints.get('multi') > Math.max(...Array.from({ length: 12 }, (_, j) => A.taskPoints.get(`t${j}`))), 'several bugs weigh more than one task');
    for (const k of ['taskDifficulty', 'taskDiscrimination', 'taskDifficulty100']) assert.ok(Number.isFinite(A[k].get('multi')), k);
    const b = A.bugItems.get('multi'); assert.equal(b.items.length, 9); near(b.weight, L.bugWeight(9));
    // the problem's own curve: half its bugs at its difficulty
    const th = A.taskDifficulty.get('multi') + A.meanB, p = b.items.reduce((a, x) => a + 1 / (1 + Math.exp(-x.a * (th - x.b))), 0) / 9;
    near(p, 0.5, 1e-6);
    near(L.pSolve(A, th, 'multi'), 0.5, 1e-6);
});

test('a composite whose cells do not all carry the same bugs is one item, as before (a partly rebuilt catalog, a changed member list)', async () => {
    const L = await ui('shared/leaderboard.js');
    const nine = (i) => Array.from({ length: 9 }, (_, k) => ((i * 7 + k * 5) % 13 < i ? 1 : 0));
    const want = L.difficultyAdjusted(world((i) => one(sum(nine(i)) / 9)));
    for (const bad of [null, [1, 0]]) {
        const got = L.difficultyAdjusted(world((i) => one(sum(nine(i)) / 9, i === 4 ? bad : nine(i))));
        assert.equal(got.bugItems.size, 0);
        assert.deepEqual(got.compositeOneItem, ['multi']);
        for (let i = 0; i < 14; i++) near(got.get(`c${i}`).theta, want.get(`c${i}`).theta, 1e-12);
    }
});

test('bug parameters are the composite\'s own: a single-bug task of the same name keeps its own difficulty', async () => {
    const L = await ui('shared/leaderboard.js');
    const A = L.difficultyAdjusted(world((i) => one(i >= 4 ? 1 : 0, [i >= 4 ? 1 : 0, i >= 10 ? 1 : 0])));
    const B = L.difficultyAdjusted(world((i) => one(i >= 4 ? 1 : 0, [i >= 4 ? 1 : 0, i >= 10 ? 1 : 0])).map((g) => ({ ...g, tasks: { ...g.tasks, 't0': { ...g.tasks.t0, credit: 1 - g.tasks.t0.credit } } })));
    assert.notEqual(A.taskDifficulty.get('t0'), B.taskDifficulty.get('t0'));
    assert.ok(Math.abs(A.bugItems.get('multi').items[0].b - B.bugItems.get('multi').items[0].b) < Math.abs(A.taskDifficulty.get('t0') - B.taskDifficulty.get('t0')));
});

// ---------------------------------------------------------------- the Leaderboard and the grid
const cell = (passes, attempts, bugs, bugItems) => ({ status: passes ? 'pass' : 'fail', solved: passes > 0, excluded: false, attempts, passes, credit: passes / attempts, ran_at: 1790000000000, ...(bugs ? { bugs } : {}), ...(bugItems ? { bugItems } : {}) });
const cfg = (tasks) => ({ key: JSON.stringify(Math.random()), facets: { harness: { prompt_level: 'L2', harness_mode: 'agentic', timeout_s: 7200 }, build: { build_info: 'b10499-6d0549831', dir: 'llama.cpp/build-all' }, output: ['--jinja'] },
    prompt_level: 'L2', harness_mode: 'agentic', timeout_s: 7200, n_ctx: 131072, ctx_label: '128k', runner: 'opencode', dirs: ['b'], agg: { attempted: Object.keys(tasks).length, scored: Object.keys(tasks).length }, tasks });
const model = (key, family, quant, configs) => ({ key, display: `${family} ${quant}`, family, quant, provider: 'local', efforts: [], counts: { qualityTasks: 1, requests: 0 }, quality: {}, configs, speedConfigs: [] });
const catOf = (models, extra = {}) => ({ models, allTaskIds: ['t1', 't2', 'multi3'], diagnosticTaskIds: [], taskTotal: 3, ...extra });
test('Leaderboard: the fit is handed each bug\'s share, and the bootstrap\'s fingerprint sees a changed pattern with the same total', async () => {
    const CU = await ui('shared/curated.js');
    const cat = (f) => catOf([model('m1', 'Demo', 'Q4', [cfg({ t1: cell(1, 1), multi3: cell(0, 2, { fixed: 3, of: 6, runs: [[2, 3], [1, 3]], byStatus: 0 }, { n: 2, fixed: f }) })])]);
    const g = CU.curatedPrepare(cat([2, 1, 0])).groups[0];
    assert.deepEqual(g.tasks.multi3.bugItems, [1, 0.5, 0]);
    assert.equal(g.tasks.multi3.credit, 0.5, 'its credit stays bugs fixed / bugs');
    assert.equal(g.tasks.t1.bugItems, undefined);
    assert.notEqual(CU.curatedBootInputs(cat([2, 1, 0])), CU.curatedBootInputs(cat([0, 1, 2])));
    assert.match(CU.CURATED_METHOD, /each of its bugs/i);
});
test('the grid: an entry\'s composite hands the fit its per-bug shares too', async () => {
    const O = await ui('shared/officialfit.js');
    const g = O.entryGroup('grid|x', { problems: { multi3: { attempts: 2, passes: 0, credit: 1, bugs: { fixed: 3, of: 6, runs: [] }, bugItems: { n: 2, fixed: [2, 1, 0] } }, t1: { attempts: 1, passes: 1 } } });
    assert.deepEqual(g.tasks.multi3.bugItems, [1, 0.5, 0]); assert.equal(g.tasks.t1.bugItems, undefined);
});
