'use strict';
// WHAT A CONDITIONAL PASS SHOWS (2026-12-01). Kyle: the official grid showed a check mark with "9/10". The run failed on its own (9/10), its
// offer was answered "Yes, please do so." and the follow-up passed (10/10): codebench tools/conditional-verdict.py stamped the source a pass
// (manual_verdict kind "conditional", its follow-up named in `followup`), but every box and table still read the source's own numbers. A passed
// follow-up is a plain pass, never marked as a lesser one: the box shows the result that made it a pass -- the follow-up's hidden
// tests and its wall time (on a continued run the whole chain's already) and the tokens and tool calls of both legs -- and nothing else.
// Display only: the status, the score, the fit, the request matching and the result files are as they were.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.OFFICIAL_ORDER_FILE = path.join(os.tmpdir(), `no-such-info-order-cs-${process.pid}.json`);
const A = require('../lib/annotations');
const C = require('../lib/codebench');
const M = require('../lib/models');
const OB = require('../lib/officialboard');
const OG = require('../lib/officialgrid');

const Q4 = '/m/Qwen3.8-27B-UD-Q4_K_XL.gguf', KEY = 'local:qwen3.8-27b:q4-k-xl';
const SERVER = { model_path: Q4, build_info: 'b10499-6d0549831', n_ctx: 131072, launch_command: `/b/llama-server -m ${Q4} -c 131072 --jinja` };
const MANIFEST = { runner: 'opencode', model: 'llama-local/qwen38-27b-q4-128k', prompt_level: 'L2', harness_mode: 'agentic', timeout_s: 7200 };
const SRC = 'src-20261201', FU = `INVALID-conditional-${SRC}-followup-yes`, T0 = Date.parse('2026-12-01T08:00:00Z') / 1000;
// the real pair's numbers (hipfire plain, clubapp-trap-email-relay L3)
const OWN = { wall_s: 451.7, tokens_in: 58060, tokens_out: 27414, tool_calls: 48, passed: 9, total: 10 };
const MORE = { wall_s: 532.5, tokens_in: 83053, tokens_out: 1197, tool_calls: 2, passed: 10, total: 10 };
const BOTH = { wall_s: 532.5, tokens_in: 141113, tokens_out: 28611, tool_calls: 50 };
function result(task, status, n, extra = {}) {
    return { task, runner: 'opencode', model: MANIFEST.model, status, server: SERVER, manifest: { ...MANIFEST }, cap_used: 7200,
        run: { wall_s: n.wall_s, tokens_in: n.tokens_in, tokens_out: n.tokens_out, tool_calls: n.tool_calls, exit_code: 0 },
        score: { solved: n.passed === n.total, partial: n.passed / n.total, assertions: { passed: n.passed, failed: n.total - n.passed, total: n.total },
            fail_to_pass: { cases: Array.from({ length: n.total }, (_, i) => ({ name: `case ${i}`, status: i < n.passed ? 'passed' : 'failed' })) } }, ...extra };
}
const stamp = (r, file, o = {}) => ({ ...r, status_prev: r.status, status: 'pass', anomalies: ['manual_verdict'],
    manual_verdict: { status: 'pass', kind: 'conditional', by: 'tools/conditional-verdict.py', followup: `results/${FU}/${file}`, followup_status: 'pass', source_status: 'fail', at: '2026-12-01T00:00:00Z', ...o } });
