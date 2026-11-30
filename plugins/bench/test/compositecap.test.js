'use strict';
// COMPOSITE CAP + A CLOUD OFFICIAL ENTRY (2026-11-25).
// Kyle 11-25: "I think the 2 hour cap on composites is a mistake. Let's just raise the cap and remove results that failed
// because of cap there. That cap is more of a sanity-check, not a hard limit. I'm more interested in whether they can pass,
// then looking at how long they took, not grading based on the time limit."
//   - the official board: a composite attempt counts by its own result (bugs fixed), whatever its wall time; a single-bug
//     problem past 2 h under a longer cap is still a fail at 2 h; a composite TIMEOUT at the new 8 h cap counts its cases
//     (at most bugs - 1). Old-cap composite TIMEOUTs are CAP_TOO_LOW in the results (harness/status.py) and never reach it.
//   - the floor's composite items: 8 h by default.
// Kyle 11-25: "let's have some gemini runs with one of its newer models ... on the benchmark":
//   - an official entry for a cloud CLI runner (agy) names its runner + model id instead of weights;
//   - the queue accepts runner agy (item 1923 had to be inserted by SQL);
//   - lib/models.js files gemini-4-carbon-high as Gemini 4 Carbon, effort high;
//   - the Leaderboard row of a cloud entry shows the entry's effort.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

async function ui(rel) {
    const uiDir = fs.mkdtempSync(path.join(os.tmpdir(), 'compositecap-ui-'));
    fs.writeFileSync(path.join(uiDir, 'package.json'), '{"type":"module"}');
    require('./uicopy')(path.join(uiDir, 'ui'), { recursive: true, filter: (s) => !/\.bak/.test(s) });
    return import(path.join(uiDir, rel));
}

