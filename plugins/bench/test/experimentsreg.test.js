'use strict';
// THE EXPERIMENTS REGISTRY (2026-12-03). Kyle 12-03: "there are various experiments we are running here. we should be registering
// them in the experiments page, with grids i can look at as they fill in. the 'official grid' should also have been one such
// experiment. they should include the question they attempt to answer, and method." lib/experiments.js (the registry, its arms
// and their grids), routes/experiments.js (GET /api/experiments, GET /api/experiments/grid?id=), ui/benchmarks/experiments.js.
// Synthetic names only: no battery, task or experiment of the lab's appears here.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'expreg-'));
process.env.OFFICIAL_ORDER_FILE = path.join(TMP, 'no-order.json');
process.env.BENCH_DB = path.join(TMP, 'bench.sqlite');
process.env.OFFICIAL_BOARD_FILE = path.join(TMP, 'official-board.json');
process.env.OFFICIAL_GRID_FILE = path.join(TMP, 'official-grid.json');
process.env.EXPERIMENTS_FILE = path.join(TMP, 'experiments.json');
// the list merges the update log in (routes/experiments.js withLog): a file of its own, never the lab's logs/experiments-log.jsonl
process.env.EXPERIMENTS_LOG_FILE = path.join(TMP, 'experiments-log.jsonl');
test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));
const X = require('../lib/experiments');
const OB = require('../lib/officialboard');
const OG = require('../lib/officialgrid');

