'use strict';
// SEQUENTIAL ISSUES ARE A PROBLEM OF THEIR OWN (2026-11-25). codebench harness/sequential.py (CODEBENCH_SEQUENTIAL=1) sends a
// composite's issues one user turn at a time in ONE session; run.py writes "+seq" right after the level ('L2+seq',
// 'L2+seq+slim+taskdriver-v3.2'). Kyle 10-17: "every different prompt is a different PROBLEM". Before this the dashboard read
// "+seq" as a prompt VARIANT: the runs got a row of their own but SHARED the composite's problem id, so the strength fit, the
// task page's per-case matrix and run list, the Live view's odds and baseline all treated composite@L2 and the sequential run
// as one problem. Now, exactly like a level: a sequential run of composite T is the problem `T@L2+seq` (its bonus
// `T@L2+seq+bonus`; at L3 `T@L3+seq`), never T; and `+seq` is not part of a config's identity -- one config's composite and
// sequential runs are one row with two problems (the L3 rule: "the config row is the same; only the problem differs").
// The scheduling key (run.py's dedupe guard, idle-guard, tools/tier-list.py) stays byte for byte what it was.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const M = require('../plugins/bench/lib/models') /* TRANSITIONAL-BENCH */;
const ID = require('../plugins/bench/lib/configid') /* TRANSITIONAL-BENCH */;

const lb = () => import('../plugins/bench/ui/shared/leaderboard.js');
const Q4 = '/m/Qwen3.8-27B-UD-Q4_K_XL.gguf';
const LAUNCH = `/b/llama-server -m ${Q4} -c 131072 -ngl 999 -fa on -np 1 --jinja --spec-type draft-mtp,ngram-mod --cache-type-k q8_0 --cache-type-v q8_0 -dev ROCm0`;
const cfg = (o = {}) => ({ runner: 'opencode', model: 'llama-local/qwen38-27b-q4-128k', prompt_level: 'L2', harness_mode: 'agentic', timeout_s: 7200, ...o });
const srv = () => ({ model_path: Q4, n_ctx: 131072, launch_command: LAUNCH, build_info: 'b1-abc' });

test('seq problem ids: T@L2+seq (bonus T@L2+seq+bonus, at L3 T@L3+seq); the variants after it are not part of it; every copy agrees', async () => {
    const L = await lb();
    const LO = require('../plugins/bench/lib/liveodds') /* TRANSITIONAL-BENCH */;
    const cases = [['multi-x', 'L2+seq', 'multi-x@L2+seq'], ['multi-x', 'L2+seq+slim+taskdriver-v3.2', 'multi-x@L2+seq'], ['multi-x', 'L2+seq+docs+careful-tone', 'multi-x@L2+seq'],
        ['multi-x', 'L3+seq', 'multi-x@L3+seq'], ['multi-x+bonus', 'L2+seq', 'multi-x@L2+seq+bonus'], ['multi-x', 'L2+slim', 'multi-x'], ['multi-x', 'L2', 'multi-x'],
        ['multi-x', 'L3', 'multi-x@L3'], ['multi-x', null, 'multi-x'], ['multi-x-L3', 'L2+seq', 'multi-x-L3@L2+seq'], ['multi-x', 'L2+sequence', 'multi-x']];
    for (const [t, l, want] of cases) {
        assert.equal(M.problemId(t, l), want, `${t} ${l}`);
        assert.equal(L.problemId(t, l), want, `browser: ${t} ${l}`);
        if (!t.endsWith('+bonus')) assert.equal(LO.problemId(t, l), want, `liveodds: ${t} ${l}`);
    }
    assert.equal(LO.problemId('multi-x__r2', 'L2+seq'), 'multi-x@L2+seq', 'liveodds: a repeat\'s file suffix is not part of it');
    for (const id of ['multi-x@L2+seq', 'multi-x@L3+seq', 'multi-x@L2+seq+bonus', 'multi-x-L3@L2+seq']) {
        assert.deepEqual(L.problemOf(id), M.problemOf(id), id);
        const p = M.problemOf(id);
        assert.equal(M.problemId(p.task, p.level), id, `round trip ${id}`);
        assert.equal(L.problemId(p.task, p.level), id, `browser round trip ${id}`);
    }
    assert.deepEqual(M.problemOf('multi-x@L2+seq'), { id: 'multi-x@L2+seq', task: 'multi-x', base: 'multi-x', level: 'L2+seq', bonus: false });
    assert.deepEqual(M.problemOf('multi-x@L2+seq+bonus'), { id: 'multi-x@L2+seq+bonus', task: 'multi-x+bonus', base: 'multi-x', level: 'L2+seq', bonus: true });
    // seq goes with the LEVEL (the problem), never with the prompt variant (the config)
    for (const [pl, lvl, rest, v] of [['L2+seq', 'L2+seq', 'L2', null], ['L2+seq+slim+taskdriver-v3.2', 'L2+seq', 'L2+slim+taskdriver-v3.2', 'slim+taskdriver-v3.2'],
        ['L3+seq+docs', 'L3+seq', 'L2+docs', 'docs'], ['L2+docs', 'L2', 'L2+docs', 'docs'], ['L3', 'L3', 'L2', null], [null, 'L2', 'L2', null]]) {
        assert.equal(M.promptLevelOf(pl), lvl, String(pl));
        assert.equal(L.promptLevel(pl), lvl, `browser ${pl}`);
        assert.equal(M.promptWithoutLevel(pl), rest, String(pl));
        assert.equal(L.promptVariant(pl), v, `browser variant ${pl}`);
    }
});