function tree(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cond-shown-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    for (const d of ['tasks', 'annotations', 'session-store']) fs.mkdirSync(path.join(root, d), { recursive: true });
    const put = (dir, file, data, at) => { fs.mkdirSync(path.join(root, 'results', dir), { recursive: true }); const f = path.join(root, 'results', dir, file); fs.writeFileSync(f, JSON.stringify(data)); fs.utimesSync(f, T0 + at, T0 + at); };
    const from = (f) => ({ battery: SRC, result: path.join(root, 'results', SRC, f), session: 's', prompt: 'Yes, please do so.', previous_status: 'fail' });
    put(SRC, 'tk-cond.json', stamp(result('tk-cond', 'fail', OWN), 'tk-cond.json'), 10);
    put(FU, 'tk-cond.json', result('tk-cond', 'pass', MORE, { continued_from: from('tk-cond.json') }), 1000);
    put(SRC, 'tk-gone.json', stamp(result('tk-gone', 'fail', OWN), 'tk-gone.json'), 20);                       // its follow-up's file is missing
    put(SRC, 'tk-hand.json', { ...stamp(result('tk-hand', 'fail', OWN), 'tk-hand.json'), manual_verdict: { status: 'pass', by: 'code review', followup: `results/${FU}/tk-hand.json` } }, 30);   // a hand verdict: not a follow-up's
    put(FU, 'tk-hand.json', result('tk-hand', 'pass', MORE, { continued_from: from('tk-hand.json') }), 1030);
    put(SRC, 'tk-stale.json', stamp(result('tk-stale', 'fail', OWN), 'tk-stale.json'), 40);                    // its follow-up does not stand as a pass (any more)
    put(FU, 'tk-stale.json', result('tk-stale', 'fail', { ...MORE, passed: 8 }, { continued_from: from('tk-stale.json') }), 1040);
    put(SRC, 'tk-plain.json', result('tk-plain', 'pass', { ...OWN, passed: 10 }), 50);                         // a plain pass: what a conditional one looks like
    put(SRC, 'tk-part.json', stamp(result('tk-part', 'fail', OWN), 'tk-part.json'), 60);                       // a follow-up that recorded no tokens and no hidden tests
    { const f = result('tk-part', 'pass', MORE, { continued_from: from('tk-part.json') }); f.run = { wall_s: 600, exit_code: 0 }; f.score = { solved: true }; put(FU, 'tk-part.json', f, 1060); }
    return root;
}
const nums = (r) => [r.assertions && `${r.assertions.passed}/${r.assertions.total}`, r.wall_s, r.tokens_in, r.tokens_out, r.tool_calls];
const SHOWN = ['10/10', BOTH.wall_s, BOTH.tokens_in, BOTH.tokens_out, BOTH.tool_calls], SOURCE = ['9/10', OWN.wall_s, OWN.tokens_in, OWN.tokens_out, OWN.tool_calls];

test('the run list of a problem\'s page: the follow-up\'s tests and time, both legs\' tokens; the source\'s own without a usable follow-up', (t) => {
    const root = tree(t), at = (task) => C.listTaskRuns(task, root);
    assert.deepEqual(at('tk-cond').map((r) => [r.dir, r.status, ...nums(r)]), [[SRC, 'pass', ...SHOWN]], 'one run, not two');
    for (const task of ['tk-gone', 'tk-hand', 'tk-stale']) assert.deepEqual(nums(at(task)[0]), SOURCE, task);
    assert.deepEqual(nums(at('tk-part')[0]), ['9/10', 600, OWN.tokens_in, OWN.tokens_out, OWN.tool_calls], 'what the follow-up did not record stays the source\'s');
    assert.deepEqual(Object.keys(at('tk-cond')[0]).sort(), Object.keys(at('tk-plain')[0]).sort(), 'no mark of it');
    // its goals matrix: the same run's cases
    const goals = (task) => C.listTaskCases(task, root).filter((r) => r.dir === SRC).map((r) => r.cases.filter((c) => c.status === 'passed').length);
    assert.deepEqual([goals('tk-cond'), goals('tk-gone'), goals('tk-hand'), goals('tk-part')], [[10], [9], [9], [9]]);
});

test('a battery\'s table and its totals; the row other code reads keeps the run\'s own time (its requests and engine start are found by it)', (t) => {
    const root = tree(t), raw = C.getRun(SRC, root), row = (g, task) => g.rows.find((r) => r.task === task);
    assert.deepEqual(nums(row(raw, 'tk-cond')), SOURCE, 'the run\'s own window');
    assert.deepEqual(nums(row(C.getRunShown(SRC, root), 'tk-cond')), SHOWN);
    assert.equal(row(C.getRunShown(SRC, root), 'tk-cond').partial, 1);
    assert.ok(!('followup' in row(C.getRunShown(SRC, root), 'tk-cond')), 'shown as the row\'s own, nothing beside it');
    for (const task of ['tk-gone', 'tk-hand', 'tk-stale', 'tk-plain']) assert.deepEqual(row(C.getRunShown(SRC, root), task), row(raw, task), task);
    const total = (x) => [x.assertions.passed, x.assertions.total];
    assert.deepEqual(total(C.listRuns(root).find((r) => r.dir === SRC)), [10 + 9 + 9 + 9 + 10 + 9, 60], 'the battery\'s sum is its rows\'');
    assert.deepEqual(total(raw), [56, 60]);
    assert.equal(raw.solved, 6); assert.equal(raw.scored, 6);
    assert.deepEqual(total(C.getRun(FU, root)), [10 + 10 + 8, 30], 'the follow-up battery\'s own');
});

