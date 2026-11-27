'use strict';
// LEADERBOARD ROWS AND THEIR SPEED (2026-11-24, after speedid-1124).
// 1. A ROW'S SPEED COMES FROM THE SERVING CONFIGS THAT SERVED ITS OWN RUNS. A logged request is filed under the plain model
//    key (lib/models.js requestModel: the GGUF it served), while a run of that file on Strata is the `~strata` row, an EXL3
//    run with all experts resident `~resall`, a copy of the file `~file:<hash>`. The Leaderboard took a row's speed from the
//    speedConfigs of its chosen config's catalog models -- so Flash-Next Q4_K_XL (`~strata`), IQ4_XS (`~file:..~strata`) and
//    EXL3 3.05bpw (`~resall`) showed none, and a row whose model holds every request of its file (IQ3_XXS) could take its
//    speed from configs that served OTHER rows' runs (its thinking-off and projection-on configs). Now each catalog config
//    carries `speedServed`: the speedConfigs ids its runs' own requests landed in (lib/tps.js runRequests: the run's window,
//    file and launch -- the requests runSpeed already sums), with the catalog model they are filed under; a row's speed is
//    the fastest of THOSE at its context (>= 20 requests in the band), whatever model holds them, and nothing else.
// 2. THINKING OFF AND PROJECTION ON ARE ROWS OF THEIR OWN (Kyle 11-24 ~22:35: "Those should be separate rows. Those might as
//    well be different models."): a model key part `nothink` / `esp`, or a config whose output flags turn thinking off
//    (`--reasoning off`), is its own Leaderboard row -- strength, range, problems, attempts and speed -- never pooled into
//    the base model + quant row and no longer only "left out" and named on it. Scaffolds, helpers, chat-template and rope
//    variants and declared experiments stay left out, as before. Official entries keep mapping to the base row.
const test = require('node:test');
const { need } = require('./dash');   // the LL-Dash checkout under test
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const M = require('../lib/models');
const TPS = need('lib/tps');

let uiDir = null;
async function ui(rel) {
    if (!uiDir) {
        uiDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-speedrows-'));
        require('./uicopy')(path.join(uiDir, 'ui'), { recursive: true, filter: (s) => !/\.bak/.test(s) });
        fs.writeFileSync(path.join(uiDir, 'package.json'), JSON.stringify({ type: 'module' }));
        if (globalThis.window === undefined) globalThis.window = { addEventListener() {} };
    }
    return import(`file://${path.join(uiDir, 'ui', rel)}`);
}
test.after(() => { if (uiDir) fs.rmSync(uiDir, { recursive: true, force: true }); });

// ---------------------------------------------------------------- lib: which serving configs served a run
const T0 = Date.parse('2026-11-20T10:00:00Z');
const Q = '/x/Strata-0.2.2/queue-serve.sh /x/Strata-0.2.2/strata-ud-q4_k_xl-262k-int8-2xtx.json';
const QNT = '/x/Strata-0.2.11/queue-serve.sh /x/Strata-0.2.11/strata-ud-q4_k_xl-262k-int8-2xtx-nothink.json';
const GGUF = '/data/models/Qwen3.8-Flash-Next/UD-Q4_K_XL/Qwen3.8-Flash-Next-UD-Q4_K_XL-00001-of-00004.gguf';
const reqAt = (t, cmd, extra = {}) => ({ t, modelPath: GGUF, launchCommand: cmd, ctx: 262144, ctxDepth: 32768, promptTokens: 4000, promptTps: 500, genTps: 60, aborted: false, source: 'proxy-record', ...extra });
test('runServed: a run\'s own requests (its window, file and launch), by speed group and the catalog model they are filed under', () => {
    const inRun = [reqAt(T0 + 10000, Q), reqAt(T0 + 20000, Q), reqAt(T0 + 30000, `${Q} --port 8080`)];
    const later = [reqAt(T0 + 3600e3, QNT)];   // another config, after the run: not this run's
    const rows = [...inRun, ...later];
    const tl = TPS.requestTimeline(rows);
    const modelOf = new Map(rows.map((r) => [r, 'local:qwen3.8-flash-next:q4-k-xl']));
    const row = { ran_at: T0, wall_s: 600 };
    const run = { server: { model_path: GGUF } };   // a Strata result records no launch command
    const s = M.runServed(tl, row, run, modelOf);
    assert.deepEqual([...s.values()], [{ model: 'local:qwen3.8-flash-next:q4-k-xl', id: M.strataServingKey(Q, 262144), n: 3 }]);
    assert.equal(M.requestSpeedKey(inRun[0]), M.speedConfigsFor({ _bench: [], _requests: inRun })[0].id, 'the ids are speedConfigsFor\'s');
    assert.equal(M.runServed(tl, { ran_at: T0, wall_s: 600, ran_at_source: 'transcript_mtime' }, run, modelOf), null, 'no recorded start: not placed');
    // summed over a config's runs, most requests first
    const two = M.servedOf([{ served: s }, { served: M.runServed(tl, { ran_at: T0 + 3600e3 - 1000, wall_s: 60 }, run, modelOf) }, { served: null }]);
    assert.deepEqual(two.map((x) => [x.id, x.n]), [[M.strataServingKey(Q, 262144), 3], [M.strataServingKey(QNT, 262144), 1]]);
    assert.equal(M.servedOf([{ served: null }]), null);
});

