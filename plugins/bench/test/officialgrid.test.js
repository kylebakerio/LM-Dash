'use strict';
// THE OFFICIAL GRID (2026-11-28). Kyle 11-28: "a table with these eight rows as rows and the tests as columns, with each box
// holding time tokens, result, with a click bringing up details on the run ... estimated strength numbers and confidence numbers
// by the row header on the left." lib/officialgrid.js (the data: each box an entry's COUNTED attempts, exactly the board's),
// ui/shared/officialfit.js (the strengths: the Leaderboard's fit with each entry a group of its own), ui/official/grid.js (the page).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// the column order's ranking file (lib/officialgrid.js ORDER_FILE): none here unless a test writes one, so a run from the live
// tree (whose sweeps/ has the real one) orders as these tests expect
process.env.OFFICIAL_ORDER_FILE = path.join(os.tmpdir(), `no-such-info-order-${process.pid}.json`);

const SUF = '+sysprompt-v1-3+taskdriver-v4.3-2';
const V13 = { CODEBENCH_SYSPROMPT: 'v1-3', CODEBENCH_TASK_DRIVER: 'v4.3-2' };
const FILTER = { model_path_like: ['%hipfire/qwen3.8-27b.mq4-xts'], n_ctx: [128000, 131072], engine: 'hipfire-b5fd621d3c' };
const SECRET = 'A made-up task title from the driver state';   // the driver's state quotes the task: never in the grid

function boardFile(dir) {
    const f = path.join(dir, 'official-board.json');
    fs.writeFileSync(f, JSON.stringify({ current: 'official-v1',
        sets: { 'official-v1': { status: 'current', problems: ['t2@L3', 'comp', 't1'], attempts: 3, cap_s: 7200 } },
        entries: [
            { set: 'official-v1', id: 'q27-plain', label: 'hipfire plain (lab label)', row: 'local|qwen3.8-27b.mq4-xts||hipfire:v0.4.8', fresh_prefix: 'official-v1-q27-plain-', filter: FILTER },
            { set: 'official-v1', id: 'q27-v13', label: 'hipfire + v1.3 + 4.3-2 (lab label)', row: `local|qwen3.8-27b.mq4-xts|~${SUF.slice(1)}|hipfire:v0.4.8`,
                fresh_prefix: 'official-v1-q27-v13-', filter: { ...FILTER, level_suffix: SUF, variant_env: V13 } }] }));
    return f;
}
const GRID = { set: 'official-v1', title: 'Official runs', rows: [
    { entry: 'q27-v13', model: 'Qwen3.8-27B MQ4', arm: 'upgraded', armLabel: 'v1.3 + 4.3-2', detail: 'hipfire 0.4.8, 131K' },
    { entry: 'q27-plain', model: 'Qwen3.8-27B MQ4', arm: 'plain', armLabel: 'stock opencode', detail: 'hipfire 0.4.8, 131K' },
    { entry: 'gone', model: 'Nobody', arm: 'plain' }] };

function fixture() {
    const Database = require('better-sqlite3');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'official-grid-'));
    const db = new Database(path.join(dir, 'bench.sqlite'));
    db.exec(`CREATE TABLE runs (result_path TEXT, battery TEXT, task TEXT, prompt_level TEXT, status TEXT, wall_s REAL, timeout_s REAL, started_at TEXT,
        launch_command TEXT, model_path TEXT, n_ctx INTEGER, excluded INTEGER, build_info TEXT, runner TEXT,
        tokens_in INTEGER, tokens_out INTEGER, assertions_passed INTEGER, assertions_total INTEGER, indexed_at TEXT);
        CREATE TABLE requests (completed_at TEXT, model_path TEXT, prompt_tokens INTEGER, depth_end INTEGER, gen_tokens INTEGER, prefill_tps REAL, gen_tps REAL, aborted INTEGER);
        CREATE TABLE queue_items (label TEXT, launch_cmd TEXT, env_json TEXT);`);
    const launch = 'hipfire_shim.py -m /m/hipfire/qwen3.8-27b.mq4-xts -c 131072 --kv-mode q8 --bin /h/hipfire-b5fd621d3c-rocm10.2-home/bin/hipfire';
    const qi = db.prepare('INSERT INTO queue_items VALUES (?,?,?)');
    const ins = db.prepare('INSERT INTO runs VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
    let n = 0;
    const run = (bat, task, lvl, env, at, o = {}) => {
        qi.run(bat, launch, JSON.stringify({ CODEBENCH_DEVICES: 'ROCm0', ...env }));
        ins.run(`results/${bat}/${task}${o.suffix || ''}.json`, bat, task, lvl, o.status || 'fail', o.wall ?? 600, 7200, at, `/usr/bin/python3 ${launch}`,
            '/m/hipfire/qwen3.8-27b.mq4-xts', 131072, 0, 'hipfire v0.4.8 b5fd621d3c', 'opencode', o.tin ?? 30000 + n, o.tout ?? 9000 + n,
            o.ap ?? null, o.at ?? null, `2026-11-29T00:00:0${n++ % 10}Z`);
    };
    return { dir, db, run };
}
// the stored results (lib/codebench.js storedResult's place): the variant's runs record the driver's start choice
const READERS = {
    members: (t) => (t === 'comp' ? ['a', 'b', 'c'] : null),
    readResult: (rp) => (/q27-v13/.test(rp) ? { run: { task_driver: { state: { start_choice: { choice: 'single', tool: 'start_single_task' }, tasks: [{ title: SECRET }] } } } } : null),
};

