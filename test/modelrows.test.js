'use strict';
// Model rows AS RUN and the KV / context priors (ui/shared/leaderboard.js HIER, difficultyAdjusted), 2026-10-29. Kyle: "oh
// man. that has been throwing our numbers off so hard for a while, jesus. we do need to fix that."
//   model row   its configs' fitted abilities weighted by their scored problems; a protocol side experiment (prompt variant,
//               long-cap rerun, other harness, thinking off, template flag, 60-min cap) taken back to the standard protocol
//               only when the model also ran the standard; its KV type and context as it ran them. Until 10-29: alpha, the
//               model at the baseline settings (KV f16, 128k), which a q8_0-only model never ran.
//   priors      KV type N(0, 0.15^2), context bucket N(0, 0.25^2), every other facet N(0, 0.7^2)
const test = require('node:test');
const assert = require('node:assert/strict');

const loadLb = () => import('../plugins/bench/ui/shared/leaderboard.js');
const tk = (credit, attempts = 1) => ({ attempts, passes: credit * attempts, credit, excluded: false, solved: credit > 0, wall_s: 60, tokens_out: 1000 });
const TASKS = Array.from({ length: 24 }, (_, i) => 't' + i);
const rec = (skill, ids = TASKS) => Object.fromEntries(ids.map((t) => { const i = +t.slice(1); return [t, tk(i < skill ? 1 : (i * 7 + skill * 3) % 5 === 0 ? 1 : 0)]; }));
const grp = (key, w, tasks, { kv = null, ctx = 131072, harness = {} } = {}) => ({ key, m: { key: w, weightsKey: w },
    c: { n_ctx: ctx, facets: { harness: { runner: 'opencode', ...harness }, ...(kv ? { kv: [`--cache-type-k ${kv} --cache-type-v ${kv}`] } : {}) } }, tasks });
// a population: f16 models, and models with an f16 and a q8_0 config where the q8_0 one ran a harder-looking subset
const population = () => [
    grp('p1', 'P1', rec(18)), grp('p2', 'P2', rec(14)), grp('p3', 'P3', rec(10)), grp('p4', 'P4', rec(6)),
    grp('x-f16', 'X', rec(16, TASKS.slice(0, 12))), grp('x-q8', 'X', rec(12), { kv: 'q8_0' }),
    grp('y-f16', 'Y', rec(12, TASKS.slice(0, 12))), grp('y-q8', 'Y', rec(9), { kv: 'q8_0' }),
];
const near = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;

test('HIER: KV and context priors are tighter than the other facets\'; model rows are as run', async () => {
    const L = await loadLb();
    assert.equal(L.HIER.sdFacet, 0.7);
    assert.equal(L.HIER.sdFamily.kv, 0.15);
    assert.equal(L.HIER.sdFamily.ctx, 0.25);
    assert.equal(L.HIER.sdEps, 0.35);
    assert.equal(L.HIER.report, 'asRun');
    assert.deepEqual([...L.HIER_PROTOCOL].sort(), ['cap', 'harness', 'prompt', 'think', 'tmpl']);
    assert.equal(L.hierFamily('kv:q8_0'), 'kv');
    assert.equal(L.hierFamily('other:-ctkd q4_0'), 'other');
    assert.deepEqual(L.hierFacetKeys(grp('g', 'G', {}, { kv: 'q8_0', ctx: 65536, harness: { timeout_s: 10800 } })), ['kv:q8_0', 'ctx:64k', 'cap:long']);
    assert.deepEqual(L.hierFacetKeys(grp('g', 'G', {})), [], 'opencode, KV f16, 128k, 120 min: the baseline has no facet');
});

test('a shared KV effect the paired data do not support is shrunk: N(0, 0.15^2) against the old N(0, 0.7^2)', async () => {
    const L = await loadLb();
    const now = L.difficultyAdjusted(population()), old = L.difficultyAdjusted(population(), { hier: { sdFamily: { kv: 0.7 } } });
    const kvNow = now.facetEffects.get('kv:q8_0'), kvOld = old.facetEffects.get('kv:q8_0');
    assert.ok(kvOld < 0, `the q8_0 rows look worse than their f16 rows: ${kvOld}`);
    assert.ok(Math.abs(kvNow) < Math.abs(kvOld) && kvNow < 0, `shrunk toward 0, same sign: ${kvNow} vs ${kvOld}`);
    // a facet that is not KV or context keeps the old prior: the same data under a 60-min cap facet instead
    const capped = population().map((g) => (g.key.endsWith('-q8') ? { ...g, c: { ...g.c, facets: { harness: { runner: 'opencode', timeout_s: 3600 } } } } : g));
    const cap = L.difficultyAdjusted(capped).facetEffects.get('cap:60m');
    assert.ok(Math.abs(cap - kvOld) < 1e-6, `cap:60m ${cap} = the old kv:q8_0 ${kvOld}: same data, same N(0, 0.7^2) prior`);
});