test('the run in Live: its counts, its goals and the battery\'s table agree', (t) => {
    const root = tree(t), s = C.taskSnapshot(SRC, 'tk-cond', root);
    assert.deepEqual(nums(s.current), SHOWN); assert.deepEqual(s.current.tests.f2p, { passed: 10, failed: 0, total: 10 }); assert.equal(s.current.partial, 1);
    assert.deepEqual(s.result.cases.map((c) => c.status), Array(10).fill('passed'));
    assert.deepEqual(nums(s.tasks.find((x) => x.task === 'tk-cond')), SHOWN); assert.deepEqual(nums(s.tasks.find((x) => x.task === 'tk-gone')), SOURCE);
    // what happened stays in its details: the follow-up's battery, its reply and its result; the follow-up's own page names its source
    assert.deepEqual([s.current.conditional.map((x) => [x.dir, x.status, x.reply]), s.current.conditional_verdict], [[[FU, 'pass', 'Yes, please do so.']], true]);
    assert.deepEqual([C.taskSnapshot(FU, 'tk-cond', root).current.conditional_of.src_dir, C.taskSnapshot(SRC, 'tk-plain', root).current.conditional], [SRC, undefined]);
    const g = C.taskSnapshot(SRC, 'tk-gone', root);
    assert.deepEqual(nums(g.current), SOURCE); assert.equal(g.result.cases.filter((c) => c.status === 'passed').length, 9);
});