test('runDescriptor / configid: a sequential run is filed in its config\'s row; its scheduling key is run.py\'s, byte for byte, never the composite\'s', () => {
    M.configure({ queueLaunch: new Map(), weightsRegistry: { paths: {} } });
    try {
        const key = 'local:qwen3.8-27b:q4-k-xl';
        const d = (pl) => M.runDescriptor({ dir: 'b', config: cfg({ prompt_level: pl }), server: srv() }, 'local', key);
        assert.equal(d('L2+seq').identity('full'), d('L2').identity('full'), 'one row: the config is the same, only the problem differs');
        assert.equal(d('L2+seq+slim+taskdriver-v3.2').identity('full'), d('L2+slim+taskdriver-v3.2').identity('full'));
        assert.notEqual(d('L2+seq+slim').identity('full'), d('L2+seq').identity('full'), 'a prompt variant still splits rows');
        assert.deepEqual([d('L2+seq').level, d('L2+seq').facets.harness.prompt_level, d('L2+seq+slim+taskdriver-v3.2').facets.harness.prompt_level, d('L3+seq').level],
            ['L2+seq', 'L2', 'L2+slim+taskdriver-v3.2', 'L3+seq']);
        const spec = (pl) => ({ dir: 'b', config: cfg({ prompt_level: pl }), launch: LAUNCH, env: {} });
        const l2 = ID.identityOfSpec(spec('L2'));
        // the key as run.py's recorded prompt_level spells it (the harness facet carrying it whole), byte for byte
        const old = (pl) => { const f = M.runDescriptor({ dir: 'b', config: cfg({ prompt_level: pl }), server: { model_path: Q4, n_ctx: 131072, launch_command: LAUNCH } }, 'local', l2.modelKey).facets;
            return ID.scheduleKey(l2.modelKey, { ...f, harness: { ...f.harness, prompt_level: pl } }); };
        for (const pl of ['L2+seq', 'L2+seq+slim+taskdriver-v3.2', 'L2+seq+docs', 'L3+seq', 'L2', 'L3', 'L2+careful-tone']) {
            const k = ID.identityOfSpec(spec(pl)).key;
            assert.equal(k, old(pl), `key of ${pl}`);
            assert.equal(JSON.parse(k)[1][1].prompt_level, pl, 'tools/tier-list.py reads key[1][1].prompt_level');
        }
        const seq = ID.identityOfSpec(spec('L2+seq'));
        assert.notEqual(seq.key, l2.key, 'a sequential run never covers the composite, nor the other way round');
        assert.equal(seq.cell, l2.cell, 'the solve-map cell: one row');
    } finally { M.configure({}); }
});

