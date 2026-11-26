// The home page's shortlist (lib/homesummary.mjs, 2026-11-19). Kyle on the first preview: "leave the laptop tests out ...
// why are you showing the t/s for a row that mixes different configs? ... we have to list the top candidates for speed
// and strength and list their differences." Candidates are SERVING CONFIGS on the AMD desktop; speed is each config's
// own (one engine version, >= 30k context); strength is its strength row's, labelled when that row pools more.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const H = () => import('../plugins/bench/lib/homesummary.mjs');

const HARNESS = { runner: 'opencode', runnerModel: null, effort: null, scaffold: null, prompt_level: 'L2', harness_mode: 'agentic', timeout_s: 7200 };
const ids = Array.from({ length: 30 }, (_, i) => `t${String(i + 1).padStart(2, '0')}`);
/** a cell: pass/fail, and (tg, req) = its decode t/s and its requests at >= 30k context (band 1) */
const cell = (pass, tg, req) => ({ status: pass ? 'pass' : 'fail', attempts: 1, passes: pass ? 1 : 0, credit: pass ? 1 : 0, solved: !!pass, excluded: false,
    wall_s: 100, tokens_out: 1000,
    ...(tg ? { speed: { pn: 1000 * req, pms: 1000 * req, gn: tg * req, gms: 1000 * req, req, runs: 1, of: 1, pn1: 1000 * req, pms1: 1000 * req, gn1: tg * req, gms1: 1000 * req, rq1: req } } : {}) });
const tasksOf = (list, solved, tg, req = 10) => Object.fromEntries(list.map((id, i) => [id, cell(i < solved, tg, req)]));
const strata = (file, engine, gpus) => ({ engine: `Strata ${engine}`, config: file, facts: { gpus, backend: 'hip', kv: 'int8' } });
/** a config: weights, its tasks, and how it was served */
const config = (weights, tasks, { ctx = 262144, placement = null, build = {}, s = null, speculative = null } = {}) => {
    const facets = { weights, harness: HARNESS, context: { n_ctx: ctx, flags: null }, output: null, kv: null, other: null,
        speculative, placement: placement || (s ? [s.config] : null), build: { build_info: build.info || (s ? s.engine : null), dir: build.dir || null, fingerprint: null },
        served: null, machine: { recorded: false } };
    return { key: JSON.stringify(facets), dirs: [`${weights}-${JSON.stringify(placement || s)}-${build.info || (s && s.engine)}`], tasks, n_ctx: ctx, runner: 'opencode',
        prompt_level: 'L2', agg: { attempted: Object.keys(tasks).length, scored: Object.keys(tasks).length }, facets, ...(s ? { strata: s } : {}) };
};
const model = (key, display, configs) => {
    const tasks = {};
    for (const c of configs) for (const [id, t] of Object.entries(c.tasks)) tasks[id] = t;
    return { key, display, family: display, weightsKey: key, weightsDisplay: display, provider: 'local', configs, tasks,
        counts: { requests: 5, qualityBatteries: configs.length, qualityTasks: Object.keys(tasks).length },
        quality: { attempted: Object.keys(tasks).length, scored: Object.keys(tasks).length, solved: 1, harnessIncompatible: false },
        batteries: configs.flatMap((c) => c.dirs.map((dir, i) => ({ dir, ended: 10 + i }))), sources: [], speedConfigs: [] };
};
const A2 = strata('a-2xtx.json', '0.1.47', [0, 1]), A1 = strata('a.json', '0.1.47', null);
const catalogOf = () => ({ generatedAt: 1, allTaskIds: ids, taskTotal: ids.length, models: [
    // A: a 2-card and a 1-card serving config in ONE strength row (same context): speeds 90 and 60, never pooled
    model('local:a', 'Model A', [config('local:a', tasksOf(ids.slice(0, 20), 15, 90), { s: A2 }), config('local:a', tasksOf(ids.slice(10), 15, 60), { s: A1 })]),
    // B: one serving config on three engine versions: 0.1.47 (80, 100 req), 0.1.59.1 (95, 30 req), 0.1.60 (120, 5 req: too few)
    model('local:b', 'Model B', [
        config('local:b', tasksOf(ids.slice(0, 10), 7, 80, 10), { s: strata('b-2xtx.json', '0.1.47', [0, 1]) }),
        config('local:b', tasksOf(ids.slice(10, 13), 2, 95, 10), { s: strata('b-2xtx.json', '0.1.59.1', [0, 1]) }),
        config('local:b', tasksOf(ids.slice(13, 14), 1, 120, 5), { s: strata('b-2xtx.json', '0.1.60', [0, 1]) })]),
    // C: on NVIDIA cards (the laptop): out of both lists, however fast
    model('local:c', 'Model C', [config('local:c', tasksOf(ids, 29, 200), { ctx: 131072, placement: ['-dev CUDA0,CUDA1'], build: { dir: 'llama-rpc/b1-cuda13', info: 'b1' } })]),
    // D: a row variant (a harness experiment): not a serving config
    model('local:d~rv:x', 'Model D (x)', [config('local:d~rv:x', tasksOf(ids, 29, 150), { s: strata('d.json', '0.1.47', [0, 1]) })]),
    // E: llama.cpp, two XTX in tensor split, MTP
    model('local:e', 'Model E', [config('local:e', tasksOf(ids.slice(0, 12), 6, 50), { ctx: 131072, placement: ['-dev ROCm0,ROCm1', '-fa on', '-sm tensor'],
        build: { dir: 'llama.cpp-moecache/build-all', info: 'b300-06cad0b' }, speculative: ['--spec-type draft-mtp'] })]),
    // F: 3 tasks only: below the candidate floor, however fast
    model('local:f', 'Model F', [config('local:f', tasksOf(ids.slice(0, 3), 3, 300), { s: strata('f.json', '0.1.47', [0, 1]) })]),
] });
const OPTS = { minTasks: 10, minServeTasks: 5 };