// ---------------------------------------------------------------- fixtures (lib/officialboard.js)
function boardFile(dir, { problems = ['multi9', 't1'], entry = null } = {}) {
    const f = path.join(dir, 'official-board.json');
    fs.writeFileSync(f, JSON.stringify({ current: 'official-v1',
        sets: { 'official-v1': { status: 'current', problems, attempts: 3, cap_s: 7200 } },
        entries: [entry || { set: 'official-v1', id: 'fn', label: 'FN', row: 'local|FN|IQ3|strata:1', fresh_prefix: 'official-v1-fn-',
            filter: { model_path_like: ['%FN-IQ3%'], n_ctx: 262144, kv: null, engine: null } }] }));
    return f;
}
function fixtureDb(dir) {
    const Database = require('better-sqlite3');
    const db = new Database(path.join(dir, 'bench.sqlite'));
    db.exec(`CREATE TABLE runs (result_path TEXT, battery TEXT, task TEXT, prompt_level TEXT, status TEXT, wall_s REAL, timeout_s REAL, started_at TEXT,
        launch_command TEXT, model_path TEXT, n_ctx INTEGER, excluded INTEGER, build_info TEXT, runner TEXT, runner_model TEXT);
        CREATE TABLE requests (completed_at TEXT, model_path TEXT, prompt_tokens INTEGER, depth_end INTEGER, gen_tokens INTEGER, prefill_tps REAL, gen_tps REAL, aborted INTEGER);
        CREATE TABLE queue_items (label TEXT, launch_cmd TEXT, env_json TEXT);`);
    const ins = db.prepare('INSERT INTO runs VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
    const results = new Map();
    let n = 0;
    const run = (bat, task, status, at, { wall = 3000, cap = 7200, data = null, runner = 'opencode', runnerModel = 'llama-local/local-262k',
        modelPath = '/m/FN-IQ3.gguf', nctx = 262144, level = 'L2', excluded = 0 } = {}) => {
        const rp = `results/${bat}/${task}-${n++}.json`;
        ins.run(rp, bat, task, level, status, wall, cap, at, modelPath ? 'strata --config x.json' : null, modelPath, modelPath ? nctx : null, excluded,
            modelPath ? 'Strata 1' : null, runner, runnerModel);
        if (data) results.set(rp, data);
        return rp;
    };
    return { db, run, results };
}
const MEMBERS9 = Array.from({ length: 9 }, (_, i) => [`bug${i}`, [`t/b${i}.test.js`]]);
const caseData = (fixedN) => ({ task: 'multi9', score: { fail_to_pass: { cases: MEMBERS9.map(([, [f]], i) => ({ name: `${f} > works`, status: i < fixedN ? 'pass' : 'fail' })) } } });
const readersFor = (results) => ({ readResult: (rp) => results.get(rp) || null, members: (t) => (t === 'multi9' ? MEMBERS9 : null) });

test('official board: a composite attempt past 2 h under a longer cap counts by its own result; a single-bug one is still a fail at 2 h', () => {
    const OB = require('../lib/officialboard');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'compositecap-'));
    const { db, run, results } = fixtureDb(dir);
    try {
        run('ref-a', 'multi9', 'fail', '2026-10-01T00:00:00Z', { wall: 9000, cap: 10800, data: caseData(7) });     // 2.5 h under 3 h: 7/9
        run('ref-b', 'multi9', 'pass', '2026-10-02T00:00:00Z', { wall: 20000, cap: 28800, data: caseData(9) });    // 5.6 h under 8 h: a pass
        run('ref-c', 'multi9', 'TIMEOUT', '2026-10-03T00:00:00Z', { wall: 28800, cap: 28800, data: caseData(9) }); // at the 8 h cap: its cases, at most 8/9
        run('ref-a', 't1', 'pass', '2026-10-01T00:00:00Z', { wall: 9000, cap: 10800 });                            // single-bug, 2.5 h under 3 h: a fail at 2 h
        run('ref-b', 't1', 'pass', '2026-10-02T00:00:00Z', { wall: 6000, cap: 10800 });                            // finished inside 2 h: its status
        const e = OB.compute(OB.load(boardFile(dir)), db, readersFor(results)).entries[0];
        assert.equal(e.error, undefined, String(e.error));
        assert.deepEqual(e.problems.multi9, { attempts: 3, passes: 1, fresh: 0, credit: 7 / 9 + 1 + 8 / 9, bugs: { fixed: 24, of: 27, runs: [[7, 9], [9, 9], [8, 9]], byStatus: 0 },
            // by position (2026-11-29): 7/9 by its cases, a pass is every bug, a non-pass showing all nine is 8/9 of each (which one it missed is not known)
            bugItems: { n: 3, fixed: [...Array(7).fill(1 + 1 + 8 / 9), ...Array(2).fill(1 + 8 / 9)] } });
        assert.deepEqual(e.problems.t1, { attempts: 2, passes: 1, fresh: 0 });
        assert.equal(e.atCap, 1, 'only the single-bug attempt is judged at the 2 h cap');
        assert.ok(Math.abs(e.score - (24 / 9 + 1) / 6) < 1e-12, `score ${e.score}`);
    } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('official board: an old-cap composite TIMEOUT re-stamped CAP_TOO_LOW (excluded) is no attempt; the next run takes its slot', () => {
    const OB = require('../lib/officialboard');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'compositecap-'));
    const { db, run, results } = fixtureDb(dir);
    try {
        run('ref-a', 'multi9', 'CAP_TOO_LOW', '2026-10-01T00:00:00Z', { wall: 7347, cap: 7200, data: caseData(7), excluded: 1 });
        run('ref-b', 'multi9', 'fail', '2026-10-02T00:00:00Z', { data: caseData(5) });
        const e = OB.compute(OB.load(boardFile(dir, { problems: ['multi9'] })), db, readersFor(results)).entries[0];
        assert.deepEqual(e.problems.multi9.bugs, { fixed: 5, of: 9, runs: [[5, 9]], byStatus: 0 });
    } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

const CLOUD_ENTRY = { set: 'official-v1', id: 'gemini4-carbon-high', label: 'Gemini 4 Carbon (High)', row: 'cloud|Gemini 4 Carbon|effort:high',
    fresh_prefix: 'official-v1-agy-gemini4-carbon-high-', filter: { runner: 'agy', runner_model_like: ['gemini-4-carbon-high'] } };

test('official board: a cloud entry (runner + runner model, no weights) counts its own plain runs only, with no speed', () => {
    const OB = require('../lib/officialboard');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'compositecap-cloud-'));
    const { db, run, results } = fixtureDb(dir);
    try {
        const cloud = { runner: 'agy', runnerModel: 'gemini-4-carbon-high', modelPath: null };
        run('official-v1-agy-gemini4-carbon-high-l2-pass1', 't1', 'pass', '2026-11-26T00:00:00Z', cloud);
        run('official-v1-agy-gemini4-carbon-high-l2-pass2', 't1', 'fail', '2026-11-27T00:00:00Z', cloud);
        run('agy-gemini4-carbon-medium', 't1', 'pass', '2026-11-25T00:00:00Z', { ...cloud, runnerModel: 'gemini-4-carbon-medium' });   // another effort
        run('claude-x', 't1', 'pass', '2026-11-25T00:00:00Z', { runner: 'claude', runnerModel: 'gemini-4-carbon-high', modelPath: null });   // another runner
        run('official-v1-agy-gemini4-carbon-high-l2-pass1', 'multi9', 'pass', '2026-11-26T01:00:00Z', { ...cloud, wall: 20000, cap: 28800, data: caseData(9) });
        const b = OB.load(boardFile(dir, { entry: CLOUD_ENTRY }));
        assert.equal(b.entries.length, 1, 'normalise keeps a cloud entry that names its runner and model');
        assert.deepEqual(b.entries[0].filter.runner_model_like, ['gemini-4-carbon-high']);
        const e = OB.compute(b, db, readersFor(results)).entries[0];
        assert.equal(e.error, undefined, String(e.error));
        assert.deepEqual(e.problems.t1, { attempts: 2, passes: 1, fresh: 2 });
        assert.deepEqual(e.problems.multi9.bugs, { fixed: 9, of: 9, runs: [[9, 9]], byStatus: 0 });
        assert.equal(e.counted, 3);
        assert.equal(e.speed, null);
        // an entry with neither weights nor runner + model is still dropped
        const bad = OB.load(boardFile(dir, { entry: { ...CLOUD_ENTRY, filter: { runner: 'agy' } } }));
        assert.equal(bad.entries.length, 0, 'an entry naming no weights and no runner model is dropped');
    } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('official board: a local entry still counts only opencode runs (an agy run of the same weights filter never counts)', () => {
    const OB = require('../lib/officialboard');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'compositecap-local-'));
    const { db, run, results } = fixtureDb(dir);
    try {
        run('ref-a', 't1', 'pass', '2026-10-01T00:00:00Z');
        run('ref-b', 't1', 'pass', '2026-10-02T00:00:00Z', { runner: 'agy' });
        const e = OB.compute(OB.load(boardFile(dir, { problems: ['t1'] })), db, readersFor(results)).entries[0];
        assert.deepEqual(e.problems.t1, { attempts: 1, passes: 1, fresh: 0 });
    } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------- the Leaderboard row of a cloud entry
const cell = (passes, attempts) => ({ status: passes ? 'pass' : 'fail', solved: passes > 0, excluded: false, attempts, passes, credit: passes / attempts, ran_at: 1790000000000 });
const ccfg = (effort, tasks) => ({ key: `cfg-${effort}`, effort, facets: { harness: { runner: 'agy', effort, prompt_level: 'L2', harness_mode: 'agentic', timeout_s: 7200 } },
    runner: 'agy', prompt_level: 'L2', harness_mode: 'agentic', timeout_s: 7200, dirs: ['b'], agg: { attempted: Object.keys(tasks).length, scored: Object.keys(tasks).length }, tasks });
test('Leaderboard: a cloud official entry ("cloud|<model>|effort:high") names its effort; it picks the row once a full pass is in, not before (Kyle 11-30)', async () => {
    const C = await ui('ui/shared/curated.js');
    const t = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`t${i + 1}`, cell(1, 1)]));
    const models = [
        { key: 'cloud:google:gemini-4-carbon@medium', display: 'Gemini 4 Carbon', family: 'Gemini 4 Carbon', quant: null, provider: 'cloud', efforts: ['medium'],
          counts: { qualityTasks: 1, requests: 0 }, quality: {}, configs: [ccfg('medium', t(4))], speedConfigs: [] },
        { key: 'cloud:google:gemini-4-carbon@high', display: 'Gemini 4 Carbon', family: 'Gemini 4 Carbon', quant: null, provider: 'cloud', efforts: ['high'],
          counts: { qualityTasks: 1, requests: 0 }, quality: {}, configs: [ccfg('high', t(2))], speedConfigs: [] },
    ];
    const mk = (problems) => ({ models, allTaskIds: ['t1', 't2', 't3', 't4'], diagnosticTaskIds: [], taskTotal: 4,
        officialBoard: { current: 'official-v1', sets: { 'official-v1': { status: 'current', problems: ['t1', 't2', 't3', 't4'], attempts: 3, cap_s: 7200 } },
            entries: [{ set: 'official-v1', id: 'gemini4-carbon-high', label: 'Gemini 4 Carbon (High)', row: 'cloud|Gemini 4 Carbon|effort:high',
                needed: 12, counted: Object.values(problems).reduce((n, p) => n + p.attempts, 0), complete: false, problems, score: 2 / 12, leveraged: 0, fresh: 2, atCap: 0, from: null, to: null, predates: null, freshBatteries: [], speed: null }] } });
    const started = C.curatedPrepare(mk({ t1: { attempts: 1, passes: 1 }, t2: { attempts: 1, passes: 1 }, t3: { attempts: 0, passes: 0 }, t4: { attempts: 0, passes: 0 } }));
    C.curatedPick(started);
    const r1 = started.rows.get('cloud|Gemini 4 Carbon');
    assert.ok(r1, 'one row for the model');
    assert.equal(r1.entry.id, 'gemini4-carbon-high', 'named as in progress');
    assert.equal(r1.pick.kind, 'preliminary');
    assert.equal(r1.chosen.x.effort, 'medium', 'half a pass picks nothing: the strongest config with evidence');
    const pass1 = C.curatedPrepare(mk({ t1: { attempts: 1, passes: 1 }, t2: { attempts: 1, passes: 1 }, t3: { attempts: 1, passes: 0 }, t4: { attempts: 1, passes: 1 } }));
    C.curatedPick(pass1);
    const r2 = pass1.rows.get('cloud|Gemini 4 Carbon');
    assert.equal(r2.pick.kind, 'official');
    assert.equal(r2.chosen.x.effort, 'high', 'its own effort\'s runs');
});