// ---------------------------------------------------------------- the catalog over a fixture codebench
function fixture(t) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'seqproblem-'));
    const root = path.join(tmp, 'cb');
    t.after(() => { fs.rmSync(tmp, { recursive: true, force: true }); M.configure({}); });
    const task = (repo, id, extra) => { const d = path.join(root, 'tasks', repo, id); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'task.yaml'), `id: ${id}\n${extra || ''}`); };
    task('r', 'fix-a', 'tier_predicted: t1\n');
    task('multi', 'multi-x', 'tier_predicted: t3\ncategory: [multi]\nmembers: [fix-a, fix-b]\n');
    fs.mkdirSync(path.join(root, 'results'), { recursive: true });
    const row = (task, status, o = {}) => ({ task, status, solved: status === 'pass', wall_s: 300, tokens_out: 900, tool_calls: 4, ran_at: 1, ...o });
    const bats = {
        'q4-comp': { config: cfg(), rows: [row('fix-a', 'pass'), row('multi-x', 'pass')] },
        'q4-seq': { config: cfg({ prompt_level: 'L2+seq' }), rows: [row('multi-x', 'fail')] },
        'q4-seq-slim': { config: cfg({ prompt_level: 'L2+seq+slim' }), rows: [row('multi-x', 'pass')] },
    };
    M.configure({
        paths: { csv: path.join(tmp, 'none.csv'), bestConfigs: path.join(tmp, 'none.md'), benchLog: path.join(tmp, 'none.log'), sweepState: path.join(tmp, 's.json'),
            codebenchRoot: root, dashboardConfig: path.join(tmp, 'nope.json') },
        codebench: { listRuns: () => Object.entries(bats).map(([dir, b], i) => ({ dir, ended: i + 1, config: b.config, server: srv(), tasks: b.rows.length })),
            getRun: (dir) => ({ rows: bats[dir].rows }) },
        queueLaunch: new Map(), weightsRegistry: { paths: {} },
    });
    return { root, bats };
}

test('catalog: ONE config row holds the composite T and T@L2+seq as two problems; never one sample; the problem has T\'s metadata and is held', async (t) => {
    fixture(t);
    const cat = M.listModels();
    assert.equal(cat.models.length, 1);
    const m = cat.models[0];
    assert.ok(!m.configs.some((c) => /seq/.test(c.prompt_level)), 'no row keeps +seq in its prompt');
    const plain = m.configs.find((c) => c.prompt_level === 'L2');
    assert.deepEqual(plain.dirs.sort(), ['q4-comp', 'q4-seq']);
    assert.deepEqual(plain.prompt_levels, ['L2', 'L2+seq']);
    assert.deepEqual(Object.keys(plain.tasks).sort(), ['fix-a', 'multi-x', 'multi-x@L2+seq']);
    // the composite passed, the sequential run failed: two problems, never folded into one 1-of-2
    assert.deepEqual([plain.tasks['multi-x'].credit, plain.tasks['multi-x'].attempts, plain.tasks['multi-x@L2+seq'].credit], [1, 1, 0]);
    // a prompt variant (slim) is still its own row, on the same problem
    const slim = m.configs.find((c) => c.prompt_level === 'L2+slim');
    assert.deepEqual(Object.keys(slim.tasks), ['multi-x@L2+seq']);
    // the model's roll-up pools configs, never the composite with its sequential form
    assert.deepEqual([m.tasks['multi-x'].credit, m.tasks['multi-x@L2+seq'].credit, m.tasks['multi-x@L2+seq'].attempts], [1, 0.5, 2]);
    // the problem's metadata: its task's, with its level; not scored yet (2 config rows < LEVEL_MIN_CONFIGS), out of the total
    const meta = cat.taskMeta['multi-x@L2+seq'];
    assert.deepEqual([meta.level, meta.base, meta.label, meta.category, meta.tier, meta.unscored, meta.scoredConfigs], ['L2+seq', 'multi-x', 'multi-x (prompt L2+seq)', ['multi'], 't3', true, 2]);
    assert.equal(cat.taskTotal, 2, 'fix-a and multi-x');
    assert.ok(!cat.allTaskIds.some((id) => id.includes('@')), 'the planner\'s candidates stay task ids');
    // the model page's samples carry the result file's id; the Live view's baseline is per problem
    const s = M.getModel(m.key).qualityDetail.samples.find((x) => x.task === 'multi-x@L2+seq');
    assert.deepEqual([s.base_task, s.level], ['multi-x', 'L2+seq']);
    const h = M.taskHistory().tasks;
    assert.deepEqual([h['multi-x'].solvedBy, h['multi-x@L2+seq'].configs], [1, 2]);
    // the strength fit: two items; the held one moves nothing; no prompt facet for seq
    const L = await lb();
    const fit = L.fitFor(cat.models, L.FACET_DEFAULTS.quality, L.FACET_DEFAULTS.full);
    assert.ok(fit.adj.taskDifficulty.has('multi-x') && fit.adj.taskDifficulty.has('multi-x@L2+seq'));
    assert.equal(fit.adj.taskPoints.get('multi-x@L2+seq'), 0);
    assert.ok(fit.adj.levelUnscored.has('multi-x@L2+seq'));
    assert.ok(![...fit.adj.facetEffects.keys()].some((k) => /seq/.test(k)), [...fit.adj.facetEffects.keys()].join(' '));
});