test('a model that only ran KV q8_0 reads its own config\'s number, never an f16 extrapolation', async () => {
    const L = await loadLb();
    const groups = [...population(), grp('z-q8', 'Z', rec(15), { kv: 'q8_0' })];
    const adj = L.difficultyAdjusted(groups);
    const m = adj.models.get('Z'), g = adj.get('z-q8');
    assert.equal(m.theta, g.theta);
    assert.equal(m.strength, g.strength);
    assert.deepEqual(m.settings, [['kv:q8_0', 1]]);
    // the old reading: alpha, the model at KV f16, which it never ran -- above its only row whenever kv:q8_0 < 0
    const old = L.difficultyAdjusted(groups, { hier: { sdFamily: { kv: 0.7 }, report: 'baseline' } });
    assert.ok(old.facetEffects.get('kv:q8_0') < 0);
    assert.ok(old.models.get('Z').strength > old.get('z-q8').strength, 'the flaw: the model row sat above its only config');
    assert.equal(old.models.get('Z').theta, old.models.get('Z').alpha);
});

test('the model row weighs its configs by scored problems, not runs; KV / context stay as run', async () => {
    const L = await loadLb();
    const groups = [...population(),
        grp('w-main', 'W', rec(13, TASKS.slice(0, 20))),
        grp('w-q4-64k', 'W', Object.fromEntries(TASKS.slice(20, 24).map((t) => [t, tk(0.6, 5)])), { kv: 'q4_0', ctx: 65536 })];
    const adj = L.difficultyAdjusted(groups);
    const m = adj.models.get('W'), a = adj.get('w-main'), b = adj.get('w-q4-64k');
    assert.equal(a.n, 20); assert.equal(b.n, 4);
    assert.ok(near(m.theta, (20 * a.theta + 4 * b.theta) / 24), `${m.theta} vs ${(20 * a.theta + 4 * b.theta) / 24}`);
    assert.deepEqual(m.settings, [['kv:q4_0', 4 / 24], ['ctx:64k', 4 / 24]]);
    assert.ok(Number.isFinite(m.alpha) && m.alpha !== m.theta);
});

test('a protocol side experiment neither lifts nor drags the row -- unless the model never ran the standard protocol', async () => {
    const L = await loadLb();
    const fails = Object.fromEntries(TASKS.slice(14, 20).map((t) => [t, tk(0)]));
    const groups = [...population(),
        grp('v-main', 'V', rec(14)), grp('v-long', 'V', fails, { harness: { timeout_s: 10800 } }),   // a 180-min rerun of failures
        grp('p1-long', 'P1', Object.fromEntries(TASKS.slice(18, 24).map((t) => [t, tk(0)])), { harness: { timeout_s: 10800 } }),
        grp('n-off', 'N', rec(11), { harness: {} })];
    groups[groups.length - 1].c.facets.output = ['--reasoning off'];
    const adj = L.difficultyAdjusted(groups);
    const fe = adj.facetEffects, v = adj.models.get('V'), main = adj.get('v-main'), long = adj.get('v-long');
    assert.ok(fe.get('cap:long') < 0, 'reruns of failures read as a negative long-cap effect');
    // the long-cap row enters at its ability less the cap effect (the standard protocol), weighted by its 6 problems
    assert.ok(near(v.theta, (24 * main.theta + 6 * (long.theta - fe.get('cap:long'))) / 30), `${v.theta}`);
    assert.deepEqual(v.settings, [], 'nothing it carries: the standard protocol, KV f16, 128k');
    // a model that only ran with thinking off is reported with thinking off: its one config's number
    const n = adj.models.get('N');
    assert.equal(n.theta, adj.get('n-off').theta);
    assert.deepEqual(n.settings, [['think:off', 1]]);
});

test('"ran the standard protocol" is read from the model\'s rows, not from which of them scored: a refit reads it the same way', async () => {
    const L = await loadLb();
    // U has a 120-min row with no scored task (all excluded, or a bootstrap refit that drew none of its tasks) and a
    // 60-min row: the 60-min results still go to the standard cap through the shared cap:60m effect
    const groups = [...population(), grp('u-60', 'U', rec(13), { harness: { timeout_s: 3600 } }),
        grp('u-std', 'U', { t1: { attempts: 1, credit: null, excluded: true } }),
        grp('p2-60', 'P2', rec(12, TASKS.slice(0, 12)), { harness: { timeout_s: 3600 } })];
    const adj = L.difficultyAdjusted(groups), u = adj.models.get('U');
    assert.equal(adj.get('u-std'), null, 'the standard row has no scored task');
    assert.ok(near(u.theta, adj.get('u-60').theta - adj.facetEffects.get('cap:60m')), `${u.theta}`);
    assert.deepEqual(u.settings, []);
});

test('a bootstrap refit (ranges: false) still reports every model, a model without scored tasks from its configs equally', async () => {
    const L = await loadLb();
    const groups = [...population(), grp('e1', 'E', {}), grp('e2', 'E', {}, { kv: 'q8_0' })];
    const adj = L.difficultyAdjusted(groups, { ranges: false });
    const m = adj.models.get('E');
    assert.ok(m && Number.isFinite(m.theta) && Number.isFinite(m.strength));
    assert.equal(m.lo, null);
    assert.ok(near(m.theta, (adj.get('e1').theta + adj.get('e2').theta) / 2));
    assert.ok(!L.difficultyAdjusted(groups).models.has('E'), 'with ranges, a model without a scored task has no row (as before)');
});