test('Leaderboard: a cloud official entry with no runs yet makes a cloud row (not a local one)', async () => {
    const C = await ui('ui/shared/curated.js');
    const catalog = { models: [], allTaskIds: ['t1'], diagnosticTaskIds: [], taskTotal: 1,
        officialBoard: { current: 'official-v1', sets: { 'official-v1': { status: 'current', problems: ['t1'], attempts: 3, cap_s: 7200 } },
            entries: [{ set: 'official-v1', id: 'g', label: 'Gemini 4 Carbon (High)', row: 'cloud|Gemini 4 Carbon|effort:high', needed: 3, counted: 0, complete: false, problems: {} }] } };
    assert.equal(C.curatedPrepare(catalog).rows.get('cloud|Gemini 4 Carbon').id.provider, 'cloud');
});

// ---------------------------------------------------------------- lib/models.js, lib/queue.js, lib/autoqueue.js
test('lib/models.js: agy\'s Gemini 4 ids are filed as their model, the effort from the id', () => {
    const M = require('../lib/models');
    for (const [id, key, display, effort] of [['gemini-4-carbon-high', 'cloud:google:gemini-4-carbon', 'Gemini 4 Carbon', 'high'],
        ['gemini-4-neon-xhigh', 'cloud:google:gemini-4-neon', 'Gemini 4 Neon', 'xhigh'], ['gemini-4-argon-low', 'cloud:google:gemini-4-argon', 'Gemini 4 Argon', 'low'],
        ['gemini-4-hydrogen-medium', 'cloud:google:gemini-4-hydrogen', 'Gemini 4 Hydrogen', 'medium']]) {
        const c = M.canonicalModel({ model: id, runner: 'agy' });
        assert.ok(c && String(c.key).startsWith(key), `${id}: ${c && c.key}`);
        assert.equal(c.display.startsWith(display), true, `${id}: ${c.display}`);
        assert.equal(c.effort, effort, id);
        assert.equal(c.unresolved, false, id);
    }
});