test('a running sequential battery: its current task is on the problem T@L2+seq (describeRunning level)', () => {
    M.configure({ queueLaunch: new Map(), weightsRegistry: { paths: {} } });
    try {
        const live = M.describeRunning({ dir: 'seq-new', battery: { runner: 'opencode', model: 'llama-local/qwen38-27b-q4-128k', timeout_s: 10800, config: cfg({ prompt_level: 'L2+seq', timeout_s: 10800 }) } },
            { model_path: Q4, n_ctx: 131072, launch_command: LAUNCH, launch_command_source: 'queue-item' });
        assert.equal(live.level, 'L2+seq');
        assert.equal(M.problemId('multi-x', live.level), 'multi-x@L2+seq');
        const plain = M.describeRunning({ dir: 'comp-new', battery: { runner: 'opencode', model: 'llama-local/qwen38-27b-q4-128k', timeout_s: 10800, config: cfg({ timeout_s: 10800 }) } },
            { model_path: Q4, n_ctx: 131072, launch_command: LAUNCH, launch_command_source: 'queue-item' });
        assert.equal(plain.level, 'L2');
        assert.equal(JSON.stringify(live.facets), JSON.stringify(plain.facets), 'the same row');
    } finally { M.configure({}); }
});

test('task page data (lib/codebench listTaskCases / listTaskRuns): T is the composite\'s runs only, T@L2+seq the sequential ones (per-case results kept)', (t) => {
    const C = require('../plugins/bench/lib/codebench') /* TRANSITIONAL-BENCH */;
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'seqproblem-cases-'));
    t.after(() => { fs.rmSync(root, { recursive: true, force: true }); C._resetForTests(); C.configure({}); });
    fs.mkdirSync(path.join(root, 'tasks', 'multi', 'multi-x'), { recursive: true });
    fs.writeFileSync(path.join(root, 'tasks', 'multi', 'multi-x', 'task.yaml'), 'id: multi-x\ncategory: [multi]\n');
    // the members' hidden tests by case name: the composite's sub-scoring reads them for either form
    const cases = (ok) => [{ name: 'fix-a: guard', status: ok ? 'pass' : 'fail' }, { name: 'fix-b: retry', status: 'pass' }];
    const result = (pl, status) => ({ task: 'multi-x', runner: 'opencode', status, manifest: { runner: 'opencode', ...(pl ? { prompt_level: pl } : {}), timeout_s: 10800 },
        run: { wall_s: 600 }, score: { solved: status === 'pass', fail_to_pass: { cases: cases(status === 'pass') } } });
    for (const [dir, pl, st] of [['b-comp', 'L2', 'pass'], ['b-old', null, 'pass'], ['b-seq', 'L2+seq', 'fail'], ['b-seq-slim', 'L2+seq+slim+taskdriver-v3.2', 'pass'], ['b-l3', 'L3', 'fail']]) {
        fs.mkdirSync(path.join(root, 'results', dir), { recursive: true });
        fs.writeFileSync(path.join(root, 'results', dir, 'multi-x.json'), JSON.stringify(result(pl, st)));
    }
    C._resetForTests(); C.configure({ root, python: 'python3' });
    assert.deepEqual(C.listTaskCases('multi-x', root).map((x) => x.dir), ['b-comp', 'b-old']);
    const seq = C.listTaskCases('multi-x@L2+seq', root);
    assert.deepEqual(seq.map((x) => x.dir), ['b-seq', 'b-seq-slim']);
    assert.deepEqual(seq[0].cases, cases(false), 'per-member cases come through for a sequential run');
    assert.deepEqual(C.listTaskCases('multi-x@L3', root).map((x) => x.dir), ['b-l3']);
    assert.deepEqual(C.listTaskCases('multi-x@L3+seq', root), []);
    assert.deepEqual(C.listTaskRuns('multi-x', root).map((x) => x.dir), ['b-comp', 'b-old']);
    assert.deepEqual(C.listTaskRuns('multi-x@L2+seq', root).map((x) => [x.dir, x.status]), [['b-seq', 'fail'], ['b-seq-slim', 'pass']]);
});