// ---------------------------------------------------------------- the Leaderboard
const cell = (passes, attempts) => ({ status: passes ? 'pass' : 'fail', solved: passes > 0, excluded: false, attempts, passes, credit: passes / attempts, ran_at: 1790000000000 });
const ALL = ['t1', 't2', 't3', 't4', 't5', 't6', 't7', 't8'];
const tasksOf = (pattern) => Object.fromEntries(ALL.map((t, i) => [t, cell(pattern[i % pattern.length], 1)]));
const cfg = (tasks, o = {}) => ({ key: JSON.stringify([o.bi, o.ctx, o.output, Math.random()]), runner: 'opencode', dirs: ['b'], agg: { attempted: Object.keys(tasks).length, scored: Object.keys(tasks).length },
    facets: { harness: { prompt_level: 'L2', harness_mode: 'agentic', timeout_s: 7200 }, build: { build_info: o.bi || 'Strata 0.1.47', dir: null }, output: o.output || [] },
    prompt_level: 'L2', harness_mode: 'agentic', timeout_s: 7200, n_ctx: o.ctx || 262144, ctx_label: o.ctx === 131072 ? '128k' : '256k', tasks,
    ...(o.served ? { speedServed: o.served } : {}) });
const model = (key, family, quant, configs, speedConfigs = [], suffix = '') => ({ key, display: `${family} ${quant}${suffix}`, family, quant, provider: 'local', efforts: [],
    counts: { qualityTasks: 8, requests: 0 }, quality: {}, configs, speedConfigs });
const sc = (id, label, gen, ctx = 262144, n = 40) => ({ id, configKey: label, serving: 'strata', cards: 2, ctx, at32k: { genTps: gen, prefillTps: gen * 7, n } });
const served = (modelKey, id, n = 100) => ({ model: modelKey, id, n });
const cat = (models, extra = {}) => ({ models, allTaskIds: ALL, diagnosticTaskIds: [], taskTotal: ALL.length, ...extra });
const PLAIN = 'local:qwen3.8-flash-next:q4-k-xl';