function catalogOf(t, root) {
    const had = process.env.CODEBENCH_ANNOTATIONS_DIR;
    process.env.CODEBENCH_ANNOTATIONS_DIR = path.join(root, 'annotations'); A._resetForTests();
    t.after(() => { if (had === undefined) delete process.env.CODEBENCH_ANNOTATIONS_DIR; else process.env.CODEBENCH_ANNOTATIONS_DIR = had; A._resetForTests(); M.configure({}); });
    M.configure({ paths: { csv: path.join(root, 'none.csv'), bestConfigs: path.join(root, 'none.md'), benchLog: path.join(root, 'none.log'), sweepState: path.join(root, 'none.json'), codebenchRoot: root, dashboardConfig: path.join(root, 'nope.json') }, queueLaunch: new Map() });
    C.listRuns(root);
    const cat = JSON.parse(JSON.stringify(M.listModels()));
    return { cat, m: cat.models.find((x) => x.key === KEY) };
}
test('the catalog (Solve map, compare, problem pages, model page): the cell\'s numbers; its outcome and what a fit reads of it as they were', async (t) => {
    const root = tree(t), { m } = catalogOf(t, root), cell = (task) => m.configs[0].tasks[task];
    const c = cell('tk-cond');
    assert.deepEqual([c.assertions.passed, c.assertions.total], [10, 10]);
    // the sums a fit can read (the sub-tests strength) stay the run's own; what the follow-up added is beside them, for the two views that show them
    assert.deepEqual([c.assertionsAll.passed, c.assertionsAll.total, c.assertionsAll.runs, c.followupAdd], [9, 10, 1, { passed: 1, total: 0, count: 0, of: 0, regressions: 0 }]);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-cs-')); t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
    require('./uicopy')(path.join(tmp, 'ui'), { recursive: true, filter: (x) => !/\.bak/.test(x) }); fs.writeFileSync(path.join(tmp, 'package.json'), '{"type":"module"}');
    if (globalThis.window === undefined) globalThis.window = { addEventListener() {} };
    const L = await import(`file://${path.join(tmp, 'ui', 'shared', 'leaderboard.js')}`), U = await import(`file://${path.join(tmp, 'ui', 'benchmarks', 'util.js')}`);
    assert.equal(L.partialCreditOf(c), 0.9, 'as it was');
    const member = { c: { tasks: { 'tk-cond': c } } }, sib = { c: { tasks: { 'tk-cond': { ...cell('tk-plain') } } } };
    const alone = U.withFollowups(c, { members: [member] }, 'tk-cond');
    assert.deepEqual([alone.assertionsAll.passed, alone.assertionsAll.total, L.partialCreditOf(alone)], [10, 10, 1], 'the box and the table: a plain pass');
    const merged = L.mergeTasks([member.c.tasks, sib.c.tasks])['tk-cond'], both = U.withFollowups(merged, { members: [member, sib] }, 'tk-cond');
    assert.deepEqual([merged.assertionsAll.passed, both.assertionsAll.passed, both.assertionsAll.total], [19, 20, 20], 'a row of several configs');
    assert.equal(U.withFollowups(cell('tk-gone'), { members: [{ c: { tasks: { 'tk-gone': cell('tk-gone') } } }] }, 'tk-gone'), cell('tk-gone'), 'nothing to add: the cell itself');
    assert.deepEqual(U.withFollowups({ ...c, progressAll: { count: 1, of: 2, regressions: 0, runs: 1 } }, { members: [{ c: { tasks: { 'tk-cond': { ...c, followupAdd: { passed: 1, total: 0, count: 1, of: 0, regressions: 0 } } } } }] }, 'tk-cond').progressAll, { count: 2, of: 2, regressions: 0, runs: 1 }, 'the cases beyond base too');
    assert.equal(U.withFollowups(null, { members: [] }, 'x'), null);
    for (const f of ['models/index.js', 'models/task.js']) assert.match(fs.readFileSync(path.join(__dirname, '..', 'ui', f), 'utf8'), /withFollowups\(/, `${f} shows the sums with it`);
    assert.deepEqual([c.wall_s, c.tokens_out, c.tool_calls], [BOTH.wall_s, BOTH.tokens_out, BOTH.tool_calls]);
    assert.deepEqual([c.status, c.solved, c.credit, c.attempts, c.passes, c.excluded], ['pass', true, 1, 1, 1, false], 'the outcome');
    assert.deepEqual([cell('tk-gone').assertionsAll.passed, cell('tk-gone').wall_s, cell('tk-gone').tokens_out], [9, OWN.wall_s, OWN.tokens_out], 'no follow-up file: its own');
    assert.deepEqual([cell('tk-hand').assertionsAll.passed, cell('tk-stale').assertionsAll.passed], [9, 9]);
    const one = M.modelDetail ? M.modelDetail(KEY) : M.getModel(KEY), s = one.qualityDetail.samples.find((x) => x.task === 'tk-cond');
    assert.deepEqual(nums(s), SHOWN, 'the model page\'s table');
    const keys = []; JSON.stringify(m, (k, v) => { if (/^followup$/.test(k)) keys.push(k); return v; }); assert.deepEqual(keys, [], 'no mark of it (the INVALID- battery is in the list of batteries, as before)'); assert.deepEqual(Object.keys(cell('tk-cond')).filter((k) => k !== 'conditional' && k !== 'followupAdd').sort(), Object.keys(cell('tk-plain')).sort());
});

// ---------------------------------------------------------------- the grids
function db(rows) {
    const d = new (require('better-sqlite3'))(':memory:');
    d.exec(`CREATE TABLE runs (result_path TEXT, battery TEXT, task TEXT, prompt_level TEXT, status TEXT, wall_s REAL, timeout_s REAL, started_at TEXT, launch_command TEXT, model_path TEXT, n_ctx INTEGER, excluded INTEGER, build_info TEXT, runner TEXT, runner_model TEXT,
        tokens_in INTEGER, tokens_out INTEGER, tool_calls INTEGER, assertions_passed INTEGER, assertions_total INTEGER, indexed_at TEXT); CREATE TABLE queue_items (label TEXT, launch_cmd TEXT, env_json TEXT);`);
    const ins = d.prepare('INSERT INTO runs VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
    for (const r of rows) ins.run(`results/${r.dir || SRC}/${r.task}.json`, r.dir || SRC, r.task, 'L2', r.status || 'pass', r.n.wall_s, r.cap || 7200, '2026-12-01T08:00:00Z', 'x', Q4, 131072, 0, 'b', 'opencode', null, r.n.tokens_in, r.n.tokens_out, r.n.tool_calls, r.n.passed, r.n.total, 'i');
    return d;
}
const BOARD = (tasks) => ({ current: 's', sets: { s: { status: 'current', problems: tasks, attempts: 3, cap_s: 7200 } }, entries: [] });
const ENTRY = { set: 's', id: 'x', label: 'x', row: 'local|M|Q4', fresh_prefix: SRC, fresh_prefixes: [SRC], filter: { model_path_like: ['%Qwen%'], battery_like: [], n_ctx: null, kv: null, engine: null } };
const readers = (root) => ({ readResult: (p) => C.storedResult(p, { root }), members: () => null });
const TASKS = ['tk-cond', 'tk-gone', 'tk-hand', 'tk-stale', 'tk-plain', 'tk-part'];
const rowsOf = () => TASKS.map((task) => ({ task, n: task === 'tk-plain' ? { ...OWN, passed: 10 } : OWN }));

test('a grid box (official, rows, queue): the follow-up\'s tests and time, both legs\' tokens, drawn as any other pass', async (t) => {
    const root = tree(t), d = db(rowsOf()), board = BOARD(TASKS), problems = TASKS.map((id) => ({ id, task: id, level: 'L2' }));
    const c = OB.countEntry(d, board.sets.s, ENTRY, new Map(), readers(root), new Map(), { detail: true });
    const cells = OG.rowCells(c, problems, d, new Map(), new Map()).cells;
    assert.deepEqual(nums(cells['tk-cond'][0]), SHOWN); assert.equal(cells['tk-cond'][0].legs, 1);
    for (const x of ['tk-gone', 'tk-hand', 'tk-stale']) assert.deepEqual(nums(cells[x][0]), SOURCE, x);
    assert.deepEqual(nums(cells['tk-part'][0]), ['9/10', 600, OWN.tokens_in, OWN.tokens_out, OWN.tool_calls]);
    assert.deepEqual(Object.keys(cells['tk-cond'][0]).sort(), Object.keys(cells['tk-plain'][0]).sort(), 'no field of its own');
    // the box and its panel as a plain pass of the same numbers: no badge, note or hover
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-cs-')); t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
    require('./uicopy')(path.join(tmp, 'ui'), { recursive: true, filter: (s) => !/\.bak/.test(s) }); fs.writeFileSync(path.join(tmp, 'package.json'), '{"type":"module"}');
    const G = await import(`file://${path.join(tmp, 'ui', 'official', 'grid.js')}`);
    const html = G.attemptHtml(cells['tk-cond'][0]);
    assert.match(html, /^<div class="og-a k-pass"><span class="r">✓ 10\/10<\/span> <span class="m">9m<\/span><br><span class="m">141\.1K\/28\.6K<\/span><\/div>$/);
    const panel = G.panelHtml({ model: 'M' }, problems[0], cells['tk-cond'], { attempts: 3 }), plain = G.panelHtml({ model: 'M' }, problems[4], cells['tk-plain'], { attempts: 3 });
    if (process.env.DBG) console.log(panel);
    assert.ok(!/conditional|follow-?up|summed over/i.test(panel)); assert.equal((panel.match(/<dt>/g) || []).length, (plain.match(/<dt>/g) || []).length, 'no line of its own');
    // a source that had continued another run: its earlier leg's tokens, its own and the follow-up's
    const d2 = db([{ task: 'tk-cond', n: OWN }, { task: 'tk-cond', dir: 'leg0', status: 'fail', n: { ...OWN, tokens_in: 1000, tokens_out: 10, tool_calls: 1 } }]);
    const qe = new Map([[SRC, { CODEBENCH_CONTINUE_FROM: 'leg0' }]]);
    const c2 = OB.countEntry(d2, board.sets.s, { ...ENTRY, filter: { ...ENTRY.filter, battery_like: [SRC] } }, new Map(), readers(root), qe, { detail: true });
    const x = OG.rowCells(c2, [problems[0]], d2, qe, new Map()).cells['tk-cond'][0];
    assert.deepEqual([x.tokens_in, x.tokens_out, x.tool_calls, x.legs, x.assertions.passed], [142113, 28621, 51, 2, 10]);
    d.close(); d2.close();
});

test('what a score, a speed and the order of the columns read is as it was: the attempt keeps its own time and tokens', (t) => {
    const root = tree(t), d = db(rowsOf()), board = BOARD(TASKS);
    const without = { readResult: (p) => (String(p).includes('INVALID') ? null : C.storedResult(p, { root })), members: () => null };
    for (const detail of [false, true]) {
        const strip = (c) => JSON.parse(JSON.stringify({ ...c, _per: undefined }));
        const a = OB.countEntry(d, board.sets.s, ENTRY, new Map(), readers(root), new Map(), { detail }), b = OB.countEntry(d, board.sets.s, ENTRY, new Map(), without, new Map(), { detail });
        const keep = (c) => ({ ...strip(c), _fresh: c._fresh.map((x) => [x.task0, x.wall_s, x.started_at, x.status, x.solved, x.credit]) });
        assert.deepEqual(keep(a), keep(b));
        assert.ok(a._fresh.every((x) => x.wall_s === OWN.wall_s), 'the window its requests are found in');
    }
    // a run counted as a fail at the cap shows its own result, whatever its stamp says
    const late = db([{ task: 'tk-cond', cap: 28800, n: { ...OWN, wall_s: 9000 } }]);
    const c = OB.countEntry(late, board.sets.s, ENTRY, new Map(), readers(root), new Map(), { detail: true });
    const cell = OG.rowCells(c, [{ id: 'tk-cond', task: 'tk-cond', level: 'L2' }], late, new Map(), new Map()).cells['tk-cond'][0];
    assert.deepEqual([cell.solved, cell.assertions.passed, cell.wall_s], [false, 9, 9000]);
    d.close(); late.close();
});