// ---------------------------------------------------------------- boards
test('curated Leaderboard: a row holding T and T@L2+seq counts T only; the problem total does not move; a seq-only config makes no row', async () => {
    if (globalThis.window === undefined) globalThis.window = { addEventListener() {} };
    const { curatedBoard } = await import(pathToFileURL(path.join(__dirname, '..', 'plugins', 'bench', 'ui', 'shared', 'curated.js')).href);
    const cell = (passes, attempts) => ({ status: passes ? 'pass' : 'fail', solved: passes > 0, excluded: false, attempts, passes, credit: passes / attempts, ran_at: 1790000000000 });
    const c = (tasks, key) => ({ key, facets: { harness: { prompt_level: 'L2', harness_mode: 'agentic', timeout_s: 7200 }, build: { build_info: 'b10499-6d0549831', dir: 'llama.cpp/build-all' }, output: ['--jinja'] },
        prompt_level: 'L2', prompt_levels: ['L2', 'L2+seq'], harness_mode: 'agentic', timeout_s: 7200, n_ctx: 131072, ctx_label: '128k', runner: 'opencode', dirs: ['b'],
        agg: { attempted: Object.keys(tasks).length, scored: Object.keys(tasks).length }, tasks });
    const model = (key, family, configs) => ({ key, display: `${family} Q4_K_XL`, family, quant: 'Q4_K_XL', provider: 'local', efforts: [], counts: { qualityTasks: 1, requests: 0 }, quality: {}, configs, speedConfigs: [] });
    const ALL = ['t1', 't2', 't3', 'm1'];
    const cat = (models) => ({ models, allTaskIds: ALL, diagnosticTaskIds: [], taskTotal: 4 });
    const plainTasks = { t1: cell(1, 1), t2: cell(0, 1), t3: cell(1, 1), m1: cell(1, 1) };
    const A = (extra) => model('local:qwen3.8-27b:q4-k-xl', 'Qwen3.8-27B', [c({ ...plainTasks, ...extra }, '"a"')]);
    const B = model('local:gemma-4-31b:q4-k-xl', 'Gemma-4-31B', [c({ t1: cell(0, 1), t2: cell(0, 1), t3: cell(1, 1), m1: cell(0, 1) }, '"b"')]);
    const S = model('local:other:q4-k-xl', 'Other', [c({ 'm1@L2+seq': cell(1, 1) }, '"s"')]);
    const without = curatedBoard(cat([A({}), B]));
    const withSeq = curatedBoard(cat([A({ 'm1@L2+seq': cell(0, 1), 'm1@L2+seq+bonus': cell(0, 1) }), B, S]));
    const row = (b) => b.rows.find((x) => x.label === 'Qwen3.8-27B Q4_K_XL');
    assert.equal(row(withSeq).problems, 4);
    assert.equal(row(withSeq).problems, row(without).problems);
    assert.equal(row(withSeq).rawRate, row(without).rawRate, 'the composite\'s own result, never pooled with the sequential run\'s');
    assert.equal(row(withSeq).strength, row(without).strength);
    assert.equal(withSeq.total, without.total);
    assert.ok(!withSeq.rows.some((x) => x.label === 'Other Q4_K_XL' && x.problems > 0), 'sequential runs alone make no Leaderboard row');
});