test('the queue accepts runner agy (a cloud item needs no launch); an unknown runner is still refused', () => {
    const { createQueue } = require('../lib/queue');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'compositecap-queue-'));
    try {
        const q = createQueue({ dbPath: path.join(dir, 'bench.sqlite'), envFiles: [] });
        const it = q.insert({ lane: 'cloud', label: 'official-v1-agy-gemini4-carbon-high-l3-pass1-c1', runner: 'agy', model: 'gemini-4-carbon-high',
            env: { CODEBENCH_DOCS: 'off', CODEBENCH_PROMPT_LEVEL: 'L3' }, tasks: ['t1'], timeout_s: 7200, record: 0 });
        assert.equal(it.runner, 'agy');
        assert.equal(it.record, 0);
        const comp = q.insert({ lane: 'cloud', label: 'official-v1-agy-gemini4-carbon-high-comp', runner: 'agy', model: 'gemini-4-carbon-high', tasks: ['multi9'], timeout_s: 28800, record: 0 });
        assert.equal(comp.timeout_s, 28800);
        assert.throws(() => q.insert({ lane: 'cloud', label: 'x', runner: 'cursor', model: 'm', tasks: ['t1'] }), /runner must be/);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the floor queues composites at 8 h by default (Kyle 2026-11-25)', () => {
    const A = require('../lib/autoqueue');
    assert.equal(A.DEFAULT_SETTINGS.floor.compositeTimeoutS, 28800);
});

test('official board: a run of a system-prompt study item (CODEBENCH_SYSPROMPT) is never a plain attempt, even recorded at a plain level', () => {
    const OB = require('../lib/officialboard');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'compositecap-sysprompt-'));
    const { db, run, results } = fixtureDb(dir);
    try {
        run('ref-plain', 't1', 'pass', '2026-10-01T00:00:00Z');
        run('sysprompt-terse-fn', 't1', 'pass', '2026-10-02T00:00:00Z');
        db.prepare('INSERT INTO queue_items VALUES (?,?,?)').run('sysprompt-terse-fn', 'strata --config x.json', JSON.stringify({ CODEBENCH_SYSPROMPT: 'terse' }));
        const e = OB.compute(OB.load(boardFile(dir, { problems: ['t1'] })), db, readersFor(results)).entries[0];
        assert.deepEqual(e.problems.t1, { attempts: 1, passes: 1, fresh: 0 });
    } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