test('home shortlist: candidates are AMD serving configs -- no NVIDIA runs, no harness-experiment rows, none under the task floor', async () => {
    const { homeShortlist } = await H();
    const s = homeShortlist(catalogOf(), { ...OPTS, n: 10 });
    const all = JSON.stringify(s);
    for (const k of ['local:c', 'local:d~rv:x', 'local:f']) assert.ok(!s.fastest.some((r) => r.key === k) && !s.strongest.some((r) => r.key === k), k);
    assert.ok(!/CUDA|NVIDIA GPU/.test(all.replace(/NVIDIA-GPU runs/g, '')), 'nothing NVIDIA in the rows');
    assert.deepEqual(s.fastest.map((r) => [r.key, r.speed.tg]), [['local:b', 95], ['local:a', 90], ['local:e', 50]], 'one entry per model: A\'s 1-card config (60) is not a second entry');
});

test('home shortlist: ONE entry per model (Kyle 11-23) -- a second card count / context / engine of the same model never appears; the kept one has its OWN speed', async () => {
    const { homeShortlist } = await H();
    const s = homeShortlist(catalogOf(), { ...OPTS, n: 10 });
    for (const list of [s.fastest, s.strongest]) {
        const keys = list.map((r) => r.key);
        assert.equal(new Set(keys).size, keys.length, 'no model twice: ' + keys.join(', '));
    }
    const a = s.fastest.filter((r) => r.key === 'local:a');
    assert.equal(a.length, 1);
    assert.match(a[0].cards, /2× RX 7900 XTX/, 'the higher-ranked (faster) config is the one kept');
    assert.equal(a[0].speed.tg, 90); assert.equal(a[0].speed.requests, 200);
    // its strength row still pools both card counts, and says so
    assert.equal(a[0].strength.tasks, 30);
    assert.ok(a[0].strength.pools.includes('1-card runs'), JSON.stringify(a[0].strength));
    assert.ok(a[0].settings.includes('a-2xtx'));
    assert.match(s.method.fastest, /one entry per model/);
    assert.match(s.method.strongest, /one entry per model/);
});

test('home shortlist: one entry per model is per model + quant -- another context of the same weights is the same model; a different quant is not', async () => {
    const { shortlistModelOf } = await H();
    const m = (key, family, quant) => ({ key, family, quant, provider: 'local' });
    assert.equal(shortlistModelOf(m('local:x:q4', 'X', 'Q4')), shortlistModelOf(m('local:x:q4~rv:ctx1m', 'X', 'Q4')), 'a longer-context row is the same model');
    assert.equal(shortlistModelOf(m('local:x:q4', 'X', 'Q4')), shortlistModelOf(m('local:x:q4~strata', 'X', 'Q4')), 'another engine is the same model');
    assert.notEqual(shortlistModelOf(m('local:x:q4', 'X', 'Q4')), shortlistModelOf(m('local:x:q8', 'X', 'Q8')), 'another quant is another model');
    assert.notEqual(shortlistModelOf(m('local:x:q4', 'X', 'Q4')), shortlistModelOf(m('local:x:q4~esp', 'X', 'Q4')), 'refusal projection on stays its own entry');
});