test('official board (lib/officialboard): a sequential run is never an attempt of the composite (plain prompts only; pinned, it held before too)', () => {
    const OB = require('../plugins/bench/lib/officialboard') /* TRANSITIONAL-BENCH */;
    const Database = require('better-sqlite3');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seqproblem-official-'));
    try {
        const f = path.join(dir, 'official-board.json');
        fs.writeFileSync(f, JSON.stringify({ current: 'official-v1', sets: { 'official-v1': { problems: ['m1', 'm1@L3'], attempts: 3, cap_s: 7200 } },
            entries: [{ set: 'official-v1', id: 'c1', label: 'C1', row: 'local|M|Q4', fresh_prefix: 'official-v1-c1-', filter: { model_path_like: ['%M-Q4%'] } }] }));
        const db = new Database(path.join(dir, 'bench.sqlite'));
        db.exec(`CREATE TABLE runs (result_path TEXT, battery TEXT, task TEXT, prompt_level TEXT, status TEXT, wall_s REAL, timeout_s REAL, started_at TEXT,
            launch_command TEXT, model_path TEXT, n_ctx INTEGER, excluded INTEGER, build_info TEXT);
            CREATE TABLE requests (completed_at TEXT, model_path TEXT, prompt_tokens INTEGER, depth_end INTEGER, gen_tokens INTEGER, prefill_tps REAL, gen_tps REAL, aborted INTEGER);
            CREATE TABLE queue_items (label TEXT, launch_cmd TEXT, env_json TEXT);`);
        const ins = db.prepare('INSERT INTO runs VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)');
        let n = 0;
        const run = (bat, lvl, status) => ins.run(`results/${bat}/m1-${n++}.json`, bat, 'm1', lvl, status, 600, 7200, `2026-11-2${n}T00:00:00Z`, 'llama-server -m /m/M-Q4.gguf', '/m/M-Q4.gguf', 131072, 0, null);
        run('comp', 'L2', 'pass');
        run('seq', 'L2+seq', 'fail');
        run('seq-slim', 'L2+seq+slim+taskdriver-v3.2', 'fail');
        run('seq-l3', 'L3+seq', 'pass');
        const e = OB.compute(OB.load(f), db).entries[0];
        assert.deepEqual(e.problems, { m1: { attempts: 1, passes: 1, fresh: 0 }, 'm1@L3': { attempts: 0, passes: 0, fresh: 0 } }, 'the L3+seq pass is not m1@L3\'s either');
        db.close();
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------- the lane floor and the queue
const AQ = require('../plugins/bench/lib/autoqueue.js') /* TRANSITIONAL-BENCH */;
const LB = () => import(pathToFileURL(path.join(__dirname, '..', 'plugins', 'bench', 'ui', 'shared', 'leaderboard.js')).href);

test('floor: floorEnv drops CODEBENCH_SEQUENTIAL (a floor row is a plain run of its tasks)', () => {
    const env = { CODEBENCH_DEVICES: 'ROCm1', CODEBENCH_SEQUENTIAL: '1', CODEBENCH_PROMPT_LEVEL: 'L3' };
    assert.deepEqual(AQ.floorEnv(env), { CODEBENCH_DEVICES: 'ROCm1', CODEBENCH_DOCS: 'off' });
    assert.deepEqual(AQ.floorEnv(env, { level: 'L3', composite: true }).CODEBENCH_PROMPT_LEVEL, 'L3');
    assert.ok(!('CODEBENCH_SEQUENTIAL' in AQ.floorEnv(env, { composite: true })));
});

test('floor: a sequential problem is never a gap or a repeat (an experiment is not auto-queued; never CODEBENCH_PROMPT_LEVEL=L2+seq)', async () => {
    const real = await LB();
    const meta = { a: { repo: 'club-app' }, m1: { repo: 'multi', category: ['multi'] }, m2: { repo: 'multi', category: ['multi'] } };
    const grp = (key, dirs, problems, attempts = 1) => ({ key, dirs, q: { scored: problems.length }, tasks: Object.fromEntries(problems.map((p) => [p, { attempts, solved: true, excluded: false }])) });
    // the reference row R ran a, m1, m2 and both composites sequentially; X ran a
    const groups = [grp('R', ['dR'], ['a', 'm1', 'm2', 'm1@L2+seq', 'm2@L2+seq']), grp('X', ['dX'], ['a'])];
    const diff = new Map([['a', 0.1], ['m1', 1.5], ['m2', 0.5], ['m1@L2+seq', 3.0], ['m2@L2+seq', 2.0]]);
    const strength = { R: { strength: 52, lo: 0.48, theta: 1.5 }, X: { strength: 50, lo: 0.40, theta: 1.5 } };
    const L = { problemOf: real.problemOf, strengthRank: real.strengthRank, pSolve: real.pSolve, overviewView: () => ({ keepQ: null, keepT: null }),
        overviewCatalog: (cat) => ({ models: cat.models || [] }), fitFor: () => ({ qAll: groups, adj: { get: (k) => strength[k] || null, taskDifficulty: diff, meanB: 0 } }) };
    const T = (id, launch) => ({ id, kind: 'run', lane: 'local-gpu', runner: 'opencode', model: 'm', launch_cmd: launch, timeout_s: 7200, env: { CODEBENCH_DEVICES: 'ROCm0' }, notes: '' });
    const items = { 1: T(1, 'REF-CMD'), 2: T(2, 'X-CMD'), 3: T(3, 'REF-CMD') };
    const dirs = { 'REF-CMD': ['dR'], 'X-CMD': ['dX'] };
    const stubQueue = (guard = () => ({})) => ({
        list: () => ({ lanes: [], running: [], pending: [] }), get: (id) => items[id] || null, draftDirs: (f) => new Set(dirs[f.launch_cmd] || []),
        draftGuard: (f, tasks) => { const g = guard(f, tasks) || {}; return { key: 'k', scored: new Set(g.scored || []), waiting: new Set(), queued: new Set() }; },
        estimateDraft: (f) => ({ hours: f.tasks.length * 0.5 }), lastFinished: () => [], freeLabel: (b) => b, insert: () => null, setStatus: () => null });
    const settings = (lanes) => ({ ...AQ.loadSettings(), floor: { ...AQ.DEFAULT_SETTINGS.floor, enabled: true, hours: 3, topUpHours: 100, chunkTasks: 2, compositeChunk: 2,
        reference: { template: 1, label: 'REF' }, never: [], lanes } });
    const bad = (r) => r.items.filter((x) => /seq/.test(String(x.level)) || /seq/.test(String(x.fields.env.CODEBENCH_PROMPT_LEVEL || '')) || x.fields.env.CODEBENCH_SEQUENTIAL);
    // gaps (reference + field tiers): X gets the composites at L2, never their sequential form
    const g = AQ.planFloor({ settings: settings({ 'local-gpu': [{ id: 'x', template: 2 }] }), queue: stubQueue(), catalog: { taskMeta: meta }, L }).lanes[0];
    assert.equal(g.action, 'fill');
    assert.deepEqual(bad(g), []);
    assert.deepEqual(g.items.map((x) => [x.tier, x.level, x.composite, x.tasks]), [['reference', 'L2', true, ['m1', 'm2']]]);
    // repeats: R (every gap run) repeats its plain problems only
    const r = AQ.planFloor({ settings: settings({ 'local-gpu': [{ id: 'r', template: 3 }] }), queue: stubQueue((f, tasks) => ({ scored: tasks })), catalog: { taskMeta: meta }, L }).lanes[0];
    assert.ok(r.items.length && r.items.every((x) => x.tier === 'repeat'));
    assert.deepEqual(bad(r), []);
    assert.ok(!r.items.flatMap((x) => x.tasks).some((t) => /@/.test(t)));
});

test('queue: a queued sequential item is not the plain config\'s in the planner\'s "still queued" list (env fallback, no identity)', () => {
    const { createQueue } = require('../plugins/bench/lib/queue.js') /* TRANSITIONAL-BENCH */;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'seqproblem-queue-'));
    try {
        fs.writeFileSync(path.join(tmp, 'vars.env'), 'STOCK=/bin/llama-server\n');
        const q = createQueue({ dbPath: path.join(tmp, 'bench.sqlite'), envFiles: [path.join(tmp, 'vars.env')] });
        const s = { models: [{ id: 'A', opencodeModel: 'oa', cmd: '$STOCK -m /m/A.gguf -c 131072', nCtx: 131072, dbLike: '%/A.gguf', queueLane: 'local-gpu' }] };
        const R = (label, tasks, env) => q.insert({ label, runner: 'opencode', model: 'oa', launch_cmd: '$STOCK -m /m/A.gguf -c 131072', tasks, env });
        R('plain', ['m1'], { CODEBENCH_DOCS: 'off' });
        R('seq', ['m2'], { CODEBENCH_DOCS: 'off', CODEBENCH_SEQUENTIAL: '1' });
        R('seq-off', ['m3'], { CODEBENCH_DOCS: 'off', CODEBENCH_SEQUENTIAL: '0' });
        const exact = (ms, om, cmd) => ms.find((m) => m.opencodeModel === om && m.cmd === cmd) || null;
        const p = q.pendingForPlanner(s, exact);
        assert.deepEqual(p.byModel.A.sort(), ['m1', 'm3'], 'the sequential item\'s composite is not queued for the plain config');
        assert.equal(p.queue.legs.find((x) => x.lab === 'seq').model, null);
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