// ------------------------------------------------------------------------------------------------ fixtures
function fixture(file = path.join(TMP, `e-${Math.random().toString(36).slice(2)}.sqlite`)) {
    const Database = require('better-sqlite3');
    const db = new Database(file);
    db.exec(`CREATE TABLE runs (result_path TEXT, battery TEXT, task TEXT, prompt_level TEXT, status TEXT, wall_s REAL, timeout_s REAL, started_at TEXT,
        launch_command TEXT, model_path TEXT, n_ctx INTEGER, excluded INTEGER, build_info TEXT, runner TEXT, runner_model TEXT,
        tokens_in INTEGER, tokens_out INTEGER, tool_calls INTEGER, assertions_passed INTEGER, assertions_total INTEGER, indexed_at TEXT);
        CREATE TABLE queue_items (id INTEGER PRIMARY KEY, lane TEXT, position REAL, status TEXT, kind TEXT DEFAULT 'run', label TEXT, runner TEXT, model TEXT, launch_cmd TEXT, env_json TEXT,
            tasks_json TEXT, resolved_tasks_json TEXT, task_source_json TEXT, started_at TEXT, result_dir TEXT, updated_at TEXT);
        CREATE TABLE queue_lanes (lane TEXT PRIMARY KEY, paused INTEGER NOT NULL DEFAULT 0);`);
    let n = 0;
    const run = (bat, task, o = {}) => db.prepare('INSERT INTO runs VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(`results/${bat}/${task}.json`, bat, task, o.lvl ?? 'L2', o.status ?? 'pass', o.wall ?? 600, o.cap ?? 7200,
        o.at ?? `2026-11-29T00:00:${String(++n % 60).padStart(2, '0')}Z`, 'x', o.mp ?? '/m/alpha.gguf', o.ctx ?? 131072, o.excluded ?? 0, 'b', o.runner ?? 'opencode', null, 1000, 100, 5, 1, 1, '2026-11-30');
    const ins = db.prepare('INSERT INTO queue_items (id, lane, position, status, kind, label, runner, model, launch_cmd, env_json, tasks_json, resolved_tasks_json, task_source_json, started_at, result_dir, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
    let q = 100;
    const item = (o) => ins.run(o.id ?? ++q, o.lane ?? 'local-gpu', o.pos ?? ++q, o.status ?? 'pending', o.kind ?? 'run', o.label, 'opencode', 'm', o.cmd ?? '/o/e/build/bin/llama-server -m /m/alpha.gguf -c 131072',
        JSON.stringify(o.env ?? {}), JSON.stringify(o.tasks ?? []), null, null, o.started ?? null, o.dir ?? null, 'u');
    return { db, run, item };
}
const READ = { readResult: () => null, members: () => null };
const BOARD = {
    current: 'set-a', sets: { 'set-a': { status: 'current', problems: ['p1', 'p2', 'p3@L3'], attempts: 3, cap_s: 7200 } },
    entries: [
        { set: 'set-a', id: 'ent-up', label: 'Alpha upgraded', row: 'local|alpha|q4|e', fresh_prefix: 'official-alpha-up-', filter: { model_path_like: ['%alpha%'], level_suffix: '+sp-x', variant_env: { CODEBENCH_SYSPROMPT: 'x' } } },
        { set: 'set-a', id: 'ent-plain', label: 'Alpha plain', row: 'local|alpha|q4|e', fresh_prefix: 'official-alpha-plain-', filter: { model_path_like: ['%alpha%'] } },
        { set: 'set-a', id: 'ent-extra', label: 'Beta plain', row: 'local|beta|q4|e', fresh_prefix: 'official-beta-', filter: { model_path_like: ['%beta%'] } },
    ],
};
const GRIDCFG = { set: 'set-a', title: 'Official', note: 'n', rows: [{ entry: 'ent-up', model: 'Alpha', arm: 'upgraded', armLabel: 'upgraded: x', detail: 'cfg' }, { entry: 'ent-plain', model: 'Alpha', arm: 'plain', armLabel: 'plain', detail: 'cfg' }] };
function boardAndCfg() {
    fs.writeFileSync(process.env.OFFICIAL_BOARD_FILE, JSON.stringify(BOARD));
    fs.writeFileSync(process.env.OFFICIAL_GRID_FILE, JSON.stringify(GRIDCFG));
    return { board: OB.load(process.env.OFFICIAL_BOARD_FILE), cfg: OG.loadConfig(process.env.OFFICIAL_GRID_FILE) };
}
const exp = (o = {}) => ({ id: 'exp-1', title: 'An experiment', status: 'running', started: '2026-12-01', question: 'Q?', method: 'M.', findings: '', links: [], ...o });
const one = (o) => { const r = X.normalise({ experiments: [exp(o)] }); return r.experiments[0]; };

// ------------------------------------------------------------------------------------------------ the registry
test('registry: a valid entry is kept as written; the defaults; statuses ordered running, queued, done, stopped', () => {
    const r = X.normalise({ experiments: [
        exp({ id: 'e-done', status: 'done' }), exp({ id: 'e-q', status: 'queued' }), exp({ id: 'e-stop', status: 'stopped' }), exp({ id: 'e-run', status: 'running',
            links: [{ label: 'post', url: 'https://example.org/a' }, { label: 'here', url: '#results/leaderboard' }],
            grid: { columns: ['t-one', 't-two@L2', 't-three@L3'], arms: [{ label: 'A', battery_like: ['arm-a-%'] }, { label: 'B', official_entry: 'ent-plain', attempt: 2 }] } }),
    ] });
    assert.deepEqual(r.errors, []);
    assert.deepEqual(X.ordered(r.experiments).map((e) => e.id), ['e-run', 'e-q', 'e-done', 'e-stop']);
    const e = r.experiments.find((x) => x.id === 'e-run');
    assert.deepEqual(e.links, [{ label: 'post', url: 'https://example.org/a' }, { label: 'here', url: '#results/leaderboard' }]);
    assert.deepEqual(e.grid.columns, ['t-one', 't-two', 't-three@L3'], 'an L2 problem is its bare task');
    assert.deepEqual(e.grid.arms.map((a) => [a.label, a.official_entry || null, a.battery_like || null, a.attempt || null]), [['A', null, ['arm-a-%'], null], ['B', 'ent-plain', null, 2]]);
    assert.deepEqual(e.errors, []);
    assert.equal(one({ grid: null }).grid, null);
    assert.equal(one({ grid: { arms: [{ label: 'A', battery_like: ['x-%'] }] } }).grid.columns, 'from-arms');
    assert.equal(one({ grid: { columns: 'set:set-a', arms: [{ label: 'A', battery_like: ['x-%'] }] } }).grid.columns, 'set:set-a');
});

test('registry: what is wrong is said per experiment, and one bad entry never takes the others with it', () => {
    const r = X.normalise({ experiments: [
        exp({ id: 'ok' }), exp({ id: 'ok' }), exp({ id: 'Bad Id!' }), { id: 'no-title', status: 'running' }, 'not an object',
        exp({ id: 'st', status: 'paused' }),
        exp({ id: 'ln', links: [{ label: 'x', url: 'javascript:alert(1)' }, { label: 'y', url: 'https://ok.example/' }, { url: 'https://no-label.example/' }] }),
        exp({ id: 'arms', grid: { arms: [
            { label: 'both', official_entry: 'ent-plain', battery_like: ['x-%'] }, { label: 'neither' }, { label: 'badre', battery_regex: '(' }, { battery_like: ['no-label-%'] },
            { label: 'excl-without', official_entry: 'ent-plain', exclude_like: ['x-%'] }, { label: 'bad-attempt', battery_like: ['x-%'], attempt: 0 }, { label: 'good', battery_like: ['x-%'], exclude_like: ['x-y-%'], battery_regex: '^x-' },
        ] } }),
        exp({ id: 'toomany', grid: { arms: Array.from({ length: X.ARMS_MAX + 1 }, (_, i) => ({ label: `a${i}`, battery_like: [`a${i}-%`] })) } }),
        exp({ id: 'cols', grid: { columns: 'nonsense', arms: [{ label: 'a', battery_like: ['a-%'] }] } }),
        exp({ id: 'og', grid: { official_grid_rows: true, columns: 'set:set-a', arms: [{ label: 'pat', battery_like: ['a-%'] }, { label: 'restricted', official_entry: 'ent-extra', attempt: 1 }, { label: 'extra', official_entry: 'ent-extra' }] } }),
    ] });
    const ids = r.experiments.map((e) => e.id);
    assert.deepEqual(ids, ['ok', 'st', 'ln', 'arms', 'toomany', 'cols', 'og'], 'the second "ok", the bad id, the one without a title and the non-object are left out');
    assert.equal(r.errors.length, 4); assert.match(r.errors.map((x) => x.error).join(' | '), /duplicate id ok.*id.*title.*not an object/s);
    const errs = (id) => r.experiments.find((e) => e.id === id).errors.join(' | ');
    assert.equal(r.experiments.find((e) => e.id === 'st').status, 'stopped'); assert.match(errs('st'), /status/);
    assert.deepEqual(r.experiments.find((e) => e.id === 'ln').links, [{ label: 'y', url: 'https://ok.example/' }]); assert.match(errs('ln'), /javascript.*\|.*label/s);
    assert.deepEqual(r.experiments.find((e) => e.id === 'arms').grid.arms.map((a) => a.label), ['good']);
    assert.match(errs('arms'), /both.*neither.*badre.*label.*excl-without.*bad-attempt/s);
    assert.equal(r.experiments.find((e) => e.id === 'toomany').grid.arms.length, X.ARMS_MAX); assert.match(errs('toomany'), /at most/);
    assert.equal(r.experiments.find((e) => e.id === 'cols').grid.columns, 'from-arms'); assert.match(errs('cols'), /columns/);
    assert.deepEqual(r.experiments.find((e) => e.id === 'og').grid.arms.map((a) => a.label), ['extra'], 'an official-grid experiment takes only whole official entries');
    assert.match(errs('og'), /pat.*restricted/s);
    assert.deepEqual(X.normalise(null).experiments, []); assert.deepEqual(X.normalise({ experiments: 'x' }).experiments, []);
});

test('registry: the file is read again only when it changes; a missing or unreadable file is an empty registry that says why', () => {
    const f = path.join(TMP, 'reg.json');
    assert.match(X.load(f).errors[0].error, /no registry/);
    fs.writeFileSync(f, '{not json');
    assert.match(X.load(f).errors[0].error, /unreadable/);
    fs.writeFileSync(f, JSON.stringify({ experiments: [exp()] }));
    const a = X.load(f);
    assert.equal(a.experiments.length, 1);
    assert.equal(X.load(f), a, 'kept');
});

test('board entries the registry names must exist: an unknown entry is an error of that experiment, its arm left out', () => {
    const { board } = boardAndCfg();
    const reg = X.normalise({ experiments: [exp({ grid: { arms: [{ label: 'known', official_entry: 'ent-plain' }, { label: 'unknown', official_entry: 'no-such' }] } })] });
    const e = X.checkEntries(reg, board).experiments[0];
    assert.deepEqual(e.grid.arms.map((a) => a.label), ['known']); assert.match(e.errors.join(), /no-such/);
});

// ------------------------------------------------------------------------------------------------ matching
test('LIKE as SQLite reads it: % any run, _ one character, ASCII case-insensitive, every other character itself', () => {
    const re = X.likeRe('ab_c-%.x');
    assert.ok(re.test('abZc-anything.x')); assert.ok(re.test('ABzC-.x')); assert.ok(!re.test('abc-x.x')); assert.ok(!re.test('abZc-anythingZx'), 'a dot is a dot');
    assert.ok(X.likeRe('a(b)[c]+$^').test('a(b)[c]+$^'));
    assert.ok(!X.likeRe('pre-%').test('xpre-1'), 'anchored at the start');
});

test('an arm\'s batteries: its patterns, minus its exclusions, AND its regex; INVALID- only through a pattern that itself starts with INVALID-', () => {
    const names = ['arm-a-1', 'arm-a-2-cont', 'arm-a-rep-1', 'arm-b-1', 'INVALID-conditional-arm-a-1-followup-yes', 'INVALID-last-L0-arm-a-1', 'INVALID-last-L1-arm-a-1', 'other'];
    const m = (arm) => names.filter(X.armMatcher(X.normalise({ experiments: [exp({ grid: { arms: [arm] } })] }).experiments[0].grid.arms[0]));
    assert.deepEqual(m({ label: 'a', battery_like: ['arm-a-%'] }), ['arm-a-1', 'arm-a-2-cont', 'arm-a-rep-1']);
    assert.deepEqual(m({ label: 'a', battery_like: ['arm-a-%'], exclude_like: ['%-rep-%'] }), ['arm-a-1', 'arm-a-2-cont']);
    assert.deepEqual(m({ label: 'a', battery_like: ['%arm-a-1%'] }), ['arm-a-1'], 'a pattern that starts with % never catches a follow-up battery');
    assert.deepEqual(m({ label: 'a', battery_regex: 'arm-a-\\d$' }), ['arm-a-1'], 'a regex alone: never INVALID-');
    assert.deepEqual(m({ label: 'a', battery_like: ['arm-%'], battery_regex: '^arm-[a-z]-1$' }), ['arm-a-1', 'arm-b-1'], 'both: AND');
    assert.deepEqual(m({ label: 'a', battery_like: ['INVALID-last-L0-%'] }), ['INVALID-last-L0-arm-a-1'], 'an INVALID- pattern: its own attempts');
    assert.deepEqual(m({ label: 'a', battery_like: ['INVALID-last-%', 'arm-b-%'] }), ['arm-b-1', 'INVALID-last-L0-arm-a-1', 'INVALID-last-L1-arm-a-1'].sort((x, y) => names.indexOf(x) - names.indexOf(y)));
    // v4.4b / v4.4c (12-10): <label>-preedge and <label>-preimprove are the same run graded earlier -- never an attempt of their own, unless a pattern of the arm itself ends with them
    const tw = ['arm-a-1', 'arm-a-1-preedge', 'arm-a-1-preimprove', 'arm-a-2'];
    const mt = (arm) => tw.filter(X.armMatcher(X.normalise({ experiments: [exp({ grid: { arms: [arm] } })] }).experiments[0].grid.arms[0]));
    assert.deepEqual(mt({ label: 'a', battery_like: ['arm-a-%'] }), ['arm-a-1', 'arm-a-2'], 'a wide pattern never catches the twins');
    assert.deepEqual(mt({ label: 'a', battery_like: ['arm-a-%-preedge'] }), ['arm-a-1-preedge'], 'a pattern that ends with -preedge names them');
    assert.deepEqual(mt({ label: 'a', battery_like: ['arm-a-%-preimprove', 'arm-a-1'] }), ['arm-a-1', 'arm-a-1-preimprove']);
    assert.deepEqual(mt({ label: 'a', battery_regex: '^arm-a-1-preedge$' }), ['arm-a-1-preedge'], 'a regex that names it');
});

// ------------------------------------------------------------------------------------------------ the grids
test('a pattern arm\'s grid: its earliest runs per problem, INVALID batteries out unless the arm names them, a conditional pass shows as its source\'s pass, a TIMEOUT continued is one attempt', () => {
    const { db, run } = fixture();
    try {
        run('arm-a-1', 'p1', { status: 'fail', at: '2026-11-29T01:00:00Z' }); run('arm-a-2', 'p1', { at: '2026-11-29T02:00:00Z' }); run('arm-a-3', 'p1', { at: '2026-11-29T03:00:00Z' }); run('arm-a-4', 'p1', { at: '2026-11-29T04:00:00Z' });
        run('arm-a-1', 'p2', { status: 'pass', at: '2026-11-29T01:10:00Z' });                       // a follow-up made this a pass (the stamped status)
        run('INVALID-conditional-arm-a-1-followup-yes', 'p2', { status: 'pass', at: '2026-11-29T05:00:00Z' });
        run('arm-a-1', 'p1+bonus', { status: 'pass' }); run('arm-a-9', 'p3', { lvl: 'L3+docs+sp-x', status: 'TIMEOUT', at: '2026-11-29T06:00:00Z' });
        run('arm-a-9-cont', 'p3', { lvl: 'L3+docs+sp-x', status: 'pass', at: '2026-11-29T07:00:00Z' });
        run('arm-a-x', 'p4', { excluded: 1 }); run('INVALID-last-L0-arm-a-1', 'p1', { status: 'pass', at: '2026-11-30T00:00:00Z' });
        const readers = { members: () => null, readResult: (rp) => {
            if (rp === 'results/arm-a-1/p2.json') return { manual_verdict: { kind: 'conditional' }, followup: {} };
            if (rp === 'results/arm-a-9-cont/p3.json') return { continued_from: { battery: 'arm-a-9', previous_status: 'TIMEOUT' } };
            return null;
        } };
        const reg = X.normalise({ experiments: [exp({ grid: { arms: [{ label: 'A', battery_like: ['arm-a-%'] }, { label: 'L0', battery_like: ['INVALID-last-L0-%'] }, { label: 'A first', battery_like: ['arm-a-%'], attempts: 1 }, { label: 'A second', battery_like: ['arm-a-%'], attempt: 2 }] } })] });
        const g = X.buildGrid(reg.experiments[0], { db, readers, order: null, now: 1, exists: () => false });
        assert.equal(g.kind, 'rows'); assert.equal(g.title, 'An experiment');
        assert.deepEqual(g.set.problems.map((p) => p.id).sort(), ['p1', 'p2', 'p3@L3'], 'from the arms: no bonus, no excluded run');
        const [a, l0, first, second] = g.rows;
        assert.deepEqual(a.cells.p1.map((x) => [x.dir, x.status, x.n]), [['arm-a-1', 'fail', 1], ['arm-a-2', 'pass', 2], ['arm-a-3', 'pass', 3]], 'the earliest three');
        assert.deepEqual(a.cells.p2.map((x) => [x.dir, x.solved]), [['arm-a-1', true]], 'the conditional pass is the source\'s; the follow-up battery is no attempt of its own');
        assert.deepEqual(a.cells['p3@L3'].map((x) => [x.dir, x.status]), [['arm-a-9-cont', 'pass']], 'a continued TIMEOUT: one attempt, the continuation\'s');
        assert.deepEqual(Object.keys(l0.cells), ['p1']); assert.equal(l0.cells.p1[0].dir, 'INVALID-last-L0-arm-a-1');
        assert.deepEqual(first.cells.p1.map((x) => x.dir), ['arm-a-1']);
        assert.deepEqual(second.cells.p1.map((x) => [x.dir, x.n]), [['arm-a-2', 2]], 'only the second, numbered as the second');
        assert.equal(second.cells.p2, undefined, 'no second attempt there');
        assert.deepEqual([a.free, a.noFit, a.strength, a.official], [true, true, null, undefined]);
        assert.deepEqual([a.passes, a.counted, a.problemsRun, a.problemsPassed], [4, 5, 3, 3]);
        const s = X.summary(g);
        assert.deepEqual(s.arms.map((x) => [x.label, x.done, x.passed, x.upcoming, x.running]), [['A', 5, 4, 0, 0], ['L0', 1, 1, 0, 0], ['A first', 3, 2, 0, 0], ['A second', 1, 1, 0, 0]]);
        assert.equal(s.problems, 3);
    } finally { db.close(); }
});

test('columns: an explicit list in its order (runs elsewhere left out), a board set\'s problems run or not', () => {
    const { db, run } = fixture();
    const { board } = boardAndCfg();
    try {
        run('arm-a-1', 'p1'); run('arm-a-1', 'p2'); run('arm-a-1', 'zz');
        const list = X.normalise({ experiments: [exp({ grid: { columns: ['p2', 'p9', 'p1'], arms: [{ label: 'A', battery_like: ['arm-a-%'] }] } })] }).experiments[0];
        const g = X.buildGrid(list, { db, board, readers: READ, order: null, exists: () => false });
        assert.deepEqual(g.set.problems.map((p) => p.id), ['p2', 'p9', 'p1']); assert.deepEqual(Object.keys(g.rows[0].cells).sort(), ['p1', 'p2']);
        const set = X.normalise({ experiments: [exp({ grid: { columns: 'set:set-a', arms: [{ label: 'A', battery_like: ['arm-a-%'] }] } })] }).experiments[0];
        const h = X.buildGrid(set, { db, board, readers: READ, order: null, exists: () => false });
        assert.deepEqual(h.set.problems.map((p) => p.id).sort(), ['p1', 'p2', 'p3@L3']); assert.equal(h.set.attempts, 3);
        const none = X.normalise({ experiments: [exp({ grid: { columns: 'set:no-such', arms: [{ label: 'A', battery_like: ['arm-a-%'] }] } })] }).experiments[0];
        assert.match(X.buildGrid(none, { db, board, readers: READ, order: null }).error, /no-such/);
    } finally { db.close(); }
});

test('the queue: an arm\'s upcoming items as "<lane> <n>" boxes, n the place in that lane (every pending item counts), held items and paused lanes not; a running item\'s box; follow-up items never', () => {
    const { db, run, item } = fixture();
    try {
        db.exec("INSERT INTO queue_lanes VALUES ('local-gpu', 0), ('laptop-4090', 0), ('local-rocm1', 1)");
        run('arm-a-1', 'p1');
        item({ label: 'arm-a-run', tasks: ['p2'], status: 'running', started: '2026-12-01T00:00:00Z' });
        item({ label: 'other-1', tasks: ['p1'] });                                                     // gpu place 1
        item({ label: 'arm-a-5', tasks: ['p1'] });                                                     // gpu place 2
        item({ kind: 'shell', label: 'sh' });                                                          // gpu place 3
        item({ label: 'arm-a-6', tasks: ['p3'], env: { CODEBENCH_PROMPT_LEVEL: 'L3' } });             // gpu place 4: p3@L3
        item({ label: 'arm-a-held', tasks: ['p1'], status: 'paused' });
        item({ label: 'arm-a-7', tasks: ['p1'], lane: 'laptop-4090' });                                // 4090 place 1
        item({ label: 'arm-a-8', tasks: ['p1'], lane: 'local-rocm1' });                                // a paused lane
        item({ label: 'INVALID-conditional-arm-a-1-followup-yes', tasks: ['p1'], lane: 'laptop-4090' });
        const reg = X.normalise({ experiments: [exp({ grid: { arms: [{ label: 'A', battery_like: ['%arm-a-%'] }, { label: 'B', battery_like: ['arm-b-%'] }] } })] });
        const g = X.buildGrid(reg.experiments[0], { db, readers: READ, order: null, exists: () => false });
        const a = g.rows[0];
        assert.deepEqual(g.set.problems.map((p) => p.id).sort(), ['p1', 'p2', 'p3@L3'], 'queued and running problems are columns too');
        assert.deepEqual((a.pending.p1 || []).map((x) => `${x.short} ${x.n}`), ['4090 1', 'gpu 2']);
        assert.deepEqual((a.pending['p3@L3'] || []).map((x) => `${x.short} ${x.n}`), ['gpu 4']);
        assert.deepEqual(Object.keys(a.running), ['p2']); assert.deepEqual([a.running.p2.lane, a.running.p2.dir], ['local-gpu', 'arm-a-run']);
        assert.deepEqual(g.rows[1].pending, {}); assert.deepEqual(g.rows[1].running, {});
        const s = X.summary(g).arms[0];
        assert.deepEqual([s.done, s.upcoming, s.running], [1, 3, 1]);
    } finally { db.close(); }
});

test('one row per arm AND serving config: runs and upcoming boxes of another config never share a row (2026-12-10: a 4th gray box on a problem that is another config\'s first run)', async () => {
    const { N } = await require('../lib/rowsgrid').uiModules();
    const { db, run, item } = fixture();
    const A = '/o/eA/build/bin/llama-server -m /m/alpha.gguf -c 131072', B = '/o/eB/build/bin/llama-server -m /m/beta.gguf -c 262144';
    try {
        for (const [b, cmd, st] of [['arm-a-1', A, 'pass'], ['arm-a-2', A, 'fail'], ['arm-a-3', B, 'fail']]) { item({ label: b, tasks: ['p1'], status: 'done', cmd }); run(b, 'p1', { status: st, mp: cmd === A ? '/m/alpha.gguf' : '/m/beta.gguf' }); }
        item({ label: 'arm-a-1', tasks: ['p1'], status: 'done', cmd: A });
        run('arm-a-1-preedge', 'p1', { status: 'fail', mp: '/m/alpha.gguf' });                        // v4.4b's pre-edge twin: filed under its item's config
        item({ label: 'arm-a-4', tasks: ['p1'], cmd: B, lane: 'local-rocm1' });                        // B's second run on p1
        item({ label: 'arm-a-5', tasks: ['p2'], cmd: A });                                             // A's first run on p2
        item({ label: 'arm-a-6', tasks: ['p2'], cmd: B, lane: 'laptop-4090' });
        item({ label: 'arm-a-7', tasks: ['p1'], cmd: '/o/eC/bin-wrapped/llama-server -m /m/gamma.gguf -c 65536', status: 'cancelled' });   // a config that never ran: no row
        // engines behind a wrapper word or in a bin-<name> dir are named too
        for (const [b, cmd] of [['arm-r-1', '/o/eR/bin-radiance9/llama-server -m /m/rad.gguf -c 262144'], ['arm-r-2', 'capwrap /o/eW/build/bin/llama-server -m /m/wrap.gguf -c 8192']]) { item({ label: b, tasks: ['p1'], status: 'done', cmd }); run(b, 'p1'); }
        const reg = X.normalise({ experiments: [exp({ grid: { arms: [{ label: 'A', battery_like: ['arm-a-%'] }, { label: 'B', battery_like: ['arm-b-%'] }, { label: 'A twins named', battery_like: ['arm-a-%-preedge'] }, { label: 'R', battery_like: ['arm-r-%'] }] } })] });
        const g = X.buildGrid(reg.experiments[0], { db, readers: READ, order: null, exists: () => false, N });
        const a = g.rows.filter((r) => r.armName === 'A');
        assert.equal(a.length, 2, 'two configs ran arm A: two rows (a cancelled third config has nothing to show: no row)');
        assert.equal(new Set(g.rows.map((r) => r.entry)).size, g.rows.length, 'every row has its own entry id');
        assert.ok(a.every((r) => r.group === 'A'), 'the arm is the group header');
        const alpha = a.find((r) => /alpha/i.test(r.model + r.detail)), beta = a.find((r) => /beta/i.test(r.model + r.detail));
        assert.ok(alpha && beta && alpha !== beta, 'each row is named by its config: ' + a.map((r) => r.model).join(' | '));
        assert.ok(/eA/.test(alpha.model) && /eB/.test(beta.model), 'the engine (its install dir) is in the row\'s name: ' + [alpha.model, beta.model].join(' | '));
        assert.deepEqual(alpha.cells.p1.map((x) => x.dir), ['arm-a-1', 'arm-a-2']);
        assert.deepEqual(beta.cells.p1.map((x) => x.dir), ['arm-a-3']);
        assert.deepEqual((alpha.pending.p1 || []).map((x) => x.item), [], 'config B\'s queued run is not a box of config A');
        assert.deepEqual((beta.pending.p1 || []).map((x) => x.label), ['arm-a-4']);
        assert.deepEqual((alpha.pending.p2 || []).map((x) => x.label), ['arm-a-5']);
        assert.deepEqual((beta.pending.p2 || []).map((x) => x.label), ['arm-a-6']);
        assert.equal(g.rows.length, 6, 'arm A: 2 config rows, the empty arm B: one row, the arm naming the twins: one, arm R: 2');
        const rr = g.rows.filter((r) => r.armName === 'R').map((r) => r.model).sort();
        assert.ok(/radiance9/.test(rr.join()) && /eW/.test(rr.join()), 'engine in the row names: ' + rr.join(' | '));
        const tw = g.rows.filter((r) => r.armName === 'A twins named');
        assert.equal(tw.length, 1, 'a -preedge twin is filed under its item\'s config (the alpha one), never a config of its own, and no other config gets an empty row');
        assert.deepEqual(tw[0].cells.p1.map((x) => x.dir), ['arm-a-1-preedge']); assert.match(tw[0].model + tw[0].detail, /alpha/i);
        const s = X.summary(g);
        assert.deepEqual(s.arms.slice(0, 2).map((x) => [x.done, x.upcoming]), [[2, 1], [1, 2]], 'counts per config row, earliest run first');
        assert.ok(s.arms.slice(0, 2).every((x) => x.label.startsWith('A')), 'the card names a row by its arm first');
    } finally { db.close(); }
});

test('bin-radiance270 ran the 2.8.0 image from 2026-12-10 13:59 MST (20:59Z): a finished run through it is the config row of bin-radiance280 and reads radiance280; one before the cutover stays radiance270 (2026-12-10: 2.8.0 runs labelled 2.7.0)', async () => {
    const { N } = await require('../lib/rowsgrid').uiModules();
    const { db, run, item } = fixture();
    const flags = '-m /m/rad.rad -c 262144 -dev ROCm0 --reasoning-effort high';
    const OLD = `/o/sw/bin-radiance270/llama-server ${flags}`, NEW = `/o/sw/bin-radiance280/llama-server ${flags}`;
    try {
        item({ label: 'arm-r-1', tasks: ['p1'], status: 'done', cmd: OLD, started: '2026-12-10T21:19:11Z' });   // after the cutover: 2.8.0
        run('arm-r-1', 'p1');
        item({ label: 'arm-r-0', tasks: ['p1'], status: 'done', cmd: OLD, started: '2026-12-10T10:00:00Z' });   // before it: 2.7.0
        run('arm-r-0', 'p1');
        item({ label: 'arm-r-2', tasks: ['p1'], cmd: NEW });                                                       // queued on the new launcher
        item({ label: 'arm-r-3', tasks: ['p2'], cmd: OLD });                                                       // queued on the old path, not started: will run 2.8.0
        const reg = X.normalise({ experiments: [exp({ grid: { arms: [{ label: 'R', battery_like: ['arm-r-%'] }] } })] });
        const g = X.buildGrid(reg.experiments[0], { db, readers: READ, order: null, exists: () => false, N });
        const rows = g.rows.filter((r) => r.armName === 'R'), name = (r) => `${r.model} ${r.detail || ''}`;
        const v28 = rows.filter((r) => /radiance280/.test(name(r))), v27 = rows.filter((r) => /radiance270/.test(name(r)));
        assert.equal(rows.length, 2, 'the 2.7.0-era run and the 2.8.0 runs are two rows: ' + rows.map(name).join(' | '));
        assert.equal(v28.length, 1, '2.8.0 is one row, named radiance280: ' + rows.map(name).join(' | '));
        assert.equal(v27.length, 1, 'only the pre-cutover run keeps radiance270');
        assert.deepEqual((v28[0].cells.p1 || []).map((x) => x.dir), ['arm-r-1'], 'the run through the old dir after the cutover is in the 2.8.0 row');
        assert.deepEqual((v28[0].pending.p1 || []).map((x) => x.label), ['arm-r-2'], 'the queued bin-radiance280 item is a box of the same row');
        assert.deepEqual((v28[0].pending.p2 || []).map((x) => x.label), ['arm-r-3'], 'so is an unstarted item still on the old path');
        assert.deepEqual((v27[0].cells.p1 || []).map((x) => x.dir), ['arm-r-0']);
        assert.ok(!/radiance270/.test(name(v28[0])), 'no 2.7.0 label on a 2.8.0 row');
    } finally { db.close(); }
});

test('an official arm counts exactly the board entry\'s attempts (the official grid\'s cells), queued by its prefixes; a whole entry gets the fit\'s strength, a restricted one none', () => {
    const { db, run, item } = fixture();
    const { board, cfg } = boardAndCfg();
    try {
        db.exec("INSERT INTO queue_lanes VALUES ('local-gpu', 0)");
        run('official-alpha-plain-1', 'p1', { at: '2026-11-29T01:00:00Z' }); run('official-alpha-plain-2', 'p1', { status: 'fail', at: '2026-11-29T02:00:00Z' });
        run('official-alpha-up-1', 'p1', { lvl: 'L2+docs+sp-x' });
        run('random-alpha-run', 'p2', { at: '2026-11-29T03:00:00Z' });   // the same config: leveraged into the plain entry
        item({ label: 'official-alpha-plain-3', tasks: ['p2'] });   // p2 has one attempt: this one would be its second
        item({ label: 'official-alpha-plain-4', tasks: ['p1'] });   // p1 has two: this one would be its third
        const reg = X.normalise({ experiments: [exp({ grid: { columns: 'set:set-a', arms: [{ label: 'plain', official_entry: 'ent-plain' }, { label: 'plain, 2nd', official_entry: 'ent-plain', attempt: 2 }, { label: 'other', battery_like: ['official-alpha-plain-%'] }, { label: 'plain, 1st', official_entry: 'ent-plain', attempts: 1 }] } })] });
        const fit = (ids, setId) => ({ strengths: Object.fromEntries(ids.map((id) => [id, { strength: 50, lo: 40, hi: 60, loW: 40, hiW: 60, widen: 1, source: 'fit' }])), points: { p1: 1.5 }, held: [], setId });
        const g = X.buildGrid(reg.experiments[0], { db, board, cfg, readers: READ, order: null, exists: () => false, fit });
        const og = OG.buildGrid({ board, db, cfg, readers: READ, order: null });
        const plain = g.rows[0], ref = og.rows.find((r) => r.entry === 'ent-plain');
        assert.deepEqual(plain.cells, ref.cells, 'the official grid\'s own cells');
        assert.deepEqual(plain.official, { label: 'Alpha plain', set: 'set-a' }); assert.equal(plain.strength.strength, 50); assert.equal(plain.noFit, false);
        assert.deepEqual(plain.pending.p2.map((x) => `${x.short} ${x.n}`), ['gpu 1']); assert.deepEqual(plain.pending.p1.map((x) => `${x.short} ${x.n}`), ['gpu 2']);
        assert.deepEqual(Object.keys(g.rows[1].pending), ['p2'], 'an attempt-2 row: only the queued run that would be a second attempt');
        assert.deepEqual(g.rows[3].pending, {}, 'a first-attempts row: no queued run would be a first attempt');
        assert.deepEqual(g.rows[1].cells.p1.map((x) => [x.dir, x.n]), [['official-alpha-plain-2', 2]]); assert.equal(g.rows[1].strength, null);
        assert.equal(g.set.problems.find((p) => p.id === 'p1').points, 1.5);
        assert.deepEqual(Object.keys(g.rows[2].cells), ['p1'], 'a pattern arm sees only its own batteries');
    } finally { db.close(); }
});

test('the official grid as an experiment: its own builder over its rows and the experiment\'s extra entries, strengths from the official grid\'s own fit, queued boxes added', () => {
    const { db, run, item } = fixture();
    const { board, cfg } = boardAndCfg();
    try {
        db.exec("INSERT INTO queue_lanes VALUES ('local-gpu', 0)");
        run('official-alpha-plain-1', 'p1'); run('official-beta-1', 'p2', { mp: '/m/beta.gguf' });
        item({ label: 'official-beta-2', tasks: ['p1'] });
        const reg = X.normalise({ experiments: [exp({ title: 'Official board', grid: { official_grid_rows: true, columns: 'set:set-a', arms: [{ label: 'Beta', note: 'its own CLI', official_entry: 'ent-extra' }] } })] });
        const calls = [];
        const fit = (ids, setId) => { calls.push([ids.join(','), setId]); return { strengths: Object.fromEntries(ids.map((id) => [id, { strength: ids.length * 10, lo: 1, hi: 2, loW: 1, hiW: 2, widen: 1, source: 'fit' }])), points: { p1: 2 }, held: [] }; };
        const g = X.buildGrid(reg.experiments[0], { db, board, cfg, readers: READ, order: null, exists: () => false, fit });
        assert.equal(g.kind, undefined, 'the official layout');
        assert.equal(g.title, 'Official board');
        assert.deepEqual(g.rows.map((r) => [r.entry, r.model]), [['ent-up', 'Alpha'], ['ent-plain', 'Alpha'], ['ent-extra', 'Beta']]);
        assert.deepEqual(calls, [['ent-up,ent-plain', 'set-a'], ['ent-up,ent-plain,ent-extra', 'set-a']], 'the grid\'s own fit first, the extra one only for the extra rows');
        assert.deepEqual(g.rows.map((r) => r.strength.strength), [20, 20, 30]);
        assert.deepEqual(g.rows[2].pending.p1.map((x) => `${x.short} ${x.n}`), ['gpu 1']);
        assert.equal(g.rows[2].detail, 'its own CLI');
        assert.ok(!fs.readFileSync(process.env.OFFICIAL_GRID_FILE, 'utf8').includes('ent-extra'), 'the grid file is never written');
    } finally { db.close(); }
});

test('the board file can never let INVALID batteries count: invalid_ok is code-only', () => {
    const b = OB.normalise({ current: 's', sets: { s: { problems: ['p1'] } }, entries: [{ set: 's', id: 'e', row: 'r', filter: { model_path_like: ['%a%'], invalid_ok: true, any: true, batteries: ['x'] } }] });
    assert.deepEqual(Object.keys(b.entries[0].filter).filter((k) => ['invalid_ok', 'any', 'batteries'].includes(k)), []);
});

// ------------------------------------------------------------------------------------------------ the API
async function route() {
    fs.rmSync(process.env.BENCH_DB, { force: true });
    const { db, run, item } = fixture(process.env.BENCH_DB);
    db.exec("INSERT INTO queue_lanes VALUES ('local-gpu', 0)");
    run('arm-a-1', 'p1'); run('arm-b-1', 'p1', { status: 'fail' }); item({ label: 'arm-a-1', tasks: ['p1'], status: 'done' }); item({ label: 'arm-a-2', tasks: ['p2'] });   // a run's config is its queue item's
    db.close();
    boardAndCfg();
    fs.writeFileSync(process.env.EXPERIMENTS_FILE, JSON.stringify({ experiments: [
        exp({ id: 'e-done', status: 'done', grid: { arms: [{ label: 'B', battery_like: ['arm-b-%'] }] } }),
        exp({ id: 'e-run', status: 'running', grid: { arms: [{ label: 'A', battery_like: ['arm-a-%'] }] } }),
        exp({ id: 'e-text', status: 'queued', grid: null, view: 'verify-on-fail' }),
    ] }));
    const handlers = {}, ctx = { route: ({ method, path: p, handle }) => { handlers[`${method} ${p}`] = handle; } };
    const cat = { models: [], allTaskIds: ['p1', 'p2'], diagnosticTaskIds: [] };
    const entry = { etag: '"e1"', body: Buffer.from(JSON.stringify(cat)) };
    let asks = 0;
    const state = { catalog: () => ({ get: async () => ({ entry }) }), experiments: async (query, e) => {
        asks++;
        const Database = require('better-sqlite3');
        const d = new Database(process.env.BENCH_DB, { readonly: true });
        try { return await X.answer(query, { catalog: JSON.parse(e.body.toString()), db: d, readers: READ, order: null }); } finally { d.close(); }
    } };
    require('../routes/experiments')(ctx, state);
    const get = (url) => new Promise((resolve) => {
        const res = { code: 200, writeHead(c) { this.code = c; }, end(b) { resolve({ code: this.code, body: String(b), json: () => JSON.parse(String(b)) }); } };
        handlers[`GET ${url.split('?')[0]}`]({ url, headers: {} }, res);
    });
    return { get, asks: () => asks };
}

test('GET /api/experiments: the registry, running first, with each arm\'s counts; GET /api/experiments/grid?id=: one grid; ids checked against the registry, nothing else read from the client', async () => {
    const { get, asks } = await route();
    const l = await get('/api/experiments');
    assert.equal(l.code, 200);
    const j = l.json();
    assert.deepEqual(j.experiments.map((e) => [e.id, e.status]), [['e-run', 'running'], ['e-text', 'queued'], ['e-done', 'done']]);
    const run = j.experiments[0];
    assert.deepEqual(run.counts.arms.map((a) => [a.label.startsWith('A · '), a.done, a.passed, a.upcoming]), [[true, 1, 1, 1]], 'one config: one row, named by its arm first');
    assert.equal(j.experiments[1].counts, null); assert.equal(j.experiments[1].view, 'verify-on-fail');
    assert.ok(!l.body.includes('battery_like') && !l.body.includes('arm-a-%') && !l.body.includes(TMP), 'no patterns or paths in the list');
    const n = asks();
    await get('/api/experiments'); assert.equal(asks(), n, 'kept until something moves');
    const g = await get('/api/experiments/grid?id=e-run');
    assert.equal(g.code, 200); assert.equal(g.json().kind, 'rows'); assert.deepEqual(Object.keys(g.json().rows[0].cells), ['p1']);
    assert.equal(g.json().rows[0].pending.p2[0].short, 'gpu');
    for (const [url, code] of [['/api/experiments/grid', 400], ['/api/experiments/grid?id=../../etc', 400], ['/api/experiments/grid?id=no-such', 404], ['/api/experiments/grid?id=e-text', 404],
        ['/api/experiments/grid?id=e-run&battery_like=x-%25', 400]]) {
        const r = await get(url);
        assert.equal(r.code, code, url); assert.ok(r.json().error);
    }
});

// ------------------------------------------------------------------------------------------------ the page
let uiDir = null;
async function ui(rel) {
    if (!uiDir) {   // the page modules are ES modules under ui/: imported from a copy whose package.json says so
        uiDir = fs.mkdtempSync(path.join(TMP, 'ui-'));
        fs.cpSync(path.join(__dirname, '..', 'ui'), uiDir, { recursive: true });
        fs.writeFileSync(path.join(uiDir, 'package.json'), '{"type":"module"}');
    }
    return import(require('url').pathToFileURL(path.join(uiDir, rel)).href);
}

test('the page: the cards link to one experiment each, running first; a grid is asked only on its experiment\'s page; verify-on-fail keeps its own view there', async () => {
    const { parseHTML } = require('linkedom');
    const { window, document } = parseHTML('<!doctype html><html><head></head><body><div id="r"></div></body></html>');
    globalThis.window = window; globalThis.document = document;
    globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
    const asked = [];
    const list = { experiments: [
        { id: 'e-run', title: 'Run <b>', status: 'running', state: 'active', started: '2026-12-01', question: 'Does it?', method: 'Like so.', findings: '3/4', links: [], errors: [], grid: { arms: [{ label: 'A' }] },
            progress: { done: 3, passed: 2, upcoming: 2, running: 1, held: 0, total: 5, pct: 60 }, running: [], eta: null, counts: { problems: 2, arms: [] } },
        { id: 'e-done', title: 'Done', status: 'done', state: 'done', question: 'Q2', method: 'M2', findings: '', links: [], errors: [], grid: { arms: [{ label: 'B' }] }, progress: null, eta: null, counts: null },
        { id: 'vof', title: 'verify-on-fail', status: 'running', state: 'side', question: 'Q3', method: 'M3', findings: '', links: [], errors: [], grid: null, view: 'verify-on-fail', counts: null },
    ], errors: [] };
    const grid = { v: 1, kind: 'rows', title: 'Done', generatedAt: 1, set: { id: 'rows', attempts: 3, points: null, order: 'completed', problems: [{ id: 'p1', task: 'p1', level: 'L2' }] }, rows: [] };
    globalThis.fetch = async (u) => { asked.push(String(u)); const body = String(u).startsWith('/api/experiments/grid') ? grid : String(u).startsWith('/api/experiments') ? list : { rows: [] }; return { ok: true, status: 200, json: async () => structuredClone(body), headers: { get: () => null } }; };
    let v = null;
    try {
        const V = await ui('benchmarks/experiments.js');
        const root = document.getElementById('r');
        v = V.createExperimentsView(root, {});
        await v.show(null); await new Promise((r) => setTimeout(r, 30));
        assert.deepEqual([...root.querySelectorAll('[data-exp]')].map((c) => c.dataset.exp), ['e-run', 'e-done', 'vof']);
        assert.match(root.innerHTML, /Run &lt;b&gt;/); assert.match(root.textContent, /Does it\?/);
        assert.ok(!asked.some((u) => u.startsWith('/api/experiments/grid')), 'no grid on the cards page');
        await v.show('vof'); await new Promise((r) => setTimeout(r, 30));
        assert.ok(asked.includes('/api/codebench/experiments/verify'), 'verify-on-fail loads its own rows on its page');
        await v.show('e-done'); await new Promise((r) => setTimeout(r, 30));
        assert.ok(asked.includes('/api/experiments/grid?id=e-done'));
    } finally { if (v) v.stop(); delete globalThis.window; delete globalThis.document; delete globalThis.localStorage; delete globalThis.fetch; }
});

test('groups: an arm\'s optional group is kept (a bad one ignored and said); rows carry it in the registry\'s order; the grid draws one header where a group starts and its stronger border where it ends', async () => {
    const r = X.normalise({ experiments: [exp({ grid: { arms: [{ label: 'a1', group: 'Alpha', battery_like: ['a1-%'] }, { label: 'b1', group: 'Beta', battery_like: ['b1-%'] }, { label: 'a2', group: 'Alpha', battery_like: ['a2-%'] }, { label: 'n', group: 7, battery_like: ['n-%'] }] } })] });
    const e = r.experiments[0];
    assert.deepEqual(e.grid.arms.map((a) => [a.label, a.group || null]), [['a1', 'Alpha'], ['b1', 'Beta'], ['a2', 'Alpha'], ['n', null]], 'never re-sorted');
    assert.match(e.errors.join(), /arm "n": group/);
    const { db } = fixture();
    try {
        const g = X.buildGrid(e, { db, readers: READ, order: null, exists: () => false });
        assert.deepEqual(g.rows.map((x) => x.group), ['Alpha', 'Beta', 'Alpha', null]);
    } finally { db.close(); }
    const G = await ui('official/grid.js');
    const row = (model, group) => ({ entry: model, model, group, free: true, noFit: true, counted: 0, passes: 0, problemsRun: 0, problemsPassed: 0, strength: null, cells: {}, running: {}, pending: {} });
    const set = { id: 'rows', attempts: 3, problems: [{ id: 'p1', task: 'p1', level: 'L2' }] };
    const html = G.gridHtml({ kind: 'rows', set, rows: [row('a1', 'Alpha'), row('a2', 'Alpha'), row('b1', 'Beta')] });
    assert.equal((html.match(/og-grp/g) || []).length, 2, 'a header per group');
    assert.ok(html.indexOf('>Alpha<') < html.indexOf('>a1') && html.indexOf('>Beta<') < html.indexOf('>b1'));
    const trs = html.split('<tr').filter((t) => /og-pair/.test(t.split('>')[0])).length;
    assert.equal(trs, 2, 'the stronger border at each group\'s end, not under every row');
    assert.equal((G.gridHtml({ kind: 'rows', set, rows: [row('a1'), row('a2')] }).match(/og-grp/g) || []).length, 0, 'no groups: as before');
});

test('the official grid as an experiment is clustered by model (its board row\'s family and quant), headed by each group\'s first name; an extra entry\'s group names it', () => {
    const { db, run } = fixture();
    const board = OB.normalise({ current: 'set-a', sets: { 'set-a': { status: 'current', problems: ['p1'], attempts: 3, cap_s: 7200 } }, entries: [
        { set: 'set-a', id: 'q3-up', label: 'Q3 up', row: 'local|Mini|UD-Q3_K_XL-131k~sp', fresh_prefix: 'o-q3up-', filter: { model_path_like: ['%q3%'] } },
        { set: 'set-a', id: 'q4-up', label: 'Q4 up', row: 'local|Mini|UD-IQ4_XS-pilot-r0.4', fresh_prefix: 'o-q4up-', filter: { model_path_like: ['%q4%'] } },
        { set: 'set-a', id: 'q3-262k', label: 'Q3 262k', row: 'local|Mini|UD-Q3_K_XL~sp', fresh_prefix: 'o-q3big-', filter: { model_path_like: ['%q3big%'] } },
        { set: 'set-a', id: 'cloud', label: 'Cloud', row: 'cloud|Gem|effort:medium', fresh_prefix: 'o-cloud-', filter: { runner: 'agy', runner_model_like: ['gem%'] } },
    ] });
    const cfg = OG.normaliseConfig({ set: 'set-a', rows: [{ entry: 'q3-up', model: 'Mini Q3 (reasoning effort 0.4)' }, { entry: 'q4-up', model: 'Mini Q4' }, { entry: 'q3-262k', model: 'Mini Q3 262K' }] });
    try {
        const reg = X.normalise({ experiments: [exp({ grid: { official_grid_rows: true, columns: 'set:set-a', arms: [{ label: 'Gem', group: 'Gemini (cloud)', official_entry: 'cloud' }] } })] });
        const g = X.buildGrid(reg.experiments[0], { db, board, cfg, readers: READ, order: null, exists: () => false });
        assert.deepEqual(g.rows.map((r) => [r.entry, r.group]), [['q3-up', 'Mini Q3'], ['q3-262k', 'Mini Q3'], ['q4-up', 'Mini Q4'], ['cloud', 'Gemini (cloud)']]);
    } finally { db.close(); }
});

// ------------------------------------------------------------------------------------------------ the queueing hierarchy (2026-12-04)
// Kyle 12-04: "make sure the queue is kept full and that we have a hierarchy of experiment priorities to run ... Experiments should perhaps
// include which lanes they can be run on, and so when a lane goes empty, it first asks if there are any experiments that are ready, what is the
// highest priority one that it can fit, and if not, then continues on doing fill ins." Per experiment: priority (1 = highest), lanes, ready,
// lookahead (per lane: how many of its items may wait on that lane), feeder (how the next items are made). lib/autoqueue.js planFloor reads them.
test('queueing: priority, lanes, ready, lookahead and feeder are kept as written; an experiment without them is outside the hierarchy', () => {
    const e = one({ priority: 2, lanes: ['laptop-3060', 'laptop-4090'], ready: true, lookahead: { 'laptop-3060': 2, 'laptop-4090': 1 },
        feeder: { type: 'official-fill', entries: { 'laptop-3060': ['ent-a'], 'laptop-4090': ['ent-b'] }, match: ['fill-a-'] } });
    assert.deepEqual(e.errors, []);
    assert.deepEqual(e.queueing, { priority: 2, lanes: ['laptop-3060', 'laptop-4090'], ready: true, lookahead: { 'laptop-3060': 2, 'laptop-4090': 1 },
        feeder: { type: 'official-fill', entries: { 'laptop-3060': ['ent-a'], 'laptop-4090': ['ent-b'] }, argv: null, match: ['fill-a-'], note: null } });
    assert.equal(one({}).queueing, null, 'no priority: never fed by the auto-queue');
    const q = one({ priority: 1, lanes: ['local-gpu'], feeder: { type: 'queued', match: ['x-'] } }).queueing;
    assert.equal(q.ready, false, 'ready defaults to false'); assert.deepEqual(q.lookahead, {}, 'no lookahead: the planner default');
    const c = one({ priority: 1, lanes: ['local-gpu'], feeder: { type: 'command', argv: { 'local-gpu': ['python3', '/lab/feed.py', '--n', '{n}'] }, match: ['x-'] } }).queueing;
    assert.deepEqual(c.feeder.argv, { 'local-gpu': ['python3', '/lab/feed.py', '--n', '{n}'] });
});

test('queueing: what is wrong is said and made safe (never fed)', () => {
    const bad = (o) => one(o);
    let e = bad({ priority: 0, lanes: ['local-gpu'], ready: true, feeder: { type: 'queued' } });
    assert.match(e.errors.join(' '), /priority/); assert.equal(e.queueing, null);
    e = bad({ priority: 1, lanes: ['cloud', 'local-gpu', 'nowhere'], ready: true, feeder: { type: 'queued' } });
    assert.match(e.errors.join(' '), /cloud/); assert.match(e.errors.join(' '), /nowhere/); assert.deepEqual(e.queueing.lanes, ['local-gpu']);
    e = bad({ priority: 1, lanes: ['local-gpu'], ready: 'yes', feeder: { type: 'queued' } });
    assert.match(e.errors.join(' '), /ready/); assert.equal(e.queueing.ready, false);
    e = bad({ priority: 1, lanes: ['local-gpu'], ready: true, feeder: { type: 'magic' } });
    assert.match(e.errors.join(' '), /feeder/); assert.equal(e.queueing.ready, false, 'no usable feeder: not ready');
    e = bad({ priority: 1, lanes: ['local-gpu'], ready: true, lookahead: { 'local-gpu': -1, 'laptop-3060': 2 }, feeder: { type: 'queued' } });
    assert.match(e.errors.join(' '), /lookahead/); assert.deepEqual(e.queueing.lookahead, {});
    e = bad({ priority: 1, lanes: ['local-gpu'], ready: true, feeder: { type: 'official-fill', entries: { 'laptop-3060': ['a'] } } });
    assert.match(e.errors.join(' '), /laptop-3060/); assert.equal(e.queueing.ready, false, 'a feeder for no lane of its own: not ready');
    e = bad({ priority: 1, lanes: ['local-gpu'], ready: true, feeder: { type: 'command', argv: { 'local-gpu': ['bash', '-c', 'rm -rf /'] } } });
    assert.match(e.errors.join(' '), /argv/); assert.equal(e.queueing.ready, false);
    e = bad({ status: 'candidate', priority: 5, lanes: ['local-gpu'], ready: true, feeder: { type: 'queued' } });
    assert.match(e.errors.join(' '), /candidate/); assert.equal(e.queueing.ready, false, 'a candidate is never ready');
    e = bad({ status: 'done', priority: 5, lanes: ['local-gpu'], ready: true, feeder: { type: 'queued' } });
    assert.equal(e.queueing.ready, false, 'a finished experiment is never fed');
});

test('queueing: the list answer shows priority, lanes, ready and the feeder kind -- never its commands or label patterns', () => {
    const e = one({ priority: 3, lanes: ['laptop-3060'], ready: true, lookahead: { 'laptop-3060': 2 }, feeder: { type: 'command', argv: { 'laptop-3060': ['python3', '/lab/feed.py'] }, match: ['secret-prefix-'] } });
    const l = X.listed(e);
    assert.deepEqual(l.queue, { priority: 3, lanes: ['laptop-3060'], ready: true, lookahead: { 'laptop-3060': 2 }, feeder: 'command' });
    assert.ok(!JSON.stringify(l).includes('secret-prefix-') && !JSON.stringify(l).includes('/lab/feed.py'));
    assert.equal(X.listed(one({})).queue, null);
});

test('queueing: the lanes it knows are the queue lanes the auto-queue fills', () => {
    assert.deepEqual([...X.QUEUE_LANES].sort(), [...require('../lib/autoqueue').QUEUE_LANES].sort());
});