test('home shortlist: one engine version per speed -- the newest with enough requests at >= 30k, named on the row', async () => {
    const { homeShortlist, versionCmp } = await H();
    const b = homeShortlist(catalogOf(), { ...OPTS, n: 10 }).fastest.find((r) => r.key === 'local:b');
    assert.deepEqual(b.speed, { tg: 95, pp: 1000, requests: 30, version: '0.1.59.1', otherVersions: 2 });   // not 0.1.60 (5 requests), not pooled with 0.1.47
    assert.equal(b.engine, 'Strata (engine 0.1.59.1)');
    assert.equal(b.ownTasks, 14);
    assert.ok(versionCmp('0.1.59.1', '0.1.47') > 0 && versionCmp('b11815', 'b10499') > 0 && versionCmp('0.1.47', '0.1.47') === 0);
});

test('home shortlist: strongest = strength rows over the floor, each as its serving config with the most tasks', async () => {
    const { homeShortlist } = await H();
    const s = homeShortlist(catalogOf(), { ...OPTS, n: 10 });
    assert.ok(s.strongest.length >= 2);
    const keys = s.strongest.map((r) => r.key);
    assert.equal(new Set(keys).size, keys.length, 'one row per strength row');
    for (const r of s.strongest) assert.ok(r.strength.tasks >= 10, JSON.stringify(r));
    for (let i = 1; i < s.strongest.length; i++) assert.ok(s.strongest[i - 1].strength.lo >= s.strongest[i].strength.lo - 1);
    // the floor: at 25 scored tasks only Model A's row (30) is left
    assert.deepEqual(homeShortlist(catalogOf(), { minTasks: 25, minServeTasks: 5 }).strongest.map((r) => r.key), ['local:a']);
    // fastest rows carry strength and n whatever they are (Model B's row has 14 tasks: under the strongest floor)
    const b = homeShortlist(catalogOf(), { minTasks: 25, minServeTasks: 5 }).fastest.find((r) => r.key === 'local:b');
    assert.ok(b.strength && b.strength.tasks === 14);
});

test('home shortlist: words for a llama.cpp config -- engine build, cards and split, context, MTP', async () => {
    const { homeShortlist } = await H();
    const e = homeShortlist(catalogOf(), { ...OPTS, n: 10 }).fastest.find((r) => r.key === 'local:e');
    assert.equal(e.engine, 'llama.cpp b300 (moecache build)');
    assert.equal(e.cards, '2× RX 7900 XTX, tensor split');
    assert.deepEqual(e.settings, ['128k ctx', 'MTP']);
});

test('home shortlist: differences -- vs #1 from the rows\' own numbers; a curated note only on the exact config it measured', async () => {
    const { homeShortlist, versusTop, noteFor } = await H();
    const notes = [{ weights: 'local:a', config: 'a-2xtx.json', text: 'paired note', link: '/blog/x' }, { weights: 'local:a', config: 'other.json', text: 'wrong' }];
    const s = homeShortlist(catalogOf(), { ...OPTS, n: 10, notes });
    const a = s.fastest.filter((r) => r.key === 'local:a');
    assert.deepEqual(a.find((r) => /2×/.test(r.cards)).note, { text: 'paired note', link: '/blog/x' });
    // (one entry per model since 11-23: the 1-card config is no entry of its own; its note would still be none)
    assert.equal(noteFor(notes, { m: { key: 'local:a' }, c: { strata: { config: 'a.json' } } }), null);
    assert.equal(s.fastest[0].versus, undefined);
    assert.match(s.fastest[1].versus, /^vs #1: 5% slower decode, strength /);
    assert.equal(versusTop({ speed: { tg: 100 }, strength: { strength: 50, lo: 40, hi: 60 } }, { speed: { tg: 101 }, strength: { strength: 56, lo: 47, hi: 68 } }),
        'vs #1: about the same decode speed, strength −6 (ranges overlap)');
});

test('home shortlist: no lane, battery or task in the payload; stable for the same catalog', async () => {
    const { homeShortlist } = await H();
    const a = JSON.stringify(homeShortlist(catalogOf(), OPTS)), b = JSON.stringify(homeShortlist(catalogOf(), OPTS));
    assert.equal(a, b);
    assert.ok(!/"t\d\d"|dirs|batter|lane/.test(a), a);
});