test('official grid: each box is the entry\'s counted attempts (time, tokens, assertions, the driver\'s choice); composites marked', () => {
    const OB = require('../lib/officialboard');
    const OG = require('../lib/officialgrid');
    const { dir, db, run } = fixture();
    try {
        // the plain entry: t1 four times (the earliest three count), t2@L3 a TIMEOUT, the composite once
        run('official-v1-q27-plain-a', 't1', 'L2', {}, '2026-11-29T01:00:00Z', { status: 'pass', wall: 200.24, tin: 34811, tout: 15086, ap: 1, at: 1 });
        run('official-v1-q27-plain-b', 't1', 'L2', {}, '2026-11-29T02:00:00Z', { ap: 0, at: 1 });
        run('official-v1-q27-plain-c', 't1', 'L2', {}, '2026-11-29T03:00:00Z', { status: 'pass', ap: 1, at: 1 });
        run('official-v1-q27-plain-d', 't1', 'L2', {}, '2026-11-29T04:00:00Z', { status: 'pass', ap: 1, at: 1 });   // a 4th: never counted
        run('official-v1-q27-plain-e', 't2', 'L3', {}, '2026-11-29T05:00:00Z', { status: 'TIMEOUT', wall: 7200 });
        run('earlier-q27', 'comp', 'L2', {}, '2026-11-20T05:00:00Z', { ap: 4, at: 9 });                              // leveraged
        // the variant: its own prompt only
        run('official-v1-q27-v13-a', 't1', `L2${SUF}`, V13, '2026-11-29T01:30:00Z', { status: 'pass', ap: 1, at: 1 });
        const board = OB.load(boardFile(dir));
        const g = OG.buildGrid({ board, db, cfg: OG.normaliseConfig(GRID), readers: READERS,
            catalog: { models: [{ key: 'local:qwen3.8-27b.mq4-xts:unknown', batteries: [{ dir: 'official-v1-q27-plain-a' }] }] },
            strengths: { 'q27-v13': { strength: 50, lo: 30, hi: 70, loW: 30, hiW: 70, widen: 1, n: 1 } }, now: 1 });
        assert.deepEqual(g.set.problems.map((p) => [p.id, p.level, p.composite]), [['comp', 'L2', 3], ['t1', 'L2', null], ['t2@L3', 'L3', null]]);
        const [v, p, gone] = g.rows;
        assert.match(gone.error, /no board entry gone/);
        assert.equal(v.label, 'hipfire + v1.3 + 4.3-2 (lab label)');
        assert.deepEqual([v.counted, v.passes, v.problemsRun, v.needed], [1, 1, 1, 9]);
        assert.equal(v.cells.t1[0].choice, 'single', 'the driver\'s start choice, one word');
        assert.deepEqual(v.strength, { strength: 50, lo: 30, hi: 70, loW: 30, hiW: 70, widen: 1, n: 1 });
        assert.deepEqual([p.counted, p.passes, p.problemsRun, p.problemsPassed], [5, 2, 3, 1]);
        assert.equal(p.strength, null);
        assert.deepEqual(p.cells.t1.map((a) => [a.n, a.status, a.solved, a.dir]),
            [[1, 'pass', true, 'official-v1-q27-plain-a'], [2, 'fail', false, 'official-v1-q27-plain-b'], [3, 'pass', true, 'official-v1-q27-plain-c']], 'the earliest three, in order');
        const a1 = p.cells.t1[0];
        assert.deepEqual([a1.wall_s, a1.tokens_in, a1.tokens_out, a1.assertions, a1.fresh, a1.file, a1.modelKey, a1.choice],
            [200.2, 34811, 15086, { passed: 1, total: 1 }, true, 't1', 'local:qwen3.8-27b.mq4-xts:unknown', null]);
        assert.equal(p.cells['t2@L3'][0].status, 'TIMEOUT');
        const c = p.cells.comp[0];
        assert.deepEqual([c.bugs, c.credit, c.fresh, c.assertions], [{ fixed: 0, of: 3 }, 0, false, { passed: 4, total: 9 }], 'a composite: bugs, its credit; leveraged');
        assert.ok(!JSON.stringify(g).includes(SECRET), 'no task text from the driver\'s state');
        // the board itself is unchanged by the detail mode: no attempt details, no _per
        const out = OB.compute(board, db, READERS);
        const s = JSON.stringify(out);
        for (const k of ['_per', 'tokens_in', 'assertions', 'choice', 'result_path']) assert.ok(!s.includes(`"${k}"`), k);
        assert.deepEqual(out.entries.find((e) => e.id === 'q27-plain').problems.t1, { attempts: 3, passes: 2, fresh: 3 });
    } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('official grid: a runs table without the detail columns still counts (they read as null)', () => {
    const OB = require('../lib/officialboard');
    const OG = require('../lib/officialgrid');
    const Database = require('better-sqlite3');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'official-grid-'));
    const db = new Database(path.join(dir, 'bench.sqlite'));
    try {
        db.exec(`CREATE TABLE runs (result_path TEXT, battery TEXT, task TEXT, prompt_level TEXT, status TEXT, wall_s REAL, timeout_s REAL, started_at TEXT,
            launch_command TEXT, model_path TEXT, n_ctx INTEGER, excluded INTEGER, build_info TEXT, runner TEXT);`);
        db.prepare('INSERT INTO runs VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run('results/official-v1-q27-plain-a/t1.json', 'official-v1-q27-plain-a', 't1', 'L2', 'pass', 300, 7200,
            '2026-11-29T01:00:00Z', 'x hipfire-b5fd621d3c y', '/m/hipfire/qwen3.8-27b.mq4-xts', 131072, 0, '', 'opencode');
        const g = OG.buildGrid({ board: OB.load(boardFile(dir)), db, cfg: OG.normaliseConfig(GRID), readers: READERS });
        const a = g.rows[1].cells.t1[0];
        assert.deepEqual([a.status, a.tokens_in, a.tokens_out, a.assertions], ['pass', null, null, null]);
    } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('official grid: columns in the order first completed; the rest running first, then the queue\'s plan; running boxes from the queue', () => {
    const OB = require('../lib/officialboard');
    const OG = require('../lib/officialgrid');
    const Database = require('better-sqlite3');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'official-grid-order-'));
    const db = new Database(path.join(dir, 'bench.sqlite'));
    try {
        db.exec(`CREATE TABLE runs (result_path TEXT, battery TEXT, task TEXT, prompt_level TEXT, status TEXT, wall_s REAL, timeout_s REAL, started_at TEXT,
            launch_command TEXT, model_path TEXT, n_ctx INTEGER, excluded INTEGER, build_info TEXT, runner TEXT, indexed_at TEXT);
            CREATE TABLE queue_items (id INTEGER PRIMARY KEY, lane TEXT, position REAL, status TEXT, kind TEXT DEFAULT 'run', label TEXT, launch_cmd TEXT, env_json TEXT,
                tasks_json TEXT, started_at TEXT, result_dir TEXT, updated_at TEXT);`);
        const f = path.join(dir, 'official-board.json');
        fs.writeFileSync(f, JSON.stringify({ current: 'official-v1', sets: { 'official-v1': { status: 'current', problems: ['a', 'b', 'c@L3', 'd', 'e', 'z'], attempts: 3, cap_s: 7200 } },
            entries: [{ set: 'official-v1', id: 'p', label: 'p', row: 'local|m||hipfire:v0.4.8', fresh_prefix: 'official-v1-p-', filter: FILTER }] }));
        const ins = db.prepare('INSERT INTO runs VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
        const run = (bat, task, at, wall) => ins.run(`results/${bat}/${task}.json`, bat, task, 'L2', 'pass', wall, 7200, at, 'x hipfire-b5fd621d3c y', '/m/hipfire/qwen3.8-27b.mq4-xts', 131072, 0, '', 'opencode', at);
        run('official-v1-p-l2-pass1-b-1', 'b', '2026-11-29T01:00:00Z', 300);    // finished 01:05
        run('official-v1-p-l2-pass1-a-1', 'a', '2026-11-29T01:02:00Z', 60);     // finished 01:03: the first completed
        const q = db.prepare('INSERT INTO queue_items (id, lane, position, status, kind, label, launch_cmd, env_json, tasks_json, started_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)');
        q.run(1, 'gpu', 1, 'running', 'run', 'official-v1-p-l3-pass1-c-1', 'x', JSON.stringify({ CODEBENCH_PROMPT_LEVEL: 'L3' }), '["c"]', '2026-11-29T02:00:00Z', 'u1');
        q.run(2, 'gpu', 2, 'pending', 'run', 'official-v1-p-l2-pass1-e-1', 'x', '{}', '["e"]', null, 'u2');   // next on its lane
        q.run(3, 'gpu', 3, 'pending', 'run', 'official-v1-p-l2-pass1-d-1', 'x', '{}', '["d"]', null, 'u3');
        q.run(4, 'gpu', 1.5, 'paused', 'run', 'official-v1-p-l2-pass1-z-1', 'x', '{}', '["z"]', null, 'u4');   // held: no plan place
        q.run(5, 'cpu', 1, 'running', 'run', 'someone-else-a-1', 'x', '{}', '["a"]', '2026-11-29T02:00:00Z', 'u5');   // another row's battery
        const g = OG.buildGrid({ board: OB.load(f), db, cfg: OG.normaliseConfig({ set: 'official-v1', rows: [{ entry: 'p', model: 'M', arm: 'plain' }] }), readers: { readResult: () => null, members: () => null } });
        assert.deepEqual(g.set.problems.map((p) => p.id), ['a', 'b', 'c@L3', 'e', 'd', 'z']);
        assert.equal(g.set.problems[0].firstDone, '2026-11-29T01:03:00.000Z');
        assert.equal(g.set.problems[2].firstDone, null);
        assert.deepEqual(g.rows[0].running, { 'c@L3': { since: '2026-11-29T02:00:00Z', lane: 'gpu', dir: 'official-v1-p-l3-pass1-c-1', task: 'c', result_dir: null,
            prior: { legs: 1, tokens_in: null, tokens_out: null, tool_calls: null } } });
        assert.deepEqual(g.rows[0].prefixes, ['official-v1-p-']);
        const pub = OG.publicGrid(g);
        assert.equal(pub.rows[0].running, undefined, 'no queue state on the public site');
        assert.deepEqual(pub.rows[0].prefixes, ['official-v1-p-']);
        assert.deepEqual(pub.set.problems.map((p) => p.id), ['a', 'b', 'c@L3', 'e', 'd', 'z']);
        // what each column is worth (Kyle 11-29): the fit's points of the strength's 100 (officialfit gridFit), a held problem 0,
        // one the fit never saw none; the set's total beside them; the public grid keeps both
        assert.equal(g.set.order, 'completed', 'no ranking file: first completed, left to right');
        // THE LIVE RANKING (Kyle 11-29: "the columns order should switch dynamically when their calculated information density
        // updates"): highest information per minute first (its rank), problems the file lacks last by name; a rewrite is picked
        // up by mtime, and moves the signature so the route rebuilds
        const of = process.env.OFFICIAL_ORDER_FILE;
        const ranking = (list) => JSON.stringify({ source: 'test', generated: 'now', ranking: list.map(([problem, ipm], i) => ({ problem, info_per_min: ipm, rank: i + 1 })) });
        fs.writeFileSync(of, ranking([['d', 0.0479], ['c@L3', 0.0403], ['a', 0.0042]]));
        const sig0 = OG.signature({ db, catalogTag: 'x' });
        const gi = OG.buildGrid({ board: OB.load(f), db, cfg: OG.normaliseConfig({ set: 'official-v1', rows: [{ entry: 'p', model: 'M', arm: 'plain' }] }), readers: { readResult: () => null, members: () => null } });
        assert.equal(gi.set.order, 'info');
        assert.deepEqual(gi.set.problems.map((p) => [p.id, p.infoPerMin, p.infoRank]), [['d', 0.0479, 1], ['c@L3', 0.0403, 2], ['a', 0.0042, 3], ['b', null, null], ['e', null, null], ['z', null, null]]);
        assert.equal(gi.set.problems[2].firstDone, '2026-11-29T01:03:00.000Z', 'when it was first completed stays (the hover)');
        fs.writeFileSync(of, ranking([['z', 0.05], ['a', 0.01]]));
        fs.utimesSync(of, new Date(), new Date(Date.now() + 5000));
        assert.notEqual(OG.signature({ db, catalogTag: 'x' }), sig0, 'a rewritten ranking rebuilds the grid');
        const gj = OG.buildGrid({ board: OB.load(f), db, cfg: OG.normaliseConfig({ set: 'official-v1', rows: [{ entry: 'p', model: 'M', arm: 'plain' }] }), readers: { readResult: () => null, members: () => null } });
        assert.deepEqual(gj.set.problems.map((p) => p.id), ['z', 'a', 'b', 'c@L3', 'd', 'e']);
        const pj = OG.publicGrid(gj);
        assert.deepEqual([pj.set.order, pj.set.problems[0].infoPerMin, pj.set.problems[0].infoRank], ['info', 0.05, 1], 'the public grid gets the same order');
        fs.writeFileSync(of, 'not json');
        fs.utimesSync(of, new Date(), new Date(Date.now() + 10000));
        assert.equal(OG.buildGrid({ board: OB.load(f), db, cfg: OG.normaliseConfig({ set: 'official-v1', rows: [{ entry: 'p', model: 'M', arm: 'plain' }] }), readers: { readResult: () => null, members: () => null } }).set.order,
            'completed', 'an unreadable ranking: the completion order');
        fs.rmSync(of);
        assert.equal(g.set.problems[0].points, null, 'no fit given: no points');
        const gp = OG.buildGrid({ board: OB.load(f), db, cfg: OG.normaliseConfig({ set: 'official-v1', rows: [{ entry: 'p', model: 'M', arm: 'plain' }] }), readers: { readResult: () => null, members: () => null },
            points: { a: 2.04049, b: 0.5, 'c@L3': 0, d: 1.25, e: 0.2, notinset: 50 }, held: ['c@L3'] });
        assert.deepEqual(gp.set.problems.map((p) => [p.id, p.points, p.held]), [['a', 2.04, false], ['b', 0.5, false], ['c@L3', 0, true], ['e', 0.2, false], ['d', 1.25, false], ['z', null, false]]);
        assert.equal(gp.set.points, 3.99, 'the set carries 3.99 of the 100 (2.04049 + 0.5 + 0 + 0.2 + 1.25)');
        // the public site fits the scrubbed catalog: its ids are scrubString's ("localhost" -> "host"); pointsId maps a board id to it
        const gs = OG.buildGrid({ board: OB.load(f), db, cfg: OG.normaliseConfig({ set: 'official-v1', rows: [{ entry: 'p', model: 'M', arm: 'plain' }] }), readers: { readResult: () => null, members: () => null },
            points: { 'A-host': 2, b: 0.5 }, held: ['A-host'], pointsId: (id) => (id === 'a' ? 'A-host' : id) });
        assert.deepEqual([gs.set.problems[0].id, gs.set.problems[0].points, gs.set.problems[0].held, gs.set.points], ['a', 2, true, 2.5]);
        const pp = OG.publicGrid(gp);
        assert.deepEqual([pp.set.points, pp.set.problems[0].points, pp.set.problems[2].held], [3.99, 2.04, true]);
        // the signature moves with the queue's running items
        const s1 = OG.signature({ db, catalogTag: 'x' });
        db.prepare("UPDATE queue_items SET status = 'done', updated_at = 'u9' WHERE id = 1").run();
        assert.notEqual(OG.signature({ db, catalogTag: 'x' }), s1);
        // a several-task item: its current task is its first with no result file yet
        const rd = path.join(dir, 'results', 'multi'); fs.mkdirSync(rd, { recursive: true }); fs.writeFileSync(path.join(rd, 'a.json'), '{}');
        db.prepare("INSERT INTO queue_items (id, lane, position, status, kind, label, env_json, tasks_json, started_at, result_dir) VALUES (6, 'gpu', 9, 'running', 'run', 'official-v1-p-l2-floor-1', '{}', '[\"a\",\"b\"]', '2026-11-29T03:00:00Z', ?)").run(rd);
        const qs = OG.queueState(db, [{ id: 'p', prefixes: ['official-v1-p-'] }], new Set(['a', 'b']));
        assert.deepEqual(Object.keys(qs.running.get('p')), ['b']);
    } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('official grid: a continued attempt (3 legs) sums tokens and tool calls over its legs; its time is the last leg\'s', () => {
    const OB = require('../lib/officialboard');
    const OG = require('../lib/officialgrid');
    const Database = require('better-sqlite3');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'official-grid-legs-'));
    const db = new Database(path.join(dir, 'bench.sqlite'));
    try {
        db.exec(`CREATE TABLE runs (result_path TEXT, battery TEXT, task TEXT, prompt_level TEXT, status TEXT, wall_s REAL, timeout_s REAL, started_at TEXT,
            launch_command TEXT, model_path TEXT, n_ctx INTEGER, excluded INTEGER, build_info TEXT, runner TEXT, tokens_in INTEGER, tokens_out INTEGER, tool_calls INTEGER);
            CREATE TABLE queue_items (label TEXT, launch_cmd TEXT, env_json TEXT);`);
        const f = path.join(dir, 'official-board.json');
        fs.writeFileSync(f, JSON.stringify({ current: 'official-v1', sets: { 'official-v1': { status: 'current', problems: ['m', 'n'], attempts: 3, cap_s: 7200 } },
            entries: [{ set: 'official-v1', id: 'p', label: 'p', row: 'local|m||hipfire:v0.4.8', fresh_prefix: 'official-v1-p-', filter: FILTER }] }));
        const ins = db.prepare('INSERT INTO runs VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
        const qi = db.prepare('INSERT INTO queue_items VALUES (?,?,?)');
        const leg = (bat, task, status, excluded, wall, tin, tout, tc, from) => {
            qi.run(bat, 'x hipfire-b5fd621d3c y', JSON.stringify(from ? { CODEBENCH_CONTINUE_FROM: from } : {}));
            ins.run(`results/${bat}/${task}.json`, bat, task, 'L2', status, wall, 28800, '2026-11-29T06:36:00Z', 'x hipfire-b5fd621d3c y', '/m/hipfire/qwen3.8-27b.mq4-xts',
                131072, excluded, '', 'opencode', tin, tout, tc);
        };
        const B = 'official-v1-p-l2-pass1-m-1';
        leg(B, 'm', 'ABORTED', 1, 9246.1, 1355261, 559616, 845, null);                          // stopped: not an attempt itself
        leg(`${B}-cont`, 'm', 'ABORTED', 1, 10652.2, 135294, 91721, 115, B);
        leg(`${B}-cont-cont`, 'm', 'pass', 0, 11049.8, 85025, 17950, 25, `${B}-cont`);          // the counted leg: wall runs over the chain
        ins.run(`results/${B}-cont-cont/m+bonus.json`, `${B}-cont-cont`, 'm+bonus', 'L2', 'fail', null, 28800, '2026-11-29T06:36:00Z', '', '/m/hipfire/qwen3.8-27b.mq4-xts', 131072, 0, '', 'opencode', null, null, null);
        // a chain with no queue items: the "-cont" labels alone
        const C = 'official-v1-p-l2-pass1-n-1';
        ins.run(`results/${C}/n.json`, C, 'n', 'L2', 'ABORTED', 600, 7200, '2026-11-29T07:00:00Z', '', '/m/hipfire/qwen3.8-27b.mq4-xts', 131072, 1, '', 'opencode', 1000, 100, 10);
        ins.run(`results/${C}-cont/n.json`, `${C}-cont`, 'n', 'L2', 'fail', 900, 7200, '2026-11-29T07:00:00Z', 'x hipfire-b5fd621d3c y', '/m/hipfire/qwen3.8-27b.mq4-xts', 131072, 0, '', 'opencode', 500, 50, 5);
        const g = OG.buildGrid({ board: OB.load(f), db, cfg: OG.normaliseConfig({ set: 'official-v1', rows: [{ entry: 'p', model: 'M', arm: 'plain' }] }), readers: { readResult: () => null, members: () => null } });
        const m = g.rows[0].cells.m;
        assert.equal(m.length, 1, 'one attempt: the stopped legs are not attempts');
        assert.deepEqual([m[0].legs, m[0].tokens_in, m[0].tokens_out, m[0].tool_calls, m[0].wall_s], [3, 1355261 + 135294 + 85025, 559616 + 91721 + 17950, 845 + 115 + 25, 11049.8]);
        assert.deepEqual(OG.continuationLegs(`${B}-cont-cont`, OB.queueEnvs(db)), [`${B}-cont-cont`, `${B}-cont`, B]);
        const n = g.rows[0].cells.n[0];
        assert.deepEqual([n.legs, n.tokens_in, n.tokens_out, n.tool_calls, n.wall_s], [2, 1500, 150, 15, 900], 'by its -cont label when no item names the chain');
        assert.deepEqual(OG.publicGrid(g).rows[0].cells.m[0].tool_calls, 985, 'the public box too');
    } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('official grid: a running box shows tokens and tool calls so far -- a continued leg\'s earlier legs plus the live one (Kyle 11-29)', () => {
    const OB = require('../lib/officialboard');
    const OG = require('../lib/officialgrid');
    const Database = require('better-sqlite3');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'official-grid-live-'));
    const db = new Database(path.join(dir, 'bench.sqlite'));
    try {
        db.exec(`CREATE TABLE runs (result_path TEXT, battery TEXT, task TEXT, prompt_level TEXT, status TEXT, wall_s REAL, timeout_s REAL, started_at TEXT,
            launch_command TEXT, model_path TEXT, n_ctx INTEGER, excluded INTEGER, build_info TEXT, runner TEXT, tokens_in INTEGER, tokens_out INTEGER, tool_calls INTEGER, indexed_at TEXT);
            CREATE TABLE queue_items (id INTEGER PRIMARY KEY, lane TEXT, position REAL, status TEXT, kind TEXT DEFAULT 'run', label TEXT, launch_cmd TEXT, env_json TEXT,
                tasks_json TEXT, started_at TEXT, result_dir TEXT, updated_at TEXT);`);
        const f = path.join(dir, 'official-board.json');
        fs.writeFileSync(f, JSON.stringify({ current: 'official-v1', sets: { 'official-v1': { status: 'current', problems: ['m', 'n@L3'], attempts: 3, cap_s: 7200 } },
            entries: [{ set: 'official-v1', id: 'p', label: 'p', row: 'local|m||hipfire:v0.4.8', fresh_prefix: 'official-v1-p-', filter: FILTER }] }));
        const B = 'official-v1-p-l2-pass1-m-1';
        // the first leg: stopped (stop-now), its row in the runs table
        db.prepare('INSERT INTO runs VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(`results/${B}/m.json`, B, 'm', 'L2', 'ABORTED', 3000, 28800, '2026-11-29T06:00:00Z',
            'x hipfire-b5fd621d3c y', '/m/hipfire/qwen3.8-27b.mq4-xts', 131072, 1, '', 'opencode', 1994380, 26877, 86, 'i1');
        // its continuation, running now, and a fresh leg of the L3 problem in setup (no transcript yet)
        const rd = path.join(dir, 'results', `${B}-cont`), rd2 = path.join(dir, 'results', 'official-v1-p-l3-pass1-n-1');
        fs.mkdirSync(path.join(rd, 'm', 'subagents'), { recursive: true }); fs.mkdirSync(path.join(rd2, 'n'), { recursive: true });
        const ln = (o) => `${JSON.stringify(o)}\n`;
        fs.writeFileSync(path.join(rd, 'm', 'verify.opencode.jsonl'), ln({ type: 'tool_use', sessionID: 's', part: { id: 'a', sessionID: 's', type: 'tool', state: { status: 'completed' } } })
            + ln({ type: 'step_finish', sessionID: 's', part: { id: 'b', sessionID: 's', type: 'step-finish', tokens: { input: 406, output: 364, cache: { write: 10, read: 8109 } } } }));
        fs.writeFileSync(path.join(rd, 'm', 'previous.opencode.jsonl'), ln({ type: 'step_finish', sessionID: 's', part: { id: 'old', sessionID: 's', type: 'step-finish', tokens: { input: 1e6, output: 1e5 } } }));
        const q = db.prepare('INSERT INTO queue_items (id, lane, position, status, kind, label, launch_cmd, env_json, tasks_json, started_at, result_dir, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)');
        q.run(1, 'gpu', 1, 'running', 'run', `${B}-cont`, 'x', JSON.stringify({ CODEBENCH_CONTINUE_FROM: `/r/results/${B}` }), '["m"]', '2026-11-29T07:00:00Z', rd, 'u1');
        q.run(2, 'cpu', 1, 'running', 'run', 'official-v1-p-l3-pass1-n-1', 'x', JSON.stringify({ CODEBENCH_PROMPT_LEVEL: 'L3' }), '["n"]', '2026-11-29T07:10:00Z', rd2, 'u2');
        const g = OG.buildGrid({ board: OB.load(f), db, cfg: OG.normaliseConfig({ set: 'official-v1', rows: [{ entry: 'p', model: 'M', arm: 'plain' }] }), readers: { readResult: () => null, members: () => null } });
        assert.deepEqual(g.rows[0].running.m.prior, { legs: 2, tokens_in: 1994380, tokens_out: 26877, tool_calls: 86 }, 'the earlier leg, as a finished chain sums it');
        const before = JSON.stringify(g);
        const taskDir = (run) => path.join(run.result_dir, run.task);
        const live = OG.liveGrid(g, { taskDir, cache: new Map() });
        assert.deepEqual(live.rows[0].running.m, { since: '2026-11-29T07:00:00Z', lane: 'gpu', dir: `${B}-cont`, legs: 2,
            tokens_in: 1994380 + 416, tokens_out: 26877 + 364, tool_calls: 87 }, 'the earlier leg + the live one; no paths or internals in the answer');
        assert.deepEqual(live.rows[0].running['n@L3'], { since: '2026-11-29T07:10:00Z', lane: 'cpu', dir: 'official-v1-p-l3-pass1-n-1' }, 'in setup: just running');
        assert.equal(JSON.stringify(g), before, 'the kept grid is never changed');
        assert.equal(OG.publicGrid(live).rows[0].running, undefined, 'the public grid never has running boxes');
        // the box grows as the leg goes on
        fs.appendFileSync(path.join(rd, 'm', 'verify.opencode.jsonl'), ln({ type: 'step_finish', sessionID: 's', part: { id: 'c', sessionID: 's', type: 'step-finish', tokens: { input: 4, output: 6 } } }));
        assert.equal(OG.liveGrid(g, { taskDir }).rows[0].running.m.tokens_out, 26877 + 370);
        assert.deepEqual(OG.priorLegs(db, B, 'm', OB.queueEnvs(db)), { legs: 1, tokens_in: null, tokens_out: null, tool_calls: null }, 'a first leg has none');
    } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('official grid file: rows by entry, once each, in order; nothing usable is no grid', () => {
    const OG = require('../lib/officialgrid');
    assert.equal(OG.normaliseConfig(null), null);
    assert.equal(OG.normaliseConfig({ rows: [] }), null);
    assert.equal(OG.normaliseConfig({ rows: [{ model: 'no entry' }] }), null);
    const c = OG.normaliseConfig({ set: 'official-v1', rows: [{ entry: 'a', model: 'A', arm: 'upgraded' }, { entry: 'a', model: 'dup' }, { entry: 'b', arm: 'sideways' }] });
    assert.deepEqual(c.rows.map((r) => [r.entry, r.model, r.arm]), [['a', 'A', 'upgraded'], ['b', 'b', null]]);
    assert.deepEqual(OG.entryIds(c), ['a', 'b']);
    assert.equal(OG.loadConfig(path.join(os.tmpdir(), 'no-such-official-grid.json')), null);
});

test('publicGrid: a whitelist -- no battery dirs, result files, lab labels, driver choice or catalog stamp; entries by place', () => {
    const OG = require('../lib/officialgrid');
    const g = { v: 1, title: 'T', note: 'N', generatedAt: 5, catalogAt: 9, set: { id: 's', attempts: 3, cap_s: 7200, problems: [{ id: 't1', task: 't1', level: 'L2', composite: null, extra: 1 }] },
        rows: [{ entry: 'inkling2mini-x', model: 'M', detail: 'D', arm: 'plain', armLabel: 'A', label: 'LAB LABEL', counted: 1, needed: 3, complete: false, passes: 1, credit: 1,
            problemsRun: 1, problemsPassed: 1, strength: { strength: 50 }, from: 'f', to: 't', secret: 'x',
            cells: { t1: [{ n: 1, status: 'pass', solved: true, credit: 1, bugs: null, wall_s: 9, tokens_in: 1, tokens_out: 2, tool_calls: 3, legs: 1, assertions: { passed: 1, total: 1 },
                started_at: 'z', fresh: true, at_cap: false, choice: 'single', dir: 'BATTERY-DIR', file: 'FILE', modelKey: 'k', more: 'y' }] } }] };
    const p = OG.publicGrid(g);
    const s = JSON.stringify(p);
    for (const bad of ['BATTERY-DIR', 'FILE', 'LAB LABEL', 'single', 'inkling2mini-x', 'catalogAt', 'secret', 'more', 'extra']) assert.ok(!s.includes(bad), bad);
    assert.equal(p.rows[0].entry, 'r1');
    assert.deepEqual(Object.keys(p.rows[0].cells.t1[0]).sort(), [...OG.PUBLIC_ATTEMPT].sort());
    assert.equal(p.rows[0].cells.t1[0].modelKey, 'k', 'the model page link stays');
});

// ---------------------------------------------------------------- the strengths (ui/shared/officialfit.js)
let uiDir = null;
async function ui(rel) {
    if (!uiDir) {
        uiDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-officialgrid-'));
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
const probs = (o) => Object.fromEntries(Object.entries(o).map(([k, [passes, attempts]]) => [k, { passes, attempts, fresh: 0 }]));
const entry = (id, row, problems) => ({ set: 'official-v1', id, label: id, row, needed: 12, counted: Object.values(problems).reduce((s, p) => s + p.attempts, 0),
    complete: Object.values(problems).every((p) => p.attempts >= 3), problems, score: 0, leveraged: 0, fresh: 0, atCap: 0, freshBatteries: [], speed: null });

test('gridStrengths: a complete entry reads exactly as its Leaderboard row (strength and shown range, refits included); a filling one is its own group at the fit\'s range', async () => {
    const { curatedBoard, CURATED_BOOT } = await ui('shared/curated.js');
    const F = await ui('shared/officialfit.js');
    assert.equal(F.GRID_WIDEN, 1, 'no widening: the Leaderboard\'s own range (2026-11-29)');
    const set = { status: 'current', problems: ALL, attempts: 3, cap_s: 7200, note: null };
    const A = model('local:qwen3.8-27b:q4-k-xl', 'Qwen3.8-27B', 'Q4_K_XL', [cfg({ t1: cell(1, 1), t2: cell(0, 1), t3: cell(0, 1), t4: cell(0, 1) })]);
    const B = model('local:other:q8', 'Other', 'Q8_0', [cfg({ t1: cell(1, 1), t2: cell(1, 1), t3: cell(1, 1), t4: cell(0, 1) })]);
    const done = entry('q27', 'local|Qwen3.8-27B|Q4_K_XL|llama.cpp:b11815', probs({ t1: [3, 3], t2: [1, 3], t3: [1, 3], t4: [0, 3] }));
    const filling = entry('q27-v13', `local|Qwen3.8-27B|Q4_K_XL~${SUF.slice(1)}|llama.cpp:b11815`, probs({ t1: [1, 1], t2: [1, 1] }));
    const empty = entry('q27-empty', 'local|Qwen3.8-27B|Q4_K_XL~x|llama.cpp:b11815', probs({ t1: [0, 0] }));
    const base = { models: [A, B], allTaskIds: ALL, diagnosticTaskIds: [], taskTotal: 4,
        officialBoard: { current: 'official-v1', sets: { 'official-v1': set }, entries: [done, filling, empty] } };
    const s0 = curatedBoard(base).rows.find((r) => r.kind === 'official').strength;
    // the Leaderboard's refits for the official row, spread wider than its posterior: its shown range takes them
    const draws = Array.from({ length: 40 }, (_, k) => Math.round((s0 - 30 + (60 * k) / 39) * 10));
    const boot = { v: CURATED_BOOT.VERSION, B: 40, rows: [{ key: 'official|q27', s0: s0 * 10, d: draws }] };
    for (const catalog of [base, { ...base, strengthBootstrap: { leaderboard: boot } }]) {
        const lb = curatedBoard(catalog).rows.find((r) => r.kind === 'official');
        assert.equal(lb.official.id, 'q27');
        for (const ids of [['q27'], ['q27', 'q27-v13', 'q27-empty', 'nope']]) {
            const g = F.gridStrengths(catalog, ids).q27;
            assert.deepEqual([g.strength, g.loW, g.hiW, g.source, g.rangeFrom], [lb.strength, lb.lo, lb.hi, 'leaderboard', lb.rangeFrom], `as on the Leaderboard (${ids.join(',')})`);
            assert.deepEqual([g.lo, g.hi], [lb.postLo, lb.postHi], 'and its posterior beside it');
        }
        if (catalog.strengthBootstrap) assert.ok(lb.rangeFrom.lo === 'refits' || lb.rangeFrom.hi === 'refits', 'the refits widened the Leaderboard row');
    }
    const s = F.gridStrengths(base, ['q27', 'q27-v13', 'q27-empty', 'nope']);
    assert.equal(s['q27-empty'], null, 'no attempt yet: no estimate');
    assert.equal(s.nope, null, 'not on the board');
    const f = s['q27-v13'];
    assert.ok(Number.isFinite(f.strength) && f.lo <= f.strength && f.strength <= f.hi, JSON.stringify(f));
    assert.deepEqual([f.widen, f.loW, f.hiW, f.source, f.rangeFrom], [1, f.lo, f.hi, 'fit', { lo: 'fit', hi: 'fit' }], 'a filling row: the fit\'s own range, as the Leaderboard shows a row without refits');
    assert.equal(f.n, 2, 'fitted on its own two problems');
    assert.deepEqual(F.widened(null), null);
    assert.deepEqual(F.widened({ strength: 90, lo: 0.8, hi: 0.98 }, 1.7).hiW, 100, 'the knob still widens, clamped');
});

test('gridFit: each set problem\'s points of the strength\'s 100, from the same fit as the strengths (Kyle 11-29: "what percent of the strength score they are worth")', async () => {
    const F = await ui('shared/officialfit.js');
    // the corpus has a fifth problem outside the set: the strength is over the whole corpus, so the set carries less than 100
    const CORPUS = [...ALL, 't5'];
    const A = model('local:qwen3.8-27b:q4-k-xl', 'Qwen3.8-27B', 'Q4_K_XL', [cfg({ t1: cell(1, 1), t2: cell(0, 1), t3: cell(0, 1), t4: cell(0, 1), t5: cell(1, 1) })]);
    const B = model('local:other:q8', 'Other', 'Q8_0', [cfg({ t1: cell(1, 1), t2: cell(1, 1), t3: cell(1, 1), t4: cell(0, 1), t5: cell(0, 1) })]);
    const filling = entry('q27-v13', `local|Qwen3.8-27B|Q4_K_XL~${SUF.slice(1)}|llama.cpp:b11815`, probs({ t1: [1, 1], t2: [1, 1] }));
    const board = (problems) => ({ current: 'official-v1', sets: { 'official-v1': { status: 'current', problems, attempts: 3, cap_s: 7200, note: null } }, entries: [filling] });
    const catalog = { models: [A, B], allTaskIds: CORPUS, diagnosticTaskIds: [], taskTotal: 5, officialBoard: board(ALL) };
    const fit = F.gridFit(catalog, ['q27-v13', 'nope']);
    assert.deepEqual(fit.strengths, F.gridStrengths(catalog, ['q27-v13', 'nope']), 'the strengths are gridStrengths\' own');
    assert.deepEqual(Object.keys(fit.points).sort(), ALL);
    assert.ok(Object.values(fit.points).every((x) => x > 0));
    const setSum = Object.values(fit.points).reduce((a, x) => a + x, 0);
    assert.ok(setSum > 0 && setSum < 100, `the set's share of the 100: ${setSum}`);
    // the set's list changes no group of the fit: the same fit names t5's points when the set lists it, and all five make 100
    const all = F.gridFit({ ...catalog, officialBoard: board(CORPUS) }, ['q27-v13']);
    for (const t of ALL) assert.equal(all.points[t], fit.points[t]);
    assert.equal(Math.round((setSum + all.points.t5) * 1e6) / 1e6, 100);
    assert.deepEqual(all.strengths['q27-v13'], fit.strengths['q27-v13']);
    assert.deepEqual(fit.held, []);
    // no grid entry with an attempt: no fit, no points
    assert.deepEqual(F.gridFit({ ...catalog, officialBoard: { ...board(ALL), entries: [] } }, ['x']), { strengths: { x: null }, points: null, held: [] });
});

// ---------------------------------------------------------------- the page (ui/official/grid.js)
test('the grid page: compact boxes, the strength with the Leaderboard\'s range and denominators, a panel that keeps the lab\'s fields in the lab', async () => {
    const G = await ui('official/grid.js');
    assert.deepEqual(['fmtWall', 'fmtTok'].map((f) => typeof G[f]), ['function', 'function']);
    assert.equal(G.fmtWall(42), '42s'); assert.equal(G.fmtWall(555.7), '9m'); assert.equal(G.fmtWall(3900), '1h05'); assert.equal(G.fmtWall(null), '—');
    // one decimal (Kyle 12-01: "the live token counts on the grids: they should have a decimal point value"), the finished boxes' the same
    for (const [n, says] of [[0, '0'], [845, '845'], [999, '999'], [999.6, '1.0K'], [1000, '1.0K'], [12345, '12.3K'], [43268, '43.3K'], [99950, '100.0K'], [740400, '740.4K'], [999949, '999.9K'], [999950, '1.0M'], [1.2e6, '1.2M'], [1.25e6, '1.3M'], [12345678, '12.3M'], [null, '—'], [undefined, '—'], ['x', '—'], ['12345', '12.3K']])
        assert.equal(G.fmtTok(n), says, String(n));
    assert.equal(G.resultText({ solved: true, status: 'pass', assertions: { passed: 1, total: 1 } }), '✓ 1/1');
    assert.equal(G.resultText({ solved: false, status: 'fail', bugs: { fixed: 5, of: 9 } }), '◐ 5/9');
    assert.equal(G.attemptKind({ solved: false, status: 'TIMEOUT' }), 'timeout');
    const strength = { strength: 52.6, lo: 27.7, hi: 79, loW: 27.7, hiW: 79, widen: 1, rangeFrom: { lo: 'fit', hi: 'fit' }, source: 'fit', n: 1 };
    const t = G.strengthText(strength, { problems: 46 });
    assert.equal(t.big, '52.6'); assert.equal(t.range, '28–79');
    assert.match(t.title, /95% range 28–79, as on the Leaderboard: both ends from the fit's own range/); assert.match(t.title, /1 problem of 46/);
    assert.match(t.title, /no Leaderboard row until complete/);
    assert.ok(!/widened|1\.7/.test(t.title), 'no widening');
    const t2 = G.strengthText({ strength: 60, lo: 50, hi: 70, loW: 44, hiW: 70, widen: 1, rangeFrom: { lo: 'refits', hi: 'fit' }, source: 'leaderboard', n: 46 }, { problems: 46 });
    assert.match(t2.title, /official row there/); assert.match(t2.title, /the low end from how far the row moves when the table is refitted/);
    const a = { n: 1, status: 'fail', solved: false, credit: 0, wall_s: 555.7, tokens_in: 43268, tokens_out: 41926, assertions: { passed: 0, total: 1 }, started_at: '2026-11-29T06:19:39Z',
        fresh: true, choice: 'single', dir: 'official-v1-battery', file: 'pw', modelKey: 'local:x' };
    const data = { set: { id: 'official-v1', attempts: 3, problems: [{ id: 'p<1>', task: 'p<1>', level: 'L2' }, { id: 'q@L3', task: 'q', level: 'L3' }] },
        rows: [{ entry: 'e', model: 'M <b>', arm: 'upgraded', armLabel: 'v1.3', detail: 'D', counted: 1, needed: 6, passes: 0, problemsRun: 1, strength, cells: { 'p<1>': [a] } }] };
    const html = G.gridHtml(data);
    // a running box: the lab's (row.running, with its start) and the public page's (the live API's batteries by prefix)
    const since = '2026-11-29T06:00:00Z', now = Date.parse(since) + 23 * 60000;
    const run = G.gridHtml({ ...data, rows: [{ ...data.rows[0], running: { 'q@L3': { since } } }] }, { now });
    assert.match(run, /og-runnow">running · 23 min</); assert.match(run, /data-pid="q@L3"/, 'a running box with no attempt yet is clickable');
    assert.deepEqual(G.liveRunningOf([{ prefixes: ['official-v1-x-'] }, { prefixes: ['official-v1-y-'] }],
        [{ dir: 'official-v1-x-l3-pass1-q-2026', task: 'q' }, { dir: 'official-v1-y-l2-pass1-p<1>-2026', task: 'p<1>' }, { dir: 'other-l3-q', task: 'q' }, { dir: 'official-v1-x-l2-zz', task: 'zz' }], data.set.problems),
        [{ 'q@L3': { since: null, live: true } }, { 'p<1>': { since: null, live: true } }]);
    // live tokens on a running box (Kyle 11-29): the finished box's format, from the lab's row.running or the live API's batteries
    const tok = { since, tokens_in: 1994796, tokens_out: 27241, tool_calls: 87, legs: 2 };
    const runTok = G.gridHtml({ ...data, rows: [{ ...data.rows[0], running: { 'q@L3': tok } }] }, { now });
    assert.match(runTok, /class="og-runnow"[^>]*>running · 23 min<br><span class="og-runtok">2\.0M\/27\.2K<\/span><\/div>/);
    assert.match(runTok, /tokens in \/ out so far, summed over its 2 legs/);
    assert.doesNotMatch(run, /og-runtok/, 'no numbers yet: the box as before');
    assert.deepEqual(G.liveRunningOf([{ prefixes: ['official-v1-x-'] }], [{ dir: 'official-v1-x-l3-pass1-q-2026', task: 'q', tokens_in: 5000, tokens_out: 700, tool_calls: 3, legs: 1, model: 'M' }],
        data.set.problems), [{ 'q@L3': { since: null, live: true, tokens_in: 5000, tokens_out: 700, tool_calls: 3, legs: 1 } }]);
    const rpTok = G.panelHtml(data.rows[0], data.set.problems[1], [], data.set, { running: tok, now });
    assert.match(rpTok, /<dt>tokens in \/ out<\/dt><dd>1,994,796 \/ 27,241 so far \(summed over its 2 legs\)<\/dd>/);
    assert.match(rpTok, /<dt>tool calls<\/dt><dd>87 so far \(summed over its 2 legs\)<\/dd>/);
    // what a column is worth (Kyle 11-29): its points of the strength's 100 under its name, one decimal; held 0%; unknown nothing
    const worth = { id: 'official-v1', attempts: 3, points: 33.47, problems: [{ id: 'a', task: 'a', level: 'L2', points: 2.0405 }, { id: 'b@L3', task: 'b', level: 'L3', points: 0, held: true },
        { id: 'c', task: 'c', level: 'L2', points: null }, { id: 'd', task: 'd', level: 'L2', points: 0.163 }] };
    const wh = G.gridHtml({ set: worth, rows: [] });
    assert.match(wh, /<span class="og-pts"><span>2\.0%<\/span><\/span>/); assert.match(wh, /<span class="og-pts"><span>0\.2%<\/span><\/span>/); assert.match(wh, /<span class="og-pts"><span>0%<\/span><\/span>/);
    assert.equal((wh.match(/og-pts/g) || []).length, 3, 'a problem the fit never saw shows no share');
    assert.match(G.headTitle(worth.problems[0], worth), /worth 2\.04 of the strength's 100 points \(6\.1% of the 33\.47 the set's 4 problems carry\)/);
    assert.match(G.headTitle(worth.problems[1], worth), /worth 0 points: held/);
    assert.match(G.worthNote(worth), /under each problem: its share of the strength score's 100 points.*the set's 4 problems carry 33\.5 of the 100.*fitted chance/);
    assert.equal(G.worthNote({ problems: [{ id: 'a' }] }), null, 'no fit: no note');
    // the live ranking's information per minute under the share; the legend says how the columns are ordered
    const ranked = { ...worth, order: 'info', problems: worth.problems.map((p, i) => ({ ...p, infoPerMin: [0.047866, 0.0042, null, 0.0403][i], infoRank: [1, 3, null, 2][i] })) };
    const rh = G.gridHtml({ set: ranked, rows: [] });
    assert.match(rh, /<span class="og-pts"><span>2\.0%<\/span><span class="og-ipm">0\.048\/min<\/span><\/span>/);
    assert.equal((rh.match(/og-ipm/g) || []).length, 3);
    assert.match(G.headTitle(ranked.problems[0], ranked), /information per minute 0\.0479 \(rank 1 of 4/);
    assert.match(G.orderNote(ranked), /most information per minute first \(live; re-sorts as results land\)/);
    assert.match(G.orderNote(worth), /in the order first completed/);
    assert.equal(G.runningText({ since: null }), 'running now');
    assert.equal(G.runningText({ since }, Date.parse(since) + 125 * 60000), 'running · 2h05');
    const comp = G.gridHtml({ set: { id: 's', attempts: 3, problems: [{ id: 'm', task: 'm', level: 'L2', composite: 9, firstDone: null }] }, rows: [] });
    assert.match(comp, /composite: 9 bugs in one session; the cell shows bugs fixed\/9/);
    const rp = G.panelHtml(data.rows[0], data.set.problems[1], [], data.set, { running: { since, lane: 'laptop-3060', dir: 'b' }, now, liveHref: '#live/b' });
    assert.match(rp, /running · 23 min/); assert.match(rp, /1 of 3, running now/); assert.match(rp, /follow it in Live/);
    assert.ok(!html.includes('M <b>') && html.includes('M &lt;b&gt;') && html.includes('p&lt;1&gt;') && !html.includes('p<1>'), 'escaped');
    assert.match(html, /pass 0\/1 · ran 1\/2 · 1\/6/, 'counts with denominators');
    assert.match(html, /28–79 <span class="og-dim">95%<\/span>/); assert.ok(!html.includes('widened'), 'the row says 95%, no widening');
    assert.match(html, /✗ 0\/1/); assert.match(html, /9m/); assert.match(html, /43\.3K\/41\.9K/);
    assert.match(html, /is-empty/, 'a box with no attempt yet');
    const lab = G.panelHtml(data.rows[0], data.set.problems[0], [a], data.set, { runHref: (x) => `#live/${x.dir}`, modelHref: (k) => `#m/${k}` });
    assert.match(lab, /driver chose/); assert.match(lab, /official-v1-battery/); assert.match(lab, /open this run in Live/);
    const pub = G.panelHtml(data.rows[0], data.set.problems[0], [{ ...a, choice: undefined, dir: undefined }], data.set, { publicSite: true, modelHref: (k) => `/results#results/${k}` });
    assert.ok(!/driver chose|battery|Live/.test(pub), 'the public panel: no driver choice, battery or Live link');
    assert.match(pub, /results#results\/local:x/);
    assert.match(pub, /0 of 1 hidden-test assertions passed/);
});

test('the grid page: a row\'s median and average times, each problem once, solved and tried (Kyle 11-29: "median and average solve times across the whole map")', async () => {
    const G = await ui('official/grid.js');
    const set = { id: 's', attempts: 3, problems: ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id, task: id, level: 'L2' })) };
    const at = (solved, wall_s, status = solved ? 'pass' : 'fail') => ({ n: 1, solved, status, wall_s });
    const r = { model: 'M', needed: 15, counted: 7, passes: 4, problemsRun: 4, cells: {
        a: [at(true, 60), at(true, 120), at(false, 600)],   // three attempts, one problem: 260 tried, 90 solved
        b: [at(true, 300)], c: [at(true, 1200)], d: [at(false, 7200, 'TIMEOUT'), at(false, null)],   // an attempt with no time is left out
        z: [at(true, 1)] } };                               // not in the set: never counted
    const t = G.rowTimes(r, set);
    assert.deepEqual(t.solved, { n: 3, median: 300, mean: 530 });
    assert.deepEqual(t.tried, { n: 4, median: 750, mean: 2240 });
    assert.deepEqual(G.rowTimes({ cells: {} }, set), { solved: null, tried: null });
    assert.equal(G.timesHtml({ cells: {} }, set), '', 'nothing before the first attempt');
    const html = G.rowHeaderHtml(r, set);
    assert.match(html, /<span>solved 3<\/span><span><b>5m<\/b> med<\/span><span><b>9m<\/b> avg<\/span>/);
    assert.match(html, /<span>tried 4<\/span><span><b>13m<\/b> med<\/span><span><b>37m<\/b> avg<\/span>/);
    assert.match(html, /1 of the set(&#39;|')s 5 problems have no counted attempt here yet/);
    assert.match(G.timesHtml({ cells: { a: [at(false, 60)] } }, set), /<span>solved 0<\/span><span><b>—<\/b> med/, 'tried, none solved yet');
});

test('the grid page: the strength score\'s colour is one fixed scale, orange to lime; no estimate, no colour', async () => {
    const G = await ui('official/grid.js');
    assert.deepEqual([0, 30, 55, 80, 100].map(G.strengthHue), [18, 18, 51, 84, 84]);
    assert.deepEqual([G.strengthHue(null), G.strengthHue(undefined), G.strengthHue('x')], [null, null, null]);
    const set = { id: 's', attempts: 3, problems: [{ id: 'a', task: 'a', level: 'L2' }] };
    assert.match(G.rowHeaderHtml({ model: 'M', cells: {}, strength: { strength: 55, loW: 40, hiW: 70, n: 1 } }, set), /<b class="og-hue" style="--og-h:51;--og-ef:#ffd900;--og-ei:#000000">55\.0<\/b>/);
    assert.match(G.rowHeaderHtml({ model: 'M', cells: {}, strength: null }, set), /<b>—<\/b>/);
});

test('the grid page: a column\'s median, fastest and slowest solve over the rows, each row once in the median (Kyle 11-29: "median/min/max solve times in the column card")', async () => {
    const G = await ui('official/grid.js');
    const at = (solved, wall_s) => ({ n: 1, solved, status: solved ? 'pass' : 'fail', wall_s });
    const rows = [{ model: 'A <x>', arm: 'plain', cells: { a: [at(true, 60), at(true, 180), at(false, 9000)] } },
        { model: 'B', arm: 'upgraded', cells: { a: [at(true, 600)] } }, { model: 'C', cells: { a: [at(true, 3900)], b: [at(false, 240)] } },
        { model: 'D', cells: {} }, { model: 'E', error: 'no board entry' }];
    const t = G.colTimes(rows, 'a');
    assert.deepEqual(t.solved, { n: 3, median: 600, min: { s: 60, row: 'A <x> (plain)' }, max: { s: 3900, row: 'C' } });
    assert.deepEqual([t.tried.n, t.tried.median, t.tried.max], [3, 3080, { s: 9000, row: 'A <x> (plain)' }]);
    assert.deepEqual(G.colTimes(rows, 'zz'), { solved: null, tried: null });
    const html = G.gridHtml({ set: { id: 's', attempts: 3, problems: ['a', 'b', 'zz'].map((id) => ({ id, task: id, level: 'L2' })) }, rows });
    assert.equal((html.match(/class="og-ct"/g) || []).length, 2, 'nothing under a problem no row has tried');
    assert.match(html, /<i>med<\/i> <b>10m<\/b><\/span><span><i>min<\/i> <b>1m<\/b><\/span><span><i>max<\/i> <b>1h05<\/b>/);
    assert.match(html, /solved by 3 of the 3 rows that tried it: median 10m \(each row once\), fastest 1m on A &lt;x&gt; \(plain\), slowest 1h05 on C\./);
    assert.match(html, /Not solved by any of the 1 row that tried it\. All tries/); assert.match(html, /<i>med<\/i> <b>—<\/b>/);
    assert.ok(!html.includes('A <x>'), 'escaped');
});

test('the grid page: a row\'s (i) holds its setup and every detail; the row itself no longer shows the gray text (Kyle 11-29)', async () => {
    const G = await ui('official/grid.js');
    const set = { id: 's', attempts: 3, problems: ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => ({ id, task: id, level: 'L2' })) };
    const at = (solved, wall_s, fresh = true) => ({ n: 1, solved, status: solved ? 'pass' : 'fail', wall_s, fresh, modelKey: 'local:x' });
    const r = { entry: 'the-entry', label: 'LAB LABEL', model: 'M <b>', arm: 'upgraded', armLabel: 'v1.3 + 4.3-2', detail: 'Avalon 3f0b124e1 <fork>, 262K context, KV q8_0', counted: 5, needed: 18, passes: 4,
        problemsRun: 5, problemsPassed: 4, from: '2026-11-20T00:00:00Z', to: '2026-11-29T00:00:00Z', prefixes: ['official-v1-x-'], running: { f: { since: null } },
        strength: { strength: 74.8, loW: 63, hiW: 86, n: 5 }, cells: { a: [at(true, 100)], b: [at(true, 200)], c: [at(true, 400)], d: [at(false, 800)], e: [at(true, 1600, false)] } };
    const head = G.rowHeaderHtml(r, set, 3);
    assert.ok(!head.includes('Avalon 3f0b'), 'the setup is not in the row');
    assert.match(head, /<button type="button" class="og-i" data-info="3" aria-label="details of M &lt;b&gt;" aria-expanded="false">i<\/button>/);
    const items = Object.fromEntries(G.infoItems(r, set, { rows: [r] }));
    assert.equal(items.setup, r.detail); assert.equal(items.arm, 'upgraded: v1.3 + 4.3-2');
    assert.equal(items.strength, '74.8 of 100 (95% range 63–86)');
    assert.equal(items.attempts, '5 of 18 counted, 4 passed'); assert.equal(items.problems, '5 of 6 run, 4 solved');
    assert.match(items['time, solved'], /^median 5m, average 10m \(4 problems\)$/);
    assert.match(items['time, whole set'], /1 of 6 problems estimated/);
    assert.match(items['counted as'], /^4 fresh, 1 leveraged/); assert.equal(items['running now'], 'f');
    assert.equal(items['board entry'], 'LAB LABEL (the-entry)'); assert.equal(items.batteries, 'official-v1-x-…');
    const pub = Object.fromEntries(G.infoItems(r, set, { rows: [r], publicSite: true }));
    for (const k of ['board entry', 'batteries', 'running now']) assert.equal(pub[k], undefined, `${k} stays in the lab`);
    const html = G.infoHtml(r, set, { rows: [r], modelHref: (k) => `#results/${k}` });
    assert.match(html, /<h3>M &lt;b&gt; <span class="og-arm is-up">upgraded<\/span><\/h3>/);
    assert.equal(Object.fromEntries(G.infoItems({ ...r, armLabel: 'upgraded: v1.3' }, set)).arm, 'upgraded: v1.3', 'the arm is said once'); assert.ok(html.includes('&lt;fork&gt;') && !html.includes('<fork>'), 'escaped'); assert.match(html, /href="#results\/local:x"/);
    const bare = Object.fromEntries(G.infoItems({ model: 'N', error: 'no board entry n' }, set));
    assert.deepEqual(bare, { error: 'no board entry n' });
});

test('the grid page: whole-set times -- a row that ran only the quick problems is not timed as if the rest were as quick', async () => {
    const G = await ui('official/grid.js');
    const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
    const set = { id: 's', attempts: 3, problems: ids.map((id) => ({ id, task: id, level: 'L2' })) };
    const cell = (s) => [{ solved: true, status: 'pass', wall_s: s }];
    const base = { a: 60, b: 60, c: 60, d: 60, e: 60, f: 600, g: 600, h: 600 };
    const full = { cells: Object.fromEntries(ids.map((id) => [id, cell(base[id])])) };
    const quick = { cells: Object.fromEntries(['a', 'b', 'c', 'd', 'e'].map((id) => [id, cell(2 * base[id])])) };   // half the speed, the quick five
    const w = G.wholeSetTimes(quick, set, [full, quick]);
    assert.equal(w.estimated, 3); assert.equal(Math.round(w.median), 120); assert.equal(Math.round(w.mean), 525, '5 x 120 + 3 x 1200, over 8');
    assert.equal(G.rowTimes(quick, set).tried.mean, 120, 'its own average says nothing of the other three');
    assert.equal(G.wholeSetTimes(full, set, [full, quick]).estimated, 0);
    assert.equal(G.wholeSetTimes({ cells: { a: cell(60) } }, set, [full]), null, 'too few problems to estimate from');
});

// ---- the comparison rows (Kyle 11-29: "a toggle, off by default, to inject non-local rows into this for comparison")
function cloudFixture() {
    const Database = require('better-sqlite3');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'official-grid-cmp-'));
    const db = new Database(path.join(dir, 'bench.sqlite'));
    db.exec(`CREATE TABLE runs (result_path TEXT, battery TEXT, task TEXT, prompt_level TEXT, status TEXT, wall_s REAL, timeout_s REAL, started_at TEXT,
        launch_command TEXT, model_path TEXT, n_ctx INTEGER, excluded INTEGER, build_info TEXT, runner TEXT, runner_model TEXT, runner_version TEXT, effort TEXT, scaffold TEXT, indexed_at TEXT);
        CREATE TABLE queue_items (label TEXT, launch_cmd TEXT, env_json TEXT);`);
    const ins = db.prepare('INSERT INTO runs (result_path, battery, task, prompt_level, status, wall_s, timeout_s, started_at, excluded, runner, runner_model, runner_version, effort, scaffold) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
    const run = (bat, task, effort, o = {}) => ins.run(`results/${bat}/${task}.json`, bat, task, o.lvl || 'L2', o.status || 'pass', o.wall ?? 100, o.timeout ?? 7200, o.at || '2026-11-01T00:00:00Z', o.excluded || 0,
        o.runner || 'claude', 'claude-x', o.v || '2.1', effort, o.scaffold || 'solo');
    const f = path.join(dir, 'official-board.json');
    fs.writeFileSync(f, JSON.stringify({ current: 'official-v1', sets: { 'official-v1': { status: 'current', problems: ['a', 'b', 'c@L3'], attempts: 3, cap_s: 7200 } },
        entries: [{ set: 'official-v1', id: 'p', label: 'p', row: 'local|m||hipfire:v0.4.8', fresh_prefix: 'official-v1-p-', filter: FILTER }] }));
    const m = (key, dirs, o = {}) => ({ key, provider: 'cloud', family: 'Claude X', efforts: [], batteries: dirs.map((d) => ({ dir: d })), configs: [{ runner: 'claude', runnerModel: 'claude-x', tasks: { a: {} } }], ...o });
    return { dir, db, run, f, m };
}

test('compare rows: one per cloud model x effort by its own batteries (a medium row never counts a high run), the board\'s rules, a floor; local and advisor models left out', () => {
    const OB = require('../lib/officialboard');
    const OG = require('../lib/officialgrid');
    const { dir, db, run, f, m } = cloudFixture();
    try {
        run('x_med-1', 'a', 'medium', { v: '2.1 (Claude Code)' }); run('x_med-1', 'b', 'medium', { status: 'fail', wall: 900, v: '2.2', at: '2026-11-02T00:00:00Z' });
        run('x_med-2', 'a', 'medium', { status: 'TIMEOUT', wall: 7200, at: '2026-11-03T00:00:00Z' });
        run('x_med-2', 'c', 'medium', { lvl: 'L3+docs', at: '2026-11-03T00:00:00Z' });               // the offline docs: the same row
        run('x_med-2', 'b', 'medium', { lvl: 'L2+careful-tone', at: '2026-11-03T00:00:00Z' });       // a prompt study: never
        run('x_med-2', 'b', 'medium', { timeout: 3600, at: '2026-11-03T00:00:00Z' });                // a shorter cap: never
        run('xAmed-1', 'b', 'medium');                                                               // "_" is no wildcard
        run('x-high', 'a', 'high'); run('x-high', 'b', 'high'); run('x-high', 'c', 'high', { lvl: 'L3' });
        run('x-adv', 'a', 'medium', { scaffold: 'solo+advisor:y' }); run('x-adv', 'b', 'medium', { scaffold: 'solo+advisor:y' });
        run('x-low', 'a', 'low');
        const catalog = { models: [m('cloud:v:x@medium/solo', ['x_med-1', 'x_med-2']), m('cloud:v:x@high/solo', ['x-high']), m('cloud:v:x@low/solo', ['x-low']),
            m('cloud:v:x@medium/solo+advisor:y', ['x-adv']), m('cloud:v:x@none', []), { key: 'local:z', provider: 'local', batteries: [{ dir: 'x-high' }], configs: [{ runner: 'claude' }] }] };
        assert.deepEqual(OG.compareModels(catalog).map((x) => [x.key, x.effort]), [['cloud:v:x@medium/solo', 'medium'], ['cloud:v:x@high/solo', 'high'], ['cloud:v:x@low/solo', 'low']]);
        const board = OB.load(f), cfg = OG.normaliseConfig({ set: 'official-v1', rows: [{ entry: 'p', model: 'M', arm: 'plain' }] });
        let asked = null;
        const g = OG.buildCompare({ board, db, cfg, readers: { readResult: () => null, members: () => null }, catalog, min: 2, now: 1,
            fit: (x) => { asked = x; return { 'cloud:v:x@high/solo': { strength: 80, loW: 60, hiW: 90, source: 'fit' }, 'cloud:v:x@medium/solo': { strength: 50 } }; } });
        assert.deepEqual([g.set, g.min, g.hidden, g.rows.map((r) => r.entry)], ['official-v1', 2, 1, ['cloud:v:x@high/solo', 'cloud:v:x@medium/solo']], 'strongest first; the low row is under the floor');
        const [hi, med] = g.rows;
        assert.deepEqual([med.model, med.effort, med.compare, med.arm, med.needed, med.counted, med.passes, med.problemsRun, med.problemsPassed], ['Claude X', 'medium', true, null, null, 4, 2, 3, 2]);
        assert.deepEqual(med.cells.a.map((x) => [x.dir, x.status]), [['x_med-1', 'pass'], ['x_med-2', 'TIMEOUT']]);
        assert.deepEqual(med.cells.b.map((x) => [x.dir, x.status]), [['x_med-1', 'fail']]);
        assert.deepEqual(hi.cells.a.map((x) => x.dir), ['x-high']);
        assert.equal(med.detail, 'cloud, through Claude Code 2.1 to 2.2 (2 versions), model id claude-x, medium effort, stock prompt');
        assert.deepEqual(hi.strength, { strength: 80, loW: 60, hiW: 90, source: 'compare' });
        assert.deepEqual(asked.map((x) => [x.id, x.modelKey, x.problems.a.attempts]).sort(), [['cloud:v:x@high/solo', 'cloud:v:x@high/solo', 1], ['cloud:v:x@medium/solo', 'cloud:v:x@medium/solo', 2]]);
        // the grid itself never carries them
        assert.ok(!JSON.stringify(OG.buildGrid({ board, db, cfg, readers: { readResult: () => null, members: () => null }, catalog })).includes('x-high'));
        // a board entry's filter cannot name batteries: the file's field is dropped
        fs.writeFileSync(f, JSON.stringify({ current: 's', sets: { s: { problems: ['a'] } }, entries: [{ set: 's', id: 'q', row: 'local|m', filter: { model_path_like: ['%'], batteries: ['x-high'] } }] }));
        assert.equal(OB.load(f).entries[0].filter.batteries, undefined);
    } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the grid page: off, the comparison rows change nothing; on, they sit under the grid\'s own with a note', async () => {
    const G = await ui('official/grid.js');
    const at = (solved, wall_s) => ({ n: 1, solved, status: solved ? 'pass' : 'fail', wall_s, modelKey: 'cloud:v:x@high' });
    const data = { set: { id: 's', attempts: 3, problems: [{ id: 'a', task: 'a', level: 'L2' }] }, rows: [{ entry: 'e', model: 'Local', arm: 'plain', counted: 1, needed: 3, passes: 1, problemsRun: 1, cells: { a: [at(true, 600)] } }] };
    const cmp = { min: 10, hidden: 3, rows: [{ entry: 'cloud:v:x@high', compare: true, model: 'Claude <X>', effort: 'high', detail: 'cloud, through claude', counted: 1, needed: null, passes: 1, problemsRun: 1, modelKey: 'cloud:v:x@high',
        cells: { a: [at(true, 60)] }, strength: { strength: 80, loW: 60, hiW: 90, source: 'compare', n: 1 } }] };
    assert.equal(G.withCompare(data, null), data); assert.equal(G.withCompare(data, { rows: [] }), data, 'nothing to add: the same grid');
    const before = G.gridHtml(data);
    const on = G.withCompare(data, cmp);
    assert.deepEqual(on.rows.map((r) => r.model), ['Local', 'Claude <X>']); assert.equal(data.rows.length, 1, 'a copy');
    const html = G.gridHtml(on);
    assert.equal(G.gridHtml(data), before);
    assert.match(html, /<tr class="og-sep"><th colspan="2"><span>Non-local, for comparison: 1 cloud row \(a model at one effort\) with at least 10 of the set&#39;s 1 problems; 3 more with fewer are not shown\. Not official runs\.<\/span>/);
    assert.equal((html.match(/og-sep/g) || []).length, 1); assert.match(html, /<tr class="og-cmp/); assert.match(html, /data-info="1"/); assert.match(html, /data-row="1"/);
    assert.match(html, /is-cloud" title="[^"]*">cloud · high</); assert.ok(html.includes('Claude &lt;X&gt;') && !html.includes('Claude <X>'));
    assert.match(html, /pass 1\/1 · ran 1\/1<\/div>/, 'no attempts needed: it is not an official run');
    assert.match(html, /from this row&#39;s boxes here alone/);
    assert.match(html, /<i>min<\/i> <b>1m<\/b>/, 'the column times count the rows shown'); assert.match(before, /<i>min<\/i> <b>10m<\/b>/);
    const items = Object.fromEntries(G.infoItems(on.rows[1], data.set, { rows: data.rows }));
    assert.equal(items.attempts, '1 counted, 1 passed'); assert.match(items['counted as'], /^not official runs/); assert.equal(items.setup, 'cloud, through claude');
    const panel = G.panelHtml(on.rows[1], data.set.problems[0], on.rows[1].cells.a, data.set);
    assert.match(panel, /<h3>Claude &lt;X&gt; <span class="og-arm is-cloud">cloud · high<\/span><\/h3>/); assert.match(panel, /a cloud model&#39;s run, for comparison/);
    assert.equal(G.compareNote({ rows: [], min: 10 }, data.set), 'Non-local: no cloud model has at least 10 of the set\'s 1 problems.');
});