test('Leaderboard: a row whose runs sit on a variant model (~strata, ~resall) takes its speed from the configs that served them', async () => {
    const { curatedBoard } = await ui('shared/curated.js');
    // the plain model holds the requests of three serving configs: the one the ~strata runs used, a chat-template copy
    // whose runs are left out (v31), and one no run of this row used
    const plain = model(PLAIN, 'Qwen3.8-Flash-Next', 'Q4_K_XL', [], [
        sc('strata ran', 'Strata-0.2.2 · strata-ud-q4_k_xl-262k-int8-2xtx · 2 cards · 256k', 63.8),
        sc('strata v31', 'Strata-0.2.11 · strata-ud-q4_k_xl-v31-262k · 2 cards · 256k', 90),
        sc('no run', 'Strata-0.2.16 · strata-ud-q4_k_xl-262k · 2 cards · 256k', 99)]);
    const strata = model(`${PLAIN}~strata`, 'Qwen3.8-Flash-Next', 'Q4_K_XL', [cfg(tasksOf([1, 0]), { served: [served(PLAIN, 'strata ran')] })], [], ' (Strata)');
    const v31 = model(`${PLAIN}~strata~v31`, 'Qwen3.8-Flash-Next', 'Q4_K_XL', [cfg(tasksOf([1]), { bi: 'Strata 0.1.57', served: [served(PLAIN, 'strata v31')] })], [], ' (Strata, v31)');
    const b = curatedBoard(cat([plain, strata, v31]));
    assert.equal(b.rows.length, 1, 'the v31 copy is a chat-template variant: left out, as before');
    const r = b.rows[0];
    assert.ok(r.speed, 'before: no speed (the ~strata model has no requests of its own)');
    assert.equal(r.speed.genTps, 63.8, 'the config that served its runs -- not the faster v31 copy (left out) or the config no run used');
    assert.equal(r.speed.config, 'Strata-0.2.2 · strata-ud-q4_k_xl-262k-int8-2xtx · 2 cards · 256k');
    assert.equal(r.speed.model, 'Qwen3.8-Flash-Next Q4_K_XL', 'the model its requests are filed under');
    assert.equal(r.speed.cards, 2);
    assert.match(r.speedNote, /served this row's runs/);
    // the row's runs at ANOTHER context do not answer for its context
    const at128 = model(`${PLAIN}~strata`, 'Qwen3.8-Flash-Next', 'Q4_K_XL', [cfg(tasksOf([1, 0]), { served: [served(PLAIN, 'strata 128k')] })], [], ' (Strata)');
    const plain128 = model(PLAIN, 'Qwen3.8-Flash-Next', 'Q4_K_XL', [], [sc('strata 128k', 'Strata-0.2.2 · x · 2 cards · 128k', 80, 131072)]);
    assert.equal(curatedBoard(cat([plain128, at128])).rows[0].speed, null);
});

test('Leaderboard: thinking off and projection on are rows of their own -- strength, problems, attempts, speed; the base row keeps none of it', async () => {
    const { curatedBoard, curatedKeyOf } = await ui('shared/curated.js');
    const IQ = 'local:qwen3.8-flash-next-gsq-rco:iq3-xxs';
    const fam = 'Qwen3.8-Flash-Next-GSQ-RCO';
    // the plain model holds the requests of all three serving configs (requests never carry the variant)
    const base = model(IQ, fam, 'IQ3_XXS', [cfg(tasksOf([1, 1, 0]), { served: [served(IQ, 'stock')] })], [
        sc('stock', 'Strata-0.2.2 · strata-iq3_xxs-262k · 2 cards · 256k', 98),
        sc('nothink', 'Strata-0.2.11 · strata-iq3_xxs-262k-nothink · 2 cards · 256k', 110),
        sc('esp', 'Strata-0.2.2 · strata-iq3_xxs-262k-esp · 2 cards · 256k', 105)]);
    const nothink = model(`${IQ}~nothink`, fam, 'IQ3_XXS', [cfg(tasksOf([1, 0, 0, 0]), { bi: 'Strata 0.1.57', served: [served(IQ, 'nothink')] })], [], ' (thinking off)');
    const esp = model(`${IQ}~esp`, fam, 'IQ3_XXS', [cfg(tasksOf([0, 1]), { served: [served(IQ, 'esp')] })], [], ' (projection on)');
    // a llama.cpp `--reasoning off` config filed on the base model: thinking off too
    const llOff = cfg(tasksOf([0, 0, 1]), { bi: 'b10499-6d0549831', output: ['--jinja', '--reasoning off'] });
    base.configs.push(llOff);
    // a scaffold that also turns thinking off: a scaffold row is left out, as before
    const jeff = model(`${IQ}~jeff+nothink`, fam, 'IQ3_XXS', [cfg(tasksOf([1]))], [], ' (Jeff-Code + thinking off, guards)');
    const b = curatedBoard(cat([base, nothink, esp, jeff]));
    const by = Object.fromEntries(b.rows.map((r) => [r.label, r]));
    assert.deepEqual(Object.keys(by).sort(), [`${fam} IQ3_XXS`, `${fam} IQ3_XXS (refusal projection on)`, `${fam} IQ3_XXS (thinking off)`]);
    const B = by[`${fam} IQ3_XXS`], N = by[`${fam} IQ3_XXS (thinking off)`], E = by[`${fam} IQ3_XXS (refusal projection on)`];
    // the base row: its own config and speed only; the variants are no longer "left out" on it (they are rows); the scaffold is
    assert.equal(B.speed.genTps, 98, 'not the faster thinking-off (110) or projection-on (105) configs: they served other rows\' runs');
    assert.deepEqual(B.left.map((x) => x.why), ['another agent scaffold']);
    assert.equal(B.problems, 8);
    // the variant rows: their own results, fit and speed
    assert.equal(N.key, 'local|Qwen3.8-Flash-Next-GSQ-RCO|IQ3_XXS~nothink');
    assert.equal(E.key, 'local|Qwen3.8-Flash-Next-GSQ-RCO|IQ3_XXS~esp');
    assert.equal(N.speed.genTps, 110);
    assert.equal(E.speed.genTps, 105);
    assert.equal(E.problems, 8);
    assert.ok(N.strength > 0 && E.strength > 0 && N.lo <= N.strength && N.strength <= N.hi);
    assert.equal(N.otherConfigs, 1, 'the ~nothink model\'s config and the base model\'s --reasoning off config: two configs of the thinking-off row');
    assert.equal(N.modelKey === `${IQ}~nothink` || N.modelKey === IQ, true);
    // curatedKeyOf: the parts, and the scaffold
    assert.deepEqual([curatedKeyOf(nothink).key, curatedKeyOf(nothink).left, curatedKeyOf(nothink).own], ['local|Qwen3.8-Flash-Next-GSQ-RCO|IQ3_XXS~nothink', null, ['nothink']]);
    assert.equal(curatedKeyOf({ ...esp, key: `${IQ}~esp~nothink` }).key, 'local|Qwen3.8-Flash-Next-GSQ-RCO|IQ3_XXS~nothink~esp', 'both: one row, in a fixed order');
    assert.match(curatedKeyOf(jeff).left, /scaffold/);
    assert.match(curatedKeyOf({ ...base, key: `${IQ}~v31` }).left, /template/, 'other protocol variants: still left out');
    assert.equal(curatedKeyOf({ ...base, key: `${IQ}~rdna3tp~nothink` }).key, 'local|Qwen3.8-Flash-Next-GSQ-RCO|IQ3_XXS~nothink', 'deployment parts still pool');
});

test('Leaderboard: runs the request matcher cannot tie to requests keep their own model\'s serving configs -- unless another row\'s runs used them', async () => {
    const { curatedBoard } = await ui('shared/curated.js');
    // hipfire: its results record "/usr/bin/python3 .../hipfire_shim.py ...", its requests ".../hipfire_shim.py ...": no run is
    // tied to a request (speedServed absent), but the serving configs on its own model are its
    const K = 'local:qwen3.8-27b.mq4-xts:unknown';
    const hf = model(K, 'qwen3.8-27b.mq4-xts', null, [cfg(tasksOf([1, 0]), { bi: 'hipfire v0.4.6 165cf0e962', ctx: 131072 })], [
        sc('hf rocm0', 'hipfire-165cf0e962-home · ROCm0 · 128k · KV q8 · MTP', 88.7, 131072), sc('hf rocm1', 'hipfire-165cf0e962-home · ROCm1 · 128k · KV q8 · MTP', 85, 131072)]);
    assert.equal(curatedBoard(cat([hf])).rows[0].speed.genTps, 88.7);
    // ... but a config on that model that a thinking-off row's runs used is that row's
    const off = model(`${K}~nothink`, 'qwen3.8-27b.mq4-xts', null, [cfg(tasksOf([1]), { bi: 'hipfire v0.4.6 165cf0e962', ctx: 131072, served: [served(K, 'hf rocm0')] })], [], ' (thinking off)');
    const b = curatedBoard(cat([hf, off]));
    const by = Object.fromEntries(b.rows.map((r) => [r.key, r]));
    assert.equal(by['local|qwen3.8-27b.mq4-xts|'].speed.genTps, 85, 'ROCm0 served the thinking-off runs: not the base row\'s');
    assert.equal(by['local|qwen3.8-27b.mq4-xts|~nothink'].speed.genTps, 88.7);
});

test('Leaderboard: an official entry still picks the BASE row (official rules unchanged); a variant row never takes it', async () => {
    const { curatedBoard } = await ui('shared/curated.js');
    const K = 'local:qwen3.8-27b:q4-k-xl';
    const base = model(K, 'Qwen3.8-27B', 'Q4_K_XL', [cfg(tasksOf([1, 0]), { bi: 'b11815-b11815-tarball', ctx: 131072 })]);
    const nt = model(`${K}~nothink`, 'Qwen3.8-27B', 'Q4_K_XL', [cfg(tasksOf([1, 1, 0]), { bi: 'b11815-b11815-tarball', ctx: 131072 })], [], ' (thinking off)');
    const probs = Object.fromEntries(['t1', 't2'].map((t) => [t, { passes: 1, attempts: 1, fresh: 1 }]));
    const entry = { set: 'official-v1', id: 'q27', label: 'q27 official', row: 'local|Qwen3.8-27B|Q4_K_XL|llama.cpp:b11815', needed: 6, counted: 2, complete: false, problems: probs, speed: null };
    const set = { status: 'current', problems: ['t1', 't2'], attempts: 3, cap_s: 7200, harness_change_at: null, harness_change: null, note: null };
    const b = curatedBoard(cat([base, nt], { officialBoard: { current: 'official-v1', sets: { 'official-v1': set }, entries: [entry] } }));
    const by = Object.fromEntries(b.rows.map((r) => [r.key, r]));
    assert.equal(by['local|Qwen3.8-27B|Q4_K_XL'].official.id, 'q27');
    assert.equal(by['local|Qwen3.8-27B|Q4_K_XL~nothink'].official, null);
});
