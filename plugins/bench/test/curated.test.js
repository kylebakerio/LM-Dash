'use strict';
// CURATED BOARD (2026-11-22, Kyle: "On our curated table, for now just have one row per given model quant. Do our best to
// compile all the data on any given model for preliminary rows that are mixed composites of our existing data, weighted as
// best we can. These will stand in lieu of and be superceded by official runs when we have them.")
// ui/shared/curated.js curatedBoard: one row per model + quant; deployment variants pooled, protocol variants left out and
// named; plain L2 / L3 prompts, active tasks, no +bonus; each problem once at its pass rate; the Results page's 2PL fit for
// the headline; speed never pooled (the fastest single serving config, named); an official row (lib/officialboard.js, the
// `official-<set>-` battery dirs) supersedes the preliminary one, which is kept without the official runs.
const test = require('node:test');
const { need } = require('./dash');   // the LL-Dash checkout under test
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

let uiDir = null;
async function ui(rel) {
    if (!uiDir) {
        uiDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-curated-'));
        require('./uicopy')(path.join(uiDir, 'ui'), { recursive: true, filter: (s) => !/\.bak/.test(s) });
        fs.writeFileSync(path.join(uiDir, 'package.json'), JSON.stringify({ type: 'module' }));
        if (globalThis.window === undefined) globalThis.window = { addEventListener() {} };
    }
    return import(`file://${path.join(uiDir, 'ui', rel)}`);
}
test.after(() => { if (uiDir) fs.rmSync(uiDir, { recursive: true, force: true }); });

// ---------------------------------------------------------------- a small catalog
const cell = (passes, attempts, ran = 1790000000000) => ({ status: passes ? 'pass' : 'fail', solved: passes > 0, excluded: false, attempts, passes, credit: passes / attempts, ran_at: ran });
const cfg = (tasks, extra = {}) => ({ key: JSON.stringify(extra.key || Math.random()), facets: { harness: { prompt_level: extra.pl ?? 'L2', harness_mode: 'agentic', timeout_s: extra.cap || 7200 }, build: { build_info: extra.bi === undefined ? 'b10499-6d0549831' : extra.bi, dir: extra.dir || 'llama.cpp/build-all' }, output: extra.output || ['--jinja'] },
    prompt_level: extra.pl ?? 'L2', harness_mode: 'agentic', timeout_s: extra.cap || 7200, n_ctx: extra.ctx || 131072, ctx_label: extra.ctxLabel || '128k', runner: 'opencode',
    dirs: extra.dirs || ['some-battery'], agg: { attempted: Object.keys(tasks).length, scored: Object.keys(tasks).length }, tasks });
const model = (key, family, quant, configs, extra = {}) => ({ key, display: `${family} ${quant || ''}`.trim() + (extra.suffix || ''), family, quant, provider: extra.provider || 'local', efforts: extra.efforts || [],
    counts: { qualityTasks: 1, requests: 0 }, quality: {}, configs, speedConfigs: extra.speedConfigs || [] });
// 8 active problems at L2 (t1..t8) plus their L3 copies; t9 is retired (not in allTaskIds), d1 diagnostic
const ALL = ['t1', 't2', 't3', 't4', 't5', 't6', 't7', 't8', 't1+bonus', 'd1'];
const cat = (models, extra = {}) => ({ models, allTaskIds: ALL, diagnosticTaskIds: ['d1'], taskTotal: 9, ...extra });
const strongTasks = { t1: cell(1, 1), t2: cell(1, 1), t3: cell(1, 1), t4: cell(1, 1), t5: cell(1, 1), t6: cell(0, 1) };
const weakTasks = { t1: cell(1, 1), t2: cell(0, 1), t3: cell(0, 1), t4: cell(1, 1), t5: cell(0, 1), t6: cell(0, 1) };

/** A catalog's board, strongest first, with what it was prepared from. */
const curatedRows = (C, catalog) => ({ rows: C.curatedBoard(catalog).rows, P: C.curatedPrepare(catalog) });

test('curatedKeyOf: deployment parts pool into the model + quant row; protocol parts are left out, named; unknown parts are flagged', async () => {
    const { curatedKeyOf } = await ui('shared/curated.js');
    const k = (key, f = 'Qwen3.8-27B', q = 'Q4_K_XL', extra = {}) => curatedKeyOf({ key, family: f, quant: q, provider: 'local', ...extra });
    for (const key of ['local:qwen3.8-27b:q4-k-xl', 'local:qwen3.8-27b:q4-k-xl~strata', 'local:qwen3.8-27b:q4-k-xl~rv:tensor-split-two-xtx',
        'local:qwen3.8-27b:q4-k-xl~rv:ctx229k', 'local:qwen3.8-27b:q4-k-xl~file:fb3b9ba9~strata', 'local:qwen3.8-27b:q4-k-xl~opencode2']) {
        const id = k(key);
        assert.equal(id.key, 'local|Qwen3.8-27B|Q4_K_XL', key);
        assert.equal(id.left, null, key);
        assert.equal(id.label, 'Qwen3.8-27B Q4_K_XL');
    }
    assert.deepEqual(k('local:x:q~rdna3tp~norefill~nockpt').deploy, ['rdna3tp', 'norefill', 'nockpt'], 'Strata fork knobs are deployment');
    // thinking off and refusal projection on: rows of their own (Kyle 11-24 ~22:35 "Those should be separate rows"; was: left out)
    assert.deepEqual([k('local:x:q~nothink').key, k('local:x:q~nothink').label, k('local:x:q~nothink').left], ['local|Qwen3.8-27B|Q4_K_XL~nothink', 'Qwen3.8-27B Q4_K_XL (thinking off)', null]);
    assert.match(k('local:x:q~rv:review-swift').left, /declared experiment/);
    assert.match(k('local:x:q~helper:qwen3.8-27b').left, /helper/);
    assert.match(k('local:x:q~jeff+nothink').left, /scaffold/);
    assert.deepEqual([k('local:x:q~esp').key, k('local:x:q~esp').label, k('local:x:q~esp').left], ['local|Qwen3.8-27B|Q4_K_XL~esp', 'Qwen3.8-27B Q4_K_XL (refusal projection on)', null]);
    assert.match(k('local:x:q~v31').left, /template/);
    assert.match(k('local:x:q~mystery').left, /unclassified/, 'a part nobody classified never pools silently');
    // cloud: ONE row per model (Kyle 11-23: "Don't split opus medium and opus high"); its efforts are configs; an advisor or other scaffold is left out
    const c = (key, f, efforts) => curatedKeyOf({ key, family: f, provider: 'cloud', efforts });
    assert.equal(c('cloud:anthropic:claude-opus-5-5@high/solo', 'Claude Opus 5.5', ['high']).key, 'cloud|Claude Opus 5.5');
    assert.equal(c('cloud:anthropic:claude-opus-5-5@medium/solo', 'Claude Opus 5.5', ['medium']).key, 'cloud|Claude Opus 5.5', 'medium and high: one row');
    assert.equal(c('cloud:anthropic:claude-opus-5-5@high/solo', 'Claude Opus 5.5', ['high']).label, 'Claude Opus 5.5');
    assert.equal(c('cloud:anthropic:claude-opus-5-5@high/solo', 'Claude Opus 5.5', ['high']).effort, 'high');
    assert.equal(c('cloud:google:gemini-3.8-flash@low', 'Gemini 3.8 Flash', ['low']).left, null);
    assert.match(c('cloud:anthropic:claude-haiku-5-5@medium/solo+advisor:claude-sonnet-5-5', 'Claude Haiku 5.5', ['medium']).left, /advisor/);
    assert.equal(c('cloud:anthropic:claude-opus-5', 'Claude Opus 5', []).key, 'cloud|Claude Opus 5');
});

test('curatedBoard: ONE row per model, showing ONE config (the strongest); configs never pool; cards / builds of one version do', async () => {
    const { curatedBoard } = await ui('shared/curated.js');
    const A = model('local:qwen3.8-27b:q4-k-xl', 'Qwen3.8-27B', 'Q4_K_XL', [
        cfg({ t1: cell(10, 10), t2: cell(0, 1), 't1+bonus': cell(1, 1), t9: cell(1, 1), d1: cell(1, 1), 't3@L3': cell(1, 2) }, { ctxLabel: '128k' }),
        cfg({ t4: cell(1, 1), t5: cell(0, 1) }, { pl: 'L2+careful-tone' }),                       // a prompt setup: another config (11-30: it was left out)
        cfg({ t6: cell(1, 1) }, { output: ['--jinja', '--reasoning off'] }),                       // thinking off: the thinking-off row (11-24)
        cfg({ t4: cell(1, 1) }, { dir: 'llama.cpp/build-cuda', cap: 14400 }),                     // same version + context, other cards / cap: the SAME config
        cfg({ t2: cell(1, 1), t7: cell(0, 2) }, { ctx: 262144, ctxLabel: '256k' }),               // another CONTEXT: another config
    ]);
    const S = model('local:qwen3.8-27b:q4-k-xl~strata', 'Qwen3.8-27B', 'Q4_K_XL', [cfg({ t8: cell(1, 1) }, { bi: 'Strata 0.1.62', dir: null })]);   // another ENGINE: another config
    const N = model('local:qwen3.8-27b:q4-k-xl~nothink', 'Qwen3.8-27B', 'Q4_K_XL', [cfg({ t8: cell(1, 1) })], { suffix: ' (thinking off)' });
    const b = curatedBoard(cat([A, S, N]));
    assert.equal(b.rows.length, 2, 'one row per model + quant, whatever its engines and contexts -- and its thinking-off row (11-24)');
    const r = b.rows.find((x) => x.label === 'Qwen3.8-27B Q4_K_XL');
    const off = b.rows.find((x) => x.label === 'Qwen3.8-27B Q4_K_XL (thinking off)');
    assert.equal(off.key, 'local|Qwen3.8-27B|Q4_K_XL~nothink');
    assert.equal(off.otherConfigs, 1, 'the ~nothink model\'s config and the base model\'s --reasoning off config: two configs of that row');
    assert.equal(off.problems, 1);
    assert.equal(r.kind, 'preliminary');
    assert.equal(r.label, 'Qwen3.8-27B Q4_K_XL', 'the row is the model; the config is beneath it');
    assert.equal(r.chosenBy, 'strongest');
    assert.equal(r.config.label, 'llama.cpp b10499 · 128k');
    assert.equal(r.otherConfigs, 3, 'the 256k, the Strata and the careful-tone configs live on the Solve map and the model page');
    // the chosen config only: t1 (10/10), t2 (0/1), t3@L3 (1/2), t4 (1/1, other cards) -- never t7 / the 256k t2 / t8 (other configs)
    assert.equal(r.problems, 4);
    assert.equal(r.attempts, 10 + 1 + 2 + 1);
    assert.equal(r.rawRate, (1 + 0 + 0.5 + 1) / 4, 'each problem once, and no other config\'s result in it');
    assert.ok(r.strength > 0 && r.strength < 100 && r.lo <= r.strength && r.strength <= r.hi);
    assert.deepEqual(r.mix.engines, ['llama.cpp/build-all', 'llama.cpp/build-cuda'], 'cards / builds of ONE version pool inside a config');
    assert.deepEqual(r.mix.contexts, ['128k']);
    assert.deepEqual(r.mix.caps.sort(), ['120 min', '240 min']);
    assert.equal(r.modelKey, 'local:qwen3.8-27b:q4-k-xl', 'the model page the row links to');
    assert.equal(r.left.length, 0, 'thinking off is a row now, not a left-out variant');
    assert.equal(b.total, 9);
    assert.equal(b.set, null);
    assert.match(b.method, /ONE config/);
});

test('curatedBoard: a cloud model is one row; its efforts are configs and the row shows one (Kyle 11-23: opus medium and high)', async () => {
    const { curatedBoard } = await ui('shared/curated.js');
    const hi = model('cloud:anthropic:claude-opus-5-5@high/solo', 'Claude Opus 5.5', null, [cfg({ t1: cell(1, 1), t2: cell(1, 1), t3: cell(1, 1), t4: cell(0, 1) })], { provider: 'cloud', efforts: ['high'] });
    const med = model('cloud:anthropic:claude-opus-5-5@medium/solo', 'Claude Opus 5.5', null, [cfg({ t1: cell(1, 1), t2: cell(1, 1) })], { provider: 'cloud', efforts: ['medium'] });
    hi.configs[0].effort = 'high'; med.configs[0].effort = 'medium';
    const b = curatedBoard(cat([hi, med]));
    assert.equal(b.rows.length, 1);
    assert.equal(b.rows[0].label, 'Claude Opus 5.5');
    assert.equal(b.rows[0].effort, 'high', 'the effort with the most problems');
    assert.equal(b.rows[0].problems, 4, 'high\'s own results, never pooled with medium\'s');
    assert.equal(b.rows[0].otherConfigs, 1);
});

test('curatedEngineOf: the engine VERSION of a config -- Strata by install, Maya by version, Avalon by commit, llama.cpp by build', async () => {
    const { curatedEngineOf } = await ui('shared/curated.js');
    const e = (bi, dir = null, family = 'Qwen3.8-Flash-Next') => curatedEngineOf({ facets: { build: { build_info: bi, dir } } }, { family, provider: 'local' });
    assert.deepEqual(e('Strata 0.1.62'), { key: 'strata:0.1.62', label: 'Strata 0.2.16', reported: 'Strata 0.1.62' });
    assert.equal(e('Strata 0.1.47').label, 'Strata 0.2.2');
    assert.equal(e('Strata 0.1.59.1').label, 'Strata 0.2.13.1', 'the -rocm10.1 build of an install is the same version');
    assert.equal(e('Strata 0.1.49.1').label, 'Strata rdna3 fork fa5c621d7a');
    assert.equal(e('Strata 0.1.44.1').label, 'Strata 0.1.44.1');
    assert.equal(e('Strata 0.1.44.1', null, 'Qwen3.8-Flash-Next-EXL3-4.05bpw-h6-ng6').label, 'Strata EXL3 fork 5df35309ed', 'EXL3 weights run only on the EXL3 fork, which reports 0.1.44.1');
    assert.equal(e('Strata 0.1.99').label, 'Strata (reports 0.1.99)', 'an unmapped version is named as it reports itself');
    assert.deepEqual(e('Maya engine 1.1.73'), { key: 'maya:1.1.73', label: 'Maya v1.1.73', reported: 'Maya engine 1.1.73' });
    assert.notEqual(e('Maya engine 1.1.70').key, e('Maya engine 1.1.73').key);
    assert.deepEqual(e('b12359-762a3dae8', 'avalon-762a3dae8-rocm10.1/build'), { key: 'avalon:762a3dae8', label: 'Avalon 762a3dae8', reported: 'b12359-762a3dae8' });
    assert.equal(e('b12237-8c4e4753c', 'Avalon-main/build').key, 'avalon:8c4e4753c');
    assert.deepEqual(e('b10499-6d0549831', 'llama.cpp/build-all'), { key: 'llama.cpp:b10499-6d0549831', label: 'llama.cpp b10499', reported: 'b10499-6d0549831' });
    assert.equal(e('b10499-6d0549831', 'llama.cpp/build-cuda').key, 'llama.cpp:b10499-6d0549831', 'another backend / card build of one version: one key');
    // the moecache fork at commit 06cad0b, from four build dirs: one version
    const moe = ['llama-rpc/moecache-06cad0b', 'llama.cpp-moecache/build-all', 'llama-official/build-moecache-cuda13', 'llama.cpp/build-cuda'].map((d) => e('b300-06cad0b', d));
    assert.equal(new Set(moe.map((x) => x.key)).size, 1);
    assert.equal(moe[0].label, 'llama.cpp moecache 06cad0b');
    // b11815 as a tarball build and as the laptop's "b0-unknown" CUDA build: one version
    assert.equal(e('b11815-b11815-tarball', 'llama.cpp-b11815/build-hip').key, e('b0-unknown', 'llama-rpc/b11815-cuda13').key);
    assert.equal(e('b11815-b11815-tarball', 'llama.cpp-b11815/build-hip').label, 'llama.cpp b11815');
    assert.equal(e('b10709-9a9394a89', 'llama-rpc/prism-b10709-cuda').label, 'prism b10709');
    assert.equal(e('b10998-ca1426903', 'llama.cpp-u144/build-hip').label, 'llama.cpp b10998');
    assert.deepEqual(e(null, 'llama.cpp/build-next'), { key: 'unknown:llama.cpp/build-next', label: 'build unknown (llama.cpp/build-next)', reported: null }, 'no build recorded: kept apart, never guessed');
    assert.equal(e('hipfire v0.4.6 165cf0e962 (gfx1100 ...)').label, 'hipfire v0.4.6');
    assert.equal(curatedEngineOf({ facets: {} }, { provider: 'cloud' }), null, 'a cloud model has no engine of ours');
});

test('curatedBoard: rows that ran different problems sit on the fit\'s one scale, strongest first', async () => {
    const { curatedBoard } = await ui('shared/curated.js');
    const S = model('local:strong:q8', 'Strong', 'Q8', [cfg(strongTasks)]);
    const W = model('local:weak:q2', 'Weak', 'Q2', [cfg(weakTasks)]);
    const C = model('cloud:anthropic:claude-x@high/solo', 'Claude X', null, [cfg({ t1: cell(1, 1), t2: cell(1, 1), t3: cell(1, 1), t4: cell(1, 1), t5: cell(1, 1), t6: cell(1, 1) })], { provider: 'cloud', efforts: ['high'] });
    const b = curatedBoard(cat([W, S, C]));
    assert.deepEqual(b.rows.map((r) => r.label), ['Claude X', 'Strong Q8', 'Weak Q2']);
    assert.ok(b.rows[0].strength > b.rows[1].strength && b.rows[1].strength > b.rows[2].strength);
});

test('curatedBoard: speed is never pooled -- the fastest single serving config, by name', async () => {
    const { curatedBoard } = await ui('shared/curated.js');
    const sc = (id, gen, n = 50) => ({ id, configKey: id, at32k: { genTps: gen, prefillTps: 500, n } });
    const A = model('local:m:q4', 'M', 'Q4', [cfg(strongTasks)], { speedConfigs: [sc('llama 1 card', 40), sc('llama 2 cards', 30)] });
    const A2 = model('local:m:q4~rv:tensor-split-two-xtx', 'M', 'Q4', [cfg(weakTasks, { dir: 'llama.cpp/build-all' })], { speedConfigs: [sc('two cards split', 55), sc('split thin', 99, 3)] });
    // which serving configs served the row's runs (lib/models.js speedServed; 11-24): a config that served a left-out variant's
    // runs (here a helper pair, on the same file) never counts for the row
    A.speedConfigs.push(sc('helper pair', 70));
    A.configs[0].speedServed = [{ model: 'local:m:q4', id: 'llama 1 card', n: 9 }, { model: 'local:m:q4', id: 'llama 2 cards', n: 9 }];
    A2.configs[0].speedServed = [{ model: 'local:m:q4~rv:tensor-split-two-xtx', id: 'two cards split', n: 9 }, { model: 'local:m:q4~rv:tensor-split-two-xtx', id: 'split thin', n: 3 }];
    const H = model('local:m:q4~helper:x', 'M', 'Q4', [{ ...cfg(weakTasks), speedServed: [{ model: 'local:m:q4', id: 'helper pair', n: 9 }] }]);
    const r = curatedBoard(cat([A, A2, H])).rows[0];
    assert.equal(r.speed.genTps, 55, 'the fastest config with enough requests (not 99 from 3 requests, not an average, not 70 that served the helper pair\'s runs)');
    assert.equal(r.speed.config, 'two cards split');
    assert.equal(r.speed.band, '32k');
    assert.match(r.speedNote, /never pooled/);
});

test('curatedBoard: a COMPLETE official entry supersedes the preliminary row; one still filling shows as in progress', async () => {
    const { curatedBoard } = await ui('shared/curated.js');
    const sc = (id, gen) => ({ id, configKey: id, at32k: { genTps: gen, prefillTps: 500, n: 50 } });
    const A = model('local:qwen3.8-27b:q4-k-xl', 'Qwen3.8-27B', 'Q4_K_XL', [cfg(weakTasks), cfg({ t1: cell(1, 1), t2: cell(0, 1), ...Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`u${i + 1}`, cell(0, 1)])) }, { bi: 'b11815-b11815-tarball', dir: 'llama.cpp-b11815/build-hip' })],   // the entry's own engine (it stands for that config), and another past the evidence bar
        { speedConfigs: [sc('some 27B config', 40)] });
    const B = model('local:other:q8', 'Other', 'Q8', [cfg(strongTasks)], { speedConfigs: [sc('other config', 30)] });
    A.configs[0].speedServed = [{ model: A.key, id: 'some 27B config', n: 50 }];   // the serving configs its runs used (11-24)
    B.configs[0].speedServed = [{ model: B.key, id: 'other config', n: 50 }];
    const probs = (o) => Object.fromEntries(Object.entries(o).map(([k, [passes, attempts, fresh]]) => [k, { passes, attempts, fresh }]));
    const set = { status: 'current', problems: ['t1', 't2', 't3', 't4'], attempts: 3, cap_s: 7200, harness_change_at: '2026-11-21T23:00:00Z', harness_change: 'compaction reserve 22k, overflow retry', note: null };
    const entry = (row, problems, extra = {}) => ({ set: 'official-v1', id: row, label: row + ' official', row, needed: 12, counted: Object.values(problems).reduce((s, p) => s + p.attempts, 0),
        complete: Object.values(problems).every((p) => p.attempts >= 3), problems, score: Object.values(problems).reduce((s, p) => s + p.passes, 0) / 12,
        leveraged: 9, fresh: 3, atCap: 1, from: '2026-10-20T00:00:00Z', to: '2026-11-23T00:00:00Z', predates: 9, freshBatteries: ['official-v1-x-l2-pass3-20261122'], speed: null, ...extra });
    const complete = entry('local|Qwen3.8-27B|Q4_K_XL|llama.cpp:b10499-6d0549831', probs({ t1: [3, 3, 1], t2: [1, 3, 1], t3: [2, 3, 1], t4: [0, 3, 0] }));
    const filling = entry('local|Other|Q8|llama.cpp:b10499-6d0549831', probs({ t1: [3, 3, 0], t2: [1, 2, 0], t3: [0, 0, 0], t4: [0, 0, 0] }));
    const b = curatedBoard(cat([A, B], { allTaskIds: [...ALL, ...Array.from({ length: 9 }, (_, i) => `u${i + 1}`)], officialBoard: { current: 'official-v1', sets: { 'official-v1': set, 'official-v2': { status: 'draft', problems: ['t1'], attempts: 3, note: 'later' } }, entries: [complete, filling] } }));
    const r = b.rows.find((x) => x.key === 'local|Qwen3.8-27B|Q4_K_XL');
    assert.equal(r.kind, 'official');
    assert.equal(r.setId, 'official-v1');
    assert.equal(r.setScore, 6 / 12);
    assert.equal(r.attempts, 12);
    assert.ok(r.strength > 0);
    assert.equal(r.speed, null, 'no fresh-run speed yet: no speed (never the pooled or fastest-config figure)');
    assert.match(r.speedNote, /no fresh official-v1 runs/);
    assert.ok(r.superseded && r.superseded.kind === 'preliminary' && r.superseded.speed.config === 'some 27B config');
    assert.deepEqual([r.superseded.problems, r.superseded.engine], [11, 'llama.cpp b11815'], 'the config the entry does not stand for');
    const o = b.rows.find((x) => x.key === 'local|Other|Q8');
    assert.equal(o.kind, 'preliminary', 'an entry still filling never supersedes');
    assert.equal(o.official.counted, 5);
    assert.equal(o.official.needed, 12);
    assert.equal(o.speed.config, 'other config');
    assert.equal(b.set.id, 'official-v1');
    assert.deepEqual(b.drafts, [{ id: 'official-v2', problems: 1, note: 'later' }]);
    // an official entry's own speed (from its fresh runs) is the one shown
    const withSpeed = entry('local|Qwen3.8-27B|Q4_K_XL|llama.cpp:b10499-6d0549831', complete.problems, { speed: { band: '32k', genTps: 33.3, prefillTps: 400, n: 12, config: 'X -- its official-v1 runs' } });
    const b2 = curatedBoard(cat([A, B], { officialBoard: { current: 'official-v1', sets: { 'official-v1': set }, entries: [withSpeed] } }));
    assert.equal(b2.rows.find((x) => x.kind === 'official').speed.genTps, 33.3);
});

test('the speed cell of an official row says how many cards: "1 card · <config>", never "[object Object] cards" (Kyle 12-01); the stored field keeps its records', async () => {
    const C = await ui('shared/curated.js');
    const page = fs.readFileSync(path.join(__dirname, '..', 'ui', 'models', 'index.js'), 'utf8');
    const src = (name) => { const m = new RegExp(`\n        const ${name} = ([\\s\\S]*?);\n        (?:const|//)`).exec(page); assert.ok(m, name); return m[1]; };
    // the page's own cell and lead
    const { cell: speedCell, lead } = new Function('esc', 'n1', `const cardsLead = ${src('cardsLead')}; const speedCell = ${src('speedCell')}; return { cell: speedCell, lead: cardsLead };`)((x) => String(x), (v) => v.toFixed(1));
    const set = { status: 'current', problems: ['t1', 't2', 't3', 't4', 't5', 't6'], attempts: 1, cap_s: 7200, note: null };
    const problems = Object.fromEntries(Object.entries(strongTasks).map(([t, c]) => [t, { passes: c.passes, attempts: 1, fresh: 1 }]));
    const rec = (card, g) => ({ card, band: '32k', genTps: g, prefillTps: 500, n: 20 });
    const at = (cards, extra = {}) => {
        const speed = cards && { band: '32k', genTps: cards[0].genTps, prefillTps: 500, n: 20, card: cards[0].card, config: `cfg -- its official-v1 runs on ${cards[0].card}`, cards, ...extra };
        const e = { set: 'official-v1', id: 'x', label: 'x official', row: 'local|M|Q4|nowhere', needed: 6, counted: 6, complete: true, problems, score: 5 / 6, leveraged: 0, fresh: 6, atCap: 0, from: null, to: null, predates: null, freshBatteries: ['some-battery'], speed };
        const r = C.curatedBoard(cat([model('local:m:q4', 'M', 'Q4', [cfg(strongTasks)])], { officialBoard: { current: 'official-v1', sets: { 'official-v1': set }, entries: [e] } })).rows[0];
        assert.equal(r.kind, 'official');
        if (speed) assert.deepEqual(r.official.speed.cards, cards, 'the stored field as it was');
        return r;
    };
    const text = (r) => speedCell(r).replace(/<[^>]*>/g, '');
    for (const [cards, says] of [[[rec('ROCm1', 89.6)], '1 card · cfg'], [[rec('ROCm0,ROCm1', 32.4)], '2 cards · cfg'], [[rec('LAPTOP4090,LAPTOP3060', 29.8)], '2 cards · cfg'], [[rec('laptop-3060', 29)], '1 card · cfg'], [[rec('ROCm0, ROCm0', 30)], '1 card · cfg'],
        // a config whose passes ran on two cards, one at a time: the figure shown is the first record's, so its one card
        [[rec('laptop-3060', 20), rec('laptop-4090', 40)], '1 card · cfg'], [[rec('card unknown', 20)], 'cards not known · cfg']]) {
        const r = at(cards), html = speedCell(r);
        assert.ok(!html.includes('[object Object]'), html); assert.ok(!/undefined/.test(html), html);
        assert.ok(text(r).includes(says), `${cards.map((c) => c.card).join(' + ')}: ${text(r)}`);
        assert.ok(!lead(r.speed).includes('[object Object]'), 'the drawer\'s line too');
        assert.equal(typeof r.speed.cards === 'number' || r.speed.cards === null, true);
    }
    assert.equal(at(null).speed, null);
    // a serving config's count is a number already: as before
    assert.match(lead({ cards: 2 }), />2 cards</); assert.match(lead({ cards: null }), /cards not known/); assert.equal(lead({ config: 'x' }), '');
    assert.equal(C.speedCards({ cards: 2 }), 2); assert.equal(C.speedCards({ cards: null }), null); assert.equal(C.speedCards({ config: 'x' }), undefined); assert.equal(C.speedCards({ cards: [] }), null);
});

test('curatedBoard: what an official row superseded is the strongest config it does NOT stand for, never the official runs again; none when there is no other (Kyle 12-01: Avalon\'s 69.0 listed twice)', async () => {
    const C = await ui('shared/curated.js');
    const set = { status: 'current', problems: ['t1', 't2', 't3', 't4', 't5', 't6'], attempts: 1, cap_s: 7200, note: null };
    const probs = Object.fromEntries(Object.entries(strongTasks).map(([t, c]) => [t, { passes: c.passes, attempts: 1, fresh: 1 }]));
    const e = (id, dir, o = {}) => ({ set: 'official-v1', id, label: `${id} official`, row: 'local|M|Q4|nowhere', needed: 6, counted: 6, complete: true, problems: probs, score: 5 / 6, leveraged: 0, fresh: 6, atCap: 0, from: null, to: null, predates: null, freshBatteries: [dir], speed: null, ...o });
    // X holds the official runs (and one more problem, as Avalon's did); Y and Z are other configs, Z the weaker; X is the strongest of all
    const X = cfg({ ...strongTasks, t7: cell(1, 1) }, { pl: 'L2+docs', dirs: ['official-x'] });
    const ids = [...ALL, ...Array.from({ length: 6 }, (_, i) => `u${i + 1}`)], fails = (n) => Object.fromEntries(ids.filter((t) => /^[tu]\d$/.test(t)).slice(0, n).map((t) => [t, cell(0, 1)]));   // past the evidence bar (10 problems)
    const Y = cfg({ ...fails(12), t1: cell(1, 1), t2: cell(1, 1) }, { pl: 'L2+docs+sysprompt-v1-2+taskdriver-v4.2', dirs: ['y-run'] });
    const Z = cfg(fails(12), { pl: 'L2+docs+sysprompt-v1-1+taskdriver-v4.1', dirs: ['z-run'] });
    const B = model('local:other:q8', 'Other', 'Q8', [cfg(weakTasks)]);   // another row, untouched
    const brd = (entries) => ({ current: 'official-v1', sets: { 'official-v1': set }, entries });
    const at = (configs, entries) => curatedRows(C, cat([model('local:m:q4', 'M', 'Q4', configs), B], { officialBoard: brd(entries), allTaskIds: ids }));
    const curated = at([X, Y, Z], [e('x', 'official-x')]), r = curated.rows[0];
    assert.equal(r.kind, 'official');
    assert.ok(r.superseded, 'the other configs');
    assert.match(r.superseded.config.label, /v1\.2 \+ driver v4\.2/, 'the stronger of the two others');
    assert.equal(r.superseded.problems, 12); assert.equal(r.superseded.kind, 'preliminary');
    assert.ok(r.superseded.strength < r.strength - 1, `${r.superseded.strength} is not the official ${r.strength} again`);
    assert.ok(!curated.P.replaced.has(r.superseded.fitKey));
    // only the config the entry stands for: nothing was superseded
    const alone = at([X], [e('x', 'official-x')]).rows[0];
    assert.equal(alone.kind, 'official'); assert.equal(alone.superseded, null);
    // another config with no scored cells (a run that counted nothing) is none either
    const empty = { ...Y, tasks: { t1: { ...cell(0, 1), excluded: true, credit: null } } };
    assert.equal(at([X, empty], [e('x', 'official-x')]).rows[0].superseded, null);
    // two ready entries on one row: neither's config is what was superseded, whichever of them the row shows
    const two = at([X, Y, Z], [e('x', 'official-x'), e('y', 'y-run', { problems: Object.fromEntries(Object.keys(weakTasks).map((t) => [t, { passes: 0, attempts: 1 }])) })]).rows[0];
    assert.equal(two.official.id, 'x'); assert.match(two.superseded.config.label, /v1\.1 \+ driver v4\.1/);
    assert.equal(at([X, Y], [e('x', 'official-x'), e('y', 'y-run')]).rows[0].superseded, null);
    // a row with no official entry has none, as before
    assert.equal(at([X, Y, Z], []).rows.find((x) => x.key === 'local|M|Q4').superseded, undefined);
});

test('curatedBoard: a superseded row meets the board\'s own evidence rule (10 scored problems and a quarter of the most-tested config\'s), with no fallback: a thin config is none (12-01: Inkling\'s 51.2 on 5 problems)', async () => {
    const C = await ui('shared/curated.js');
    const ids = Array.from({ length: 60 }, (_, i) => `q${i + 1}`);
    const some = (n, passes) => Object.fromEntries(ids.slice(0, n).map((t, i) => [t, cell(i < passes ? 1 : 0, 1)]));
    const X = cfg(some(12, 6), { pl: 'L2+docs', dirs: ['official-x'] });
    const set = { status: 'current', problems: ids.slice(0, 12), attempts: 1, cap_s: 7200, note: null };
    const e = { set: 'official-v1', id: 'x', label: 'x official', row: 'local|M|Q4|nowhere', needed: 12, counted: 12, complete: true, score: 0.5, leveraged: 0, fresh: 12, atCap: 0, from: null, to: null, predates: null, freshBatteries: ['official-x'], speed: null,
        problems: Object.fromEntries(ids.slice(0, 12).map((t, i) => [t, { passes: i < 6 ? 1 : 0, attempts: 1, fresh: 1 }])) };
    const other = (n, passes, v) => cfg(some(n, passes), { pl: `L2+docs+sysprompt-v${v}+taskdriver-v4`, dirs: [`other-${v}`] });
    const sup = (...others) => curatedRows(C, { ...cat([model('local:m:q4', 'M', 'Q4', [X, ...others])], { officialBoard: { current: 'official-v1', sets: { 'official-v1': set }, entries: [e] } }), allTaskIds: ids }).rows[0].superseded;
    assert.equal(sup(other(5, 5, 1)), null, '5 of 5 solved, but 5 problems');
    assert.equal(sup(other(9, 9, 1)), null, '9 is not 10');
    assert.equal(sup(other(12, 4, 2)).problems, 12);
    assert.equal(sup(other(5, 5, 1), other(12, 4, 2)).problems, 12, 'the thin one beside it does not win, however lucky');
    assert.equal(sup(other(12, 12, 1), other(60, 20, 2)).problems, 60, '12 is under a quarter of 60');
    assert.equal(sup(other(5, 5, 1), other(9, 3, 2)), null, 'none of several');
    assert.equal(sup(other(10, 1, 1)).problems, 10);
});

test('the superseded row is where the page says it: the detail line names its config, and the switch is offered only where there is one', () => {
    const page = fs.readFileSync(path.join(__dirname, '..', 'ui', 'models', 'index.js'), 'utf8');
    const draw = page.slice(page.indexOf('function drawCurated('), page.indexOf('function openTask('));
    assert.ok(!/without the official runs/.test(draw), 'it is another config\'s own runs, not the same runs less the official ones');
    assert.match(draw, /\$\{r\.superseded \? li\('preliminary \(superseded\)', `strength \$\{n1\(r\.superseded\.strength\)\} on \$\{r\.superseded\.problems\} problems: \$\{esc\(r\.superseded\.config\.label\)\}/);
    assert.match(draw, /const anySuperseded = B\.rows\.some\(\(r\) => r\.superseded\)/); assert.match(draw, /\$\{anySuperseded \? `<label[^`]*cu-superseded/);
    assert.ok(!/preliminary composite an official entry superseded/.test(draw));
});

test('curatedBoard: a model with an official entry shows THAT config, even when another has more problems', async () => {
    const { curatedBoard } = await ui('shared/curated.js');
    const A = model('local:qwen3.8-27b:q4-k-xl', 'Qwen3.8-27B', 'Q4_K_XL', [
        cfg({ t1: cell(1, 1), t2: cell(1, 1), t3: cell(1, 1), t4: cell(1, 1), t5: cell(1, 1) }, { bi: 'b10499-6d0549831' }),          // most problems
        cfg({ t1: cell(1, 1), t2: cell(0, 1) }, { bi: 'b11815-b11815-tarball', dir: 'llama.cpp-b11815/build-hip' }),                  // the official entry's engine
    ]);
    const set = { status: 'current', problems: ['t1', 't2'], attempts: 3, cap_s: 7200, note: null };
    const e = { set: 'official-v1', id: 'q27', label: 'q27 official', row: 'local|Qwen3.8-27B|Q4_K_XL|llama.cpp:b11815', needed: 6, counted: 2, complete: false,
        problems: { t1: { passes: 1, attempts: 1 }, t2: { passes: 0, attempts: 1 } }, score: 1 / 6, filter: { n_ctx: [128000, 131072], kv: null } };
    const r = curatedBoard(cat([A], { officialBoard: { current: 'official-v1', sets: { 'official-v1': set }, entries: [e] } })).rows[0];
    assert.equal(r.chosenBy, 'official');
    assert.equal(r.engine, 'llama.cpp b11815');
    assert.equal(r.problems, 2, 'the official config\'s own results, not the 5-problem config\'s');
    assert.equal(r.otherConfigs, 1);
    assert.equal(r.official.counted, 2, 'official in progress');
});

test('lib/officialboard: earliest 3 per problem, cap judged at 2 h, plain prompts, quality filter; fresh vs leveraged; speed from fresh runs only', () => {
    const OB = require('../lib/officialboard');
    const Database = require('better-sqlite3');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'official-board-'));
    try {
        const f = path.join(dir, 'official-board.json');
        assert.equal(OB.load(f), null, 'no file: no board');
        const def = { current: 'official-v1',
            sets: { 'official-v1': { status: 'draft', problems: ['t1', 't2@L3', 't1', 7], attempts: 3, cap_s: 7200, harness_change_at: '2026-11-21T23:00:00Z', harness_change: 'reserve 22k' }, 'bad id!': { problems: ['x'] } },
            entries: [{ set: 'official-v1', id: 'c1', label: 'Config 1', row: 'local|M|Q4', fresh_prefix: 'official-v1-c1-',
                filter: { model_path_like: ['%M-Q4%'], n_ctx: [128000, 131072], kv: 'q8_0', engine: 'llama-rpc/moecache-06cad0b/bin', sql: 'DROP TABLE runs' } },
                { set: 'official-v1', id: 'b11815', label: 'Config 2', row: 'local|M|Q4|llama.cpp:b11815', fresh_prefix: 'official-v1-c2-',
                    filter: { model_path_like: ['%M-Q4%'], n_ctx: [128000, 131072], kv: 'q8_0', engine: '11815' } },
                { set: 'nope', id: 'x', row: 'r', filter: { model_path_like: ['%'] } }, { set: 'official-v1', id: 'nofilter', row: 'r2' }] };
        fs.writeFileSync(f, JSON.stringify(def));
        const b = OB.load(f);
        assert.deepEqual(Object.keys(b.sets), ['official-v1']);
        assert.equal(b.sets['official-v1'].status, 'current');
        assert.deepEqual(b.sets['official-v1'].problems, ['t1', 't2@L3']);
        assert.deepEqual(b.entries.map((e) => e.id), ['c1', 'b11815'], 'unknown set / no weights filter: dropped');
        assert.deepEqual(b.entries[0].filter, { model_path_like: ['%M-Q4%'], battery_like: [], n_ctx: [128000, 131072], kv: 'q8_0', engine: 'llama-rpc/moecache-06cad0b/bin' }, 'no SQL text is ever read');
        const db = new Database(path.join(dir, 'bench.sqlite'));
        db.exec(`CREATE TABLE runs (result_path TEXT, battery TEXT, task TEXT, prompt_level TEXT, status TEXT, wall_s REAL, timeout_s REAL, started_at TEXT,
            launch_command TEXT, model_path TEXT, n_ctx INTEGER, excluded INTEGER, build_info TEXT);
            CREATE TABLE requests (completed_at TEXT, model_path TEXT, prompt_tokens INTEGER, depth_end INTEGER, gen_tokens INTEGER, prefill_tps REAL, gen_tps REAL, aborted INTEGER);
            CREATE TABLE queue_items (label TEXT, launch_cmd TEXT, env_json TEXT);`);
        // the ENGINE (Kyle 11-22: "In this new board, engine version DOES count"): the queue item's launch + env (LAPTOP_LANE_BIN)
        // and the result's own launch_command are what the regex reads; a battery with no queue item reads its launch_command
        const qi = db.prepare('INSERT INTO queue_items VALUES (?,?,?)');
        for (const bat of ['old-a', 'old-b', 'old-c', 'old-d', 'old-e', 'old-f', 'short-cap', 'variant', 'INVALID-x', 'excluded', 'kv-f16', 'ctx-262k', 'other-model', 'old-g', 'official-v1-c1-l3-pass3-20261122'])
            qi.run(bat, 'tools/laptop-llama-server.py -m /m/M-Q4.gguf', JSON.stringify({ LAPTOP_LANE_BIN: '/home/u/llama-rpc/moecache-06cad0b/bin/llama-server' }));
        qi.run('other-engine', 'tools/laptop-llama-server.py -m /m/M-Q4.gguf', JSON.stringify({ LAPTOP_LANE_BIN: '/home/u/llama-rpc/b11815-cuda13/bin/llama-server' }));
        const ins = db.prepare('INSERT INTO runs VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)');
        let n = 0;
        const run = (bat, task, lvl, status, at, o = {}) => ins.run(`results/${bat}/${task}-${n++}.json`, bat, task, lvl, status, o.wall ?? 600, o.cap ?? 7200, at,
            o.lc ?? 'llama-server -m /m/M-Q4.gguf -c 131072 --cache-type-k q8_0', o.mp ?? '/m/M-Q4.gguf', o.ctx ?? 131072, o.ex ?? 0, o.bi ?? null);
        // t1 (L2): four attempts -> the EARLIEST three count; the 4th (a later pass) does not
        run('old-a', 't1', 'L2', 'fail', '2026-10-01T00:00:00Z');
        run('old-b', 't1', 'L2', 'pass', '2026-10-02T00:00:00Z');
        run('old-c', 't1', 'L2', 'fail', '2026-10-03T00:00:00Z', { cap: 10800, wall: 9000 });  // (counts: but past 2 h under a 3 h cap = a fail)
        run('old-d', 't1', 'L2', 'pass', '2026-10-04T00:00:00Z');
        // t2@L3: a 3 h-cap pass inside 2 h keeps its pass; one past 2 h is a fail; noise that never counts
        run('old-e', 't2', 'L3', 'pass', '2026-10-05T00:00:00Z', { cap: 10800, wall: 5000 });
        run('old-f', 't2', 'L3', 'pass', '2026-10-06T00:00:00Z', { cap: 10800, wall: 8000 });
        run('short-cap', 't2', 'L3', 'pass', '2026-10-06T01:00:00Z', { cap: 3600 });
        run('variant', 't2', 'L3+careful-tone', 'pass', '2026-10-06T02:00:00Z');
        run('INVALID-x', 't2', 'L3', 'pass', '2026-10-06T03:00:00Z');
        run('excluded', 't2', 'L3', 'HARNESS_ERROR', '2026-10-06T04:00:00Z', { ex: 1 });
        run('kv-f16', 't2', 'L3', 'pass', '2026-10-06T05:00:00Z', { lc: 'llama-server -m /m/M-Q4.gguf --cache-type-k f16' });
        run('ctx-262k', 't2', 'L3', 'pass', '2026-10-06T06:00:00Z', { ctx: 262144 });
        run('other-model', 't2', 'L3', 'pass', '2026-10-06T07:00:00Z', { mp: '/m/Other.gguf' });
        run('old-g', 't2+bonus', 'L3', 'pass', '2026-10-06T08:00:00Z');
        run('other-engine', 't2', 'L3', 'pass', '2026-10-06T09:00:00Z');            // another engine build: never counts
        run('no-queue-item', 't2', 'L3', 'pass', '2026-10-06T10:00:00Z', { lc: 'llama-server -m /m/M-Q4.gguf --cache-type-k q8_0' });   // engine unknown: never
        // a stock build that only build_info names (Kyle 11-22: an entry may sit on an older engine -- the one with the most data)
        run('stock-b11815', 't1', 'L2', 'pass', '2026-10-07T00:00:00Z', { lc: 'llama-server -m /m/M-Q4.gguf --cache-type-k q8_0', bi: 'b11815-b11815-tarball' });
        // the fresh official run (after the harness change)
        run('official-v1-c1-l3-pass3-20261122', 't2', 'L3', 'pass', '2026-11-22T20:00:00Z', { wall: 1200 });
        const req = db.prepare('INSERT INTO requests VALUES (?,?,?,?,?,?,?,?)');
        for (let i = 0; i < 6; i++) req.run(`2026-11-22T20:0${i}:00Z`, '/m/M-Q4.gguf', 3000, 30000, 500, 700, 30 + i, 0);     // fresh window: counted
        for (let i = 0; i < 6; i++) req.run(`2026-10-02T00:0${i}:00Z`, '/m/M-Q4.gguf', 3000, 30000, 500, 900, 90, 0);         // a leveraged run's: never
        const out = OB.compute(b, db);
        const e2 = out.entries[1];
        // t1: the stock build, named only by build_info; t2@L3: the 'other-engine' battery, whose LAPTOP_LANE_BIN is a b11815 build
        assert.deepEqual(e2.problems, { t1: { attempts: 1, passes: 1, fresh: 0 }, 't2@L3': { attempts: 1, passes: 1, fresh: 0 } }, 'build_info / env name the b11815 build');
        const e = out.entries[0];
        assert.equal(e.filter, undefined, 'the catalog never carries the filters');
        assert.deepEqual(e.problems, { t1: { attempts: 3, passes: 1, fresh: 0 }, 't2@L3': { attempts: 3, passes: 2, fresh: 1 } });
        assert.equal(e.counted, 6); assert.equal(e.needed, 6); assert.equal(e.complete, true);
        assert.equal(e.score, 3 / 6);
        assert.equal(e.leveraged, 5); assert.equal(e.fresh, 1);
        assert.equal(e.atCap, 2, 'old-c and old-f ran past 2 h under a 3 h cap');
        assert.equal(e.predates, 5);
        assert.equal(e.from, '2026-10-01T00:00:00Z'); assert.equal(e.to, '2026-11-22T20:00:00Z');
        assert.deepEqual(e.freshBatteries, ['official-v1-c1-l3-pass3-20261122']);
        assert.equal(e.speed.band, '32k');
        assert.equal(e.speed.genTps, 32.5, 'the median of the fresh run\'s own requests only (never the leveraged runs\' 90)');
        assert.equal(e.speed.n, 6);
        // attach: the catalog carries the computed board
        const c = OB.attach({ models: [] }, f, db);
        assert.equal(c.officialBoard.entries[0].counted, 6, 'the stock-b11815 run is not the moecache engine: not counted for c1');
        assert.equal(OB.attach({ models: [] }, path.join(dir, 'none.json'), db).officialBoard, undefined);
        db.close();
        fs.writeFileSync(f, '{not json');
        assert.equal(OB.load(f), null, 'unreadable: no board');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('route: #results/leaderboard is the Leaderboard (old #results/curated links still open it); #results/solve-map is the overview', () => {
    const R = need('ui/shared/route.js');
    require('../ui/routes.js');   // the Results tab's route words (the bench plugin's)
    assert.deepEqual(R.parse('#results/curated'), { tab: 'models', curated: true });
    assert.deepEqual(R.parse('#models/curated'), { tab: 'models', curated: true });
    assert.equal(R.format({ tab: 'models', curated: true }), '#results/leaderboard');
    assert.deepEqual(R.parse('#results/leaderboard'), { tab: 'models', curated: true });
    assert.deepEqual(R.parse('#results/solve-map'), { tab: 'models' }, 'the overview by name: never a model key');
    assert.equal(R.parse('#results/local%3Aqwen').model, 'local:qwen');
});

test('wiring: the catalog carries the board; the Results page links and draws the curated board (lab and public)', () => {
    const models = fs.readFileSync(path.join(__dirname, '..', 'lib', 'models.js'), 'utf8');
    assert.match(models, /officialboard'\)\.attach\(|require\('\.\/officialboard'\)/, 'listModels attaches officialBoard');
    const page = fs.readFileSync(path.join(__dirname, '..', 'ui', 'models', 'index.js'), 'utf8');
    assert.match(page, /from '\.\.\/shared\/curated\.js'/);
    assert.match(page, /function openCurated\(/);
    assert.match(page, /id="mv-curated"/, 'the overview links to it');
    assert.match(page, /r\.curated/, 'the router opens it');
    assert.match(page, /#results\/curated/, 'the public site opens it from the hash');
    // 11-23 (Kyle: "don't call them curated leaderboards"; the public Results opens on it, the Solve map is secondary)
    assert.match(page, />Leaderboard →</, 'the overview button says Leaderboard');
    assert.match(page, />Leaderboard<\/h2>/, 'the page is called Leaderboard');
    assert.doesNotMatch(page.replace(/\/\/[^\n]*/g, ''), />[^<]*[Cc]urated board[^<]*</, 'no user-visible "curated board" text left');
    assert.match(page, /PUBLIC && hashBare\)\) p\.then\(openHashCurated\)/, 'the public site opens Results on the Leaderboard');
    assert.match(page, /#results\/solve-map/, 'the Solve map is a page of its own on the public site');
    assert.match(page, /'#results\/leaderboard'/, 'the board pushes its own spelling');
});

// ---------------------------------------------------------------- layout (2026-11-24, Kyle: "rows are too tall on mobile and not readable")
test('phone width: each row is one compact block with the strength and its range in the top line, the rest on a tap', async () => {
    const C = await ui('shared/curated.js');
    const esc = (s) => String(s).replace(/[<>&"]/g, (c) => `&#${c.charCodeAt(0)};`);
    const row = { label: 'Model <A> Q4', strength: 73.2, lo: 64.4, hi: 82.0, kind: 'preliminary' };
    const html = C.curatedNarrowItemHtml(row, 4, {
        rank: 1, esc, n1: (v) => v.toFixed(1), badge: () => '<span>PRELIMINARY</span>', configLine: () => '<div>high effort</div>',
        facts: () => '159/222 problems · 77% tested', detail: () => '<div>the details</div>' });
    const top = html.slice(0, html.indexOf('data-curated-ndetail'));     // the block as shown, before its tap-to-open details
    assert.match(top, /data-cu-strength[^>]*>\s*<b[^>]*>73\.2<\/b>\s*<div[^>]*>64\.4–82\.0<\/div>/, 'strength + range in the main block');
    assert.match(top, /159\/222 problems · 77% tested/, 'the facts line in the main block');
    assert.match(top, />Model &#60;A&#62; Q4<\/div>\s*<div[^>]*><span>PRELIMINARY<\/span><div[^>]*><div>high effort<\/div>/, 'name (escaped), then its badge and config line');
    assert.ok(top.indexOf('73.2') > top.indexOf('Model'), 'the strength beside the name, not in a column off-screen');
    assert.match(html, /data-curated-nrow="4"/);
    assert.match(html, /<div class="hidden"[^>]*data-curated-ndetail="4"><div>the details<\/div><\/div>/, 'the details wait for a tap');
    // the swap: the table below 640 px is hidden, the blocks at >= 640 px; the method folds on a phone only
    assert.equal(C.CURATED_NARROW_PX, 640);
    assert.match(C.CURATED_LAYOUT_CSS, /#cu-board \.cu-narrow \{ display: none; \}/);
    assert.match(C.CURATED_LAYOUT_CSS, /@media \(max-width: 639\.98px\) \{ #cu-board \.cu-wide \{ display: none; \} #cu-board \.cu-narrow \{ display: block; \} \}/);
    // the method is folded at every width since the redesign (2026-11-29): "How to read this"
    assert.doesNotMatch(C.CURATED_LAYOUT_CSS, /\.cu-how\[open\] > summary \{ display: none; \}/);
    assert.match(C.CURATED_LAYOUT_CSS, /@media \(max-width: 639\.98px\) \{ #cu-board \.cu-drawer \{ display: none; \}/, 'no drawer on a phone: its rows open in place');
});

test('the Leaderboard page: both layouts drawn; no never-wrapping cell left uncapped (the tall-row cause at every width)', () => {
    const page = fs.readFileSync(path.join(__dirname, '..', 'ui', 'models', 'index.js'), 'utf8');
    const draw = page.slice(page.indexOf('function drawCurated('), page.indexOf('function openTask('));
    assert.match(draw, /<style>\$\{CURATED_LAYOUT_CSS\}<\/style>/);
    assert.match(draw, /id="cu-board"/);
    assert.match(draw, /class="cu-narrow card"[^`]*curatedNarrowItemHtml\(/, 'the phone blocks');
    assert.match(draw, /class="cu-wide card overflow-x-auto"/, 'the table');
    assert.match(draw, /<details class="cu-how[^"]*"><summary>How to read this<\/summary>/, 'the method folded behind "How to read this" (the redesign, 2026-11-29)');
    assert.match(draw, /id="cu-drawer"/, 'a row opens its drawer on a wide screen');
    assert.match(draw, /data-cu-prov="\$\{k\}"/, 'All / Local / Cloud');
    assert.match(draw, /id="cu-find"/, 'find a model');
    assert.doesNotMatch(draw, /PRELIMINARY · composite/, 'no badge on every preliminary row: its range bar is dashed');
    // every `truncate` (white-space: nowrap) line in a table cell needs a max width, else its column takes the whole
    // line's width and squeezes "mixes" into a word per line (190-290 px rows before 11-24)
    for (const m of draw.matchAll(/<div class="[^"]*\btruncate\b[^"]*"([^>]*)>/g)) assert.match(m[1], /style="max-width:\d+rem"/, `capped: ${m[0].slice(0, 80)}`);
    assert.match(draw, /style="min-width:13rem">\$\{esc\(mixLine\(r\)\)\}/, 'the mixes column keeps a readable width');
    assert.match(draw, /data-curated-nrow/, 'a tap on a block opens its details');
});

// ---------------------------------------------------------------- how sure a place is (2026-11-24, Kyle: "The leaderboard needs a confidence percent")
// Since the afternoon of 11-24 from a cluster bootstrap of the board's own fit (Kyle: "Make sure that leaderboard bootstrap
// idea holds up under scrutiny and reflection. If it makes sense, do it."), with no widening; two rows without bootstrap
// draws fall back to their own ranges.
const Z = 1.959964;
const rowOf = (label, s, sdLo, sdHi = sdLo, extra = {}) => ({ label, strength: s, lo: s - Z * sdLo, hi: s + Z * sdHi, ...extra });
test('confidence from two ranges: Phi(gap / hypot(low sd of this row, high sd of the next)), no widening', async () => {
    const C = await ui('shared/curated.js');
    const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);
    close(C.normalCdf(0), 0.5);
    close(C.normalCdf(1), 0.8413447460685429);
    close(C.normalCdf(-1), 0.15865525393145707);
    close(C.normalCdf(Z), 0.975);
    const a = rowOf('A', 60, 3), b = rowOf('B', 55, 4);
    close(C.aheadProbability(a, b), 0.8413447460685429);                // gap 5, sd hypot(3, 4) = 5: z = 1
    close(C.aheadProbability(a, b, 1.7), 0.7218128147865466);          // a factor can still be asked for
    assert.equal(C.CURATED_WIDEN, undefined, 'the x1.7 widening is gone: the half-split test showed it under-claimed (a claimed 80% replicated like a 92%)');
    // split ranges: this row's LOW side against the next row's HIGH side, as strengthGap pairs them
    close(C.aheadProbability(rowOf('A', 60, 3, 10), rowOf('B', 55, 10, 4)), 0.8413447460685429);
    assert.equal(C.aheadProbability(a, { label: 'no range', strength: 50, lo: null, hi: null }), null);
    assert.equal(C.aheadProbability(rowOf('A', 60, 0), rowOf('B', 55, 0)), 1, 'no spread at all: the gap decides');
});

test('confidence without a bootstrap: next skips a superseded row; the last row has none; chance of #1 is seeded and sane', async () => {
    const C = await ui('shared/curated.js');
    const rows = [rowOf('A', 70, 2), rowOf('A old', 65, 3, 3, { historyOf: 'A' }), rowOf('B', 60, 2), rowOf('C', 60, 2)];
    const c = C.curatedConfidence(rows);
    assert.equal(c[0].next, rows[2], 'A is compared with B, not with its own superseded row');
    assert.ok(Math.abs(c[0].ahead - C.aheadProbability(rows[0], rows[2])) < 1e-12);
    assert.equal(c[0].basis, 'range');
    assert.deepEqual([c[1].ahead, c[1].first, c[1].next], [null, null, null], 'a superseded row is out of it');
    assert.ok(Math.abs(c[2].ahead - 0.5) < 1e-9, 'B and C tie');
    assert.equal(c[3].ahead, null, 'the last row has no next');
    // A is 10 points clear of two rows (sd 2 each): P(A first) lies between the Bonferroni bound 1 - P(B > A) - P(C > A)
    // and P(A > B); B and C split the rest evenly
    const pAB = C.aheadProbability(rows[0], rows[2]);
    assert.ok(c[0].first >= 1 - 2 * (1 - pAB) - 0.005 && c[0].first <= pAB + 0.005, `A first ${c[0].first}, P(A > B) ${pAB}`);
    assert.ok(Math.abs(c[2].first - c[3].first) < 0.01, `B ${c[2].first} vs C ${c[3].first}`);
    assert.ok(Math.abs(c[0].first + c[2].first + c[3].first - 1) < 1e-9);
    // two identical rows: 50 / 50 within Monte Carlo error; the same answer on every render
    const twin = C.curatedConfidence([rowOf('X', 50, 5), rowOf('Y', 50, 5)]);
    assert.ok(Math.abs(twin[0].first - 0.5) < 0.02, `${twin[0].first}`);
    assert.deepEqual(C.curatedConfidence([rowOf('X', 50, 5), rowOf('Y', 50, 5)]), twin);
    // a row without a range: no number for it or for the row above it, and it is not in the race
    const noRange = C.curatedConfidence([rowOf('A', 70, 2), { label: 'new', strength: 65, lo: null, hi: null }, rowOf('B', 60, 2)]);
    assert.deepEqual([noRange[0].ahead, noRange[1].ahead, noRange[1].first], [null, null, null]);
    assert.ok(Math.abs(noRange[0].first + noRange[2].first - 1) < 1e-9);
});

// a hand-made payload: rows keyed by fit key, refits in tenths of a point around the strength then (s0)
const bootOf = (rows, B = 4) => ({ v: 1, at: '2026-11-24T19:36:28.850Z', B, seed: 1, rows: rows.map(([key, s0, moves, rec = [40, 20]]) => ({ key, rec, s0, present: moves.filter((m) => m != null).length,
    d: moves.map((m) => (m == null ? null : Math.round((s0 + m) * 10))) })), thin: [] });
test('confidence from the bootstrap: joint refits (a shared move cancels), each row\'s posterior shortfall added, stale and missing rows handled', async () => {
    const C = await ui('shared/curated.js');
    const A = rowOf('A', 60, 2, 2, { fitKey: 'a', rec: [40, 20] }), Bn = rowOf('B', 55, 2, 2, { fitKey: 'b', rec: [40, 20] });
    // 1. both rows move TOGETHER by +-10 in the refits (a harder or easier draw of problems): none of that is the gap's
    //    uncertainty. Their own spread in the refits is 0, so each row's whole posterior (sd 2) is added back: the answer
    //    is the two ranges' (0.961), not what +-10 of independent noise per row would say (~0.67)
    const together = bootOf([['a', 60, [10, -10, 5, -5]], ['b', 55, [10, -10, 5, -5]]]);
    const c1 = C.curatedConfidence([A, Bn], { boot: together });
    assert.equal(c1[0].basis, 'bootstrap');
    assert.ok(Math.abs(c1[0].ahead - C.aheadProbability(A, Bn)) < 0.02, `${c1[0].ahead} vs ${C.aheadProbability(A, Bn)}`);
    assert.equal(c1[0].stale, false);
    assert.ok(Math.abs(c1[0].first + c1[1].first - 1) < 1e-9);
    assert.deepEqual(C.curatedConfidence([A, Bn], { boot: together }), c1, 'seeded: the same numbers on every render');
    // 2. the rows move AGAINST each other by more than their posteriors: nothing is added, the answer is the share of
    //    refits in which A is above B -- exactly 2 of 4
    const against = bootOf([['a', 60, [10, -10, 5, -5]], ['b', 55, [-10, 10, -5, 5]]]);
    const c2 = C.curatedConfidence([A, Bn], { boot: against });
    assert.equal(c2[0].ahead, 0.5);
    assert.equal(c2[0].first, 0.5);
    // 3. a thin row: its refits barely move (the prior holds it) while its range is wide -- the range is what counts
    const thinRow = rowOf('T', 55, 12, 12, { fitKey: 't', rec: [6, 3] });
    const c3 = C.curatedConfidence([A, thinRow], { boot: bootOf([['a', 60, [1, -1, 1, -1]], ['t', 55, [1, -1, 1, -1], [6, 3]]]) });
    assert.ok(Math.abs(c3[0].ahead - C.aheadProbability(A, thinRow)) < 0.02, `${c3[0].ahead}: about its ranges' ${C.aheadProbability(A, thinRow)}, far from the refits' 100%`);
    // 4. results newer than the bootstrap: the refits' moves around the CURRENT strength, flagged stale
    const newer = { ...A, strength: 80, lo: 80 - Z * 2, hi: 80 + Z * 2, rec: [41, 21] };
    const c4 = C.curatedConfidence([newer, Bn], { boot: against });
    assert.equal(c4[0].stale, true);
    assert.equal(c4[0].ahead, 1, 'A at 80 with moves of +-10 is above B at 55 with +-10 in every refit');
    // 5. a row the bootstrap never saw is drawn from its own range; the pair is "mixed"; two such rows use the closed form
    const fresh = rowOf('N', 58, 3, 3, { fitKey: 'n', rec: [9, 5] }), fresh2 = rowOf('N2', 50, 3, 3, { fitKey: 'n2', rec: [9, 5] });
    const c5 = C.curatedConfidence([A, fresh, fresh2, Bn], { boot: together });
    assert.deepEqual(c5.map((x) => x.basis), ['mixed', 'range', 'mixed', null]);
    assert.ok(Math.abs(c5[1].ahead - C.aheadProbability(fresh, fresh2)) < 1e-12);
    assert.ok(c5[0].ahead > 0.5 && c5[0].ahead < 1);
    // 6. a refit a row is absent from (it drew none of its problems) moves with the shared shift; an unusable payload is ignored
    const holes = bootOf([['a', 60, [10, null, 5, -5]], ['b', 55, [10, -10, 5, -5]]]);
    assert.ok(Number.isFinite(C.curatedConfidence([A, Bn], { boot: holes })[0].ahead));
    assert.equal(C.curatedConfidence([A, Bn], { boot: { v: 99, B: 4, rows: [] } })[0].basis, 'range');
    assert.equal(C.curatedConfidence([A, Bn], { boot: null })[0].basis, 'range');
});

test('curatedBootRun: the board\'s own fit refitted on redrawn task groups -- seeded, keyed by the rows\' fit keys, thin rows set aside', async () => {
    const C = await ui('shared/curated.js');
    const ids = Array.from({ length: 16 }, (_, i) => 'p' + i);
    let seed = 12345; const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    const mk = (i, th, n = 16) => model(`local:fam${i}:q4`, 'Fam' + i, 'Q4', [cfg(Object.fromEntries(ids.slice(0, n).map((t, k) => [t, cell(rnd() < 1 / (1 + Math.exp(-(th - (k - 8) / 3))) ? 1 : 0, 1)])))]);
    const models = [mk(0, 2), mk(1, 1), mk(2, 0.5), mk(3, 0), mk(4, -1), mk(5, -2), mk(6, 0, 1)];   // the last ran ONE problem
    const catalog = cat(models, { allTaskIds: ids, taskMeta: { p0: { sample_group: 'g' }, p1: { sample_group: 'g' } } });
    const board = C.curatedBoard(catalog);
    assert.equal(board.rows.length, 7);
    for (const r of board.rows) { assert.match(r.fitKey, /^config\|local\|Fam\d\|Q4\|/); assert.deepEqual(r.rec.length, 2); assert.equal(r.rec[0], r.problems); }
    const p = C.curatedBootRun(catalog, { B: 40, at: '2026-11-24T20:00:00.000Z' });
    assert.deepEqual(C.curatedBootRun(catalog, { B: 40, at: '2026-11-24T20:00:00.000Z' }), p, 'the same seed: the same payload');
    assert.notDeepEqual(C.curatedBootRun(catalog, { B: 40, seed: 5, at: '2026-11-24T20:00:00.000Z' }).rows, p.rows);
    assert.equal(p.v, C.CURATED_BOOT.VERSION);
    assert.equal(p.B, 40);
    assert.equal(p.groups, 15, '16 problems, two of them one sample group');
    assert.ok(C.curatedBootUsable(p));
    const one = board.rows.find((r) => r.problems === 1);
    assert.deepEqual(p.thin.map((t) => t.key), [one.fitKey], 'a row with one task group is in ~63% of the refits: under the 95% minimum');
    assert.equal(p.rows.length, 6);
    for (const x of p.rows) {
        const r = board.rows.find((y) => y.fitKey === x.key);
        assert.ok(r, x.key);
        assert.deepEqual(x.rec, r.rec);
        assert.ok(Math.abs(x.s0 - r.strength) < 1e-3);
        assert.equal(x.d.length, 40);
        assert.ok(x.present >= 38 && x.d.filter((v) => v != null).length === x.present);
    }
    // the inputs string moves with a result and with nothing else
    const sig = C.curatedBootInputs(catalog);
    assert.equal(C.curatedBootInputs(JSON.parse(JSON.stringify(catalog))), sig);
    const changed = JSON.parse(JSON.stringify(catalog)); const t0 = changed.models[0].configs[0].tasks.p3; t0.passes = 1 - t0.passes; t0.credit = 1 - t0.credit;
    assert.notEqual(C.curatedBootInputs(changed), sig);
    // the page's use of it: every bootstrapped row's number rests on the refits, the thin row's on its own range
    const conf = C.curatedConfidence(board.rows, { boot: p });
    const iOne = board.rows.indexOf(one);
    conf.forEach((c, i) => { if (c.ahead == null) return; assert.equal(c.basis, i === iOne || i + 1 === iOne ? 'mixed' : 'bootstrap', `row ${i}`); assert.equal(c.stale, false); });
    assert.ok(Math.abs(conf.reduce((s, c) => s + c.first, 0) - 1) < 1e-9);
    assert.ok(conf[0].first > conf[conf.length - 1].first);
    // a result that arrives after the bootstrap: that row's comparisons are flagged stale
    const later = C.curatedConfidence(C.curatedBoard(changed).rows, { boot: p });
    assert.ok(later.some((c) => c.stale));
});

test('curatedBootstrap: an official entry is refitted as a group of its own, keyed official|<entry id>', async () => {
    const C = await ui('shared/curated.js');
    const A = model('local:qwen3.8-27b:q4-k-xl', 'Qwen3.8-27B', 'Q4_K_XL', [cfg(weakTasks)]);
    const B = model('local:other:q8', 'Other', 'Q8', [cfg(strongTasks)]);
    const set = { status: 'current', problems: ['t1', 't2', 't3', 't4'], attempts: 3, cap_s: 7200 };
    const problems = { t1: { passes: 3, attempts: 3, fresh: 1 }, t2: { passes: 1, attempts: 3, fresh: 1 }, t3: { passes: 2, attempts: 3, fresh: 1 }, t4: { passes: 0, attempts: 3, fresh: 0 } };
    const entry = { set: 'official-v1', id: 'x', label: 'x official', row: 'local|Qwen3.8-27B|Q4_K_XL|llama.cpp:b10499-6d0549831', needed: 12, counted: 12, complete: true, problems, score: 0.5, speed: null };
    const catalog = cat([A, B], { officialBoard: { current: 'official-v1', sets: { 'official-v1': set }, entries: [entry] } });
    const board = C.curatedBoard(catalog);
    const off = board.rows.find((r) => r.kind === 'official');
    assert.equal(off.fitKey, 'official|x');
    const boot = C.curatedBootstrap(catalog, { B: 30 });
    assert.deepEqual([...boot.rows.keys()].sort(), board.rows.map((r) => r.fitKey).sort(), 'the shown rows, and only those (not the superseded preliminary one)');
    const arr = [...boot.rows.get(off.fitKey)].filter(Number.isFinite);
    assert.ok(arr.length >= 25 && new Set(arr.map((v) => v.toFixed(3))).size > 1, 'the official row moves across the refits');
});

test('the words: what a number rests on, staleness, and the selection caveat', async () => {
    const C = await ui('shared/curated.js');
    const boot = { v: 1, at: '2026-11-24T19:36:28.850Z', B: 200, rows: [] };
    assert.equal(C.confidenceText({ ahead: 0.7362, first: null, basis: 'bootstrap' }, 'B', { boot }),
        'About 74% likely to score above the next one (B): it does in that share of 200 refits of this table on redrawn problems. Repeats chosen after seeing a result are not accounted for.');
    assert.match(C.confidenceText({ ahead: 0.75, first: 0.19, basis: 'bootstrap' }, 'B', { rows: 46, boot }), /About 19% likely to be the strongest of all 46 rows\./);
    assert.match(C.confidenceText({ ahead: 0.6, basis: 'range' }, 'B'), /from the two rows' own ranges \(too few problems for the refits, or newer than them\)/);
    assert.match(C.confidenceText({ ahead: 0.6, basis: 'mixed' }, 'B', { boot }), /its own range/);
    assert.match(C.confidenceText({ ahead: 0.6, basis: 'bootstrap', stale: true }, 'B', { boot }), /Results newer than the refits \(2026-11-24 19:36 UTC\) are in the strength but not yet in the spread\./);
    assert.equal(C.confidenceText({ ahead: null, first: null }, null), '');
    assert.doesNotMatch(C.confidenceText({ ahead: 0.6, basis: 'bootstrap' }, 'B', { boot }), /widen/);
    assert.equal(C.curatedBootWhen(boot), '2026-11-24 19:36 UTC');
    assert.equal(C.curatedBootStatus(null, []), 'Confidence: from each row\'s own range (the refits have not run yet).');
    assert.equal(C.curatedBootStatus(boot, [{ ahead: 0.6, basis: 'bootstrap' }, { ahead: 0.5, basis: 'bootstrap', stale: true }, { ahead: 0.5, basis: 'range' }, { ahead: null }]),
        'Confidence: 200 refits of this table on redrawn problems, computed 2026-11-24 19:36 UTC (redone at most every 30 minutes); 1 comparison has results newer than that; 1 uses a row\'s own range (too few problems for the refits, or new).');
    assert.match(C.CURATED_METHOD, /refitted on redrawn problems/);
    assert.match(C.CURATED_METHOD, /cannot see repeats that were chosen after seeing a result/);
});

test('the Leaderboard page shows it: an "ahead of next" column from the catalog\'s bootstrap, the top row\'s chance of #1, the freshness note', () => {
    const page = fs.readFileSync(path.join(__dirname, '..', 'ui', 'models', 'index.js'), 'utf8');
    const draw = page.slice(page.indexOf('function drawCurated('), page.indexOf('function openTask('));
    assert.match(draw, /const lbBoot = \(\(rawCatalog \|\| catalog\)\.strengthBootstrap \|\| \{\}\)\.leaderboard \|\| null;/);
    assert.match(draw, /curatedConfidence\(list, \{ boot: lbBoot \}\)/);
    assert.match(draw, /data-cu-bootnote>\$\{esc\(curatedBootStatus\(lbBoot, conf\)\)\}/);
    assert.doesNotMatch(page, /CURATED_WIDEN/);
    assert.match(draw, />ahead of next<\/th>/);
    assert.match(draw, /data-cu-conf title="\$\{esc\(confTitle\(r\)\)\}"/);
    assert.match(draw, /#1: \$\{pct\(confOf\(r\)\.first\)\}/);
    assert.match(draw, /conf: narrowConf/);
    assert.match(draw, /colspan="8"/, 'the detail row spans the new column');
});

// ---------------------------------------------------------------- the shown range (2026-11-24, Kyle: "show the wider bootstrap range if it is more accurate")
test('shown range: each end is the wider of the fit\'s posterior and the refits\' spread around the strength; the confidence keeps the posterior', async () => {
    const C = await ui('shared/curated.js');
    assert.equal(typeof C.curatedApplyBootRanges, 'function');
    // refits of A: moves of -12 .. +4 around a median of 0 -> q2.5 = -11.4, q97.5 = +3.85 (type-7 quantiles of 5 values)
    const boot = bootOf([['a', 60, [-12, -6, 0, 2, 4]], ['b', 55, [-1, -0.5, 0, 0.5, 1]], ['top', 99, [-3, -1, 0, 5, 9]]], 5);
    const mk = () => [rowOf('A', 60, 2, 3, { fitKey: 'a', rec: [40, 20] }), rowOf('B', 55, 2, 2, { fitKey: 'b', rec: [40, 20] }), rowOf('N', 50, 4, 4, { fitKey: 'new', rec: [3, 1] })];
    const plain = mk(), rows = C.curatedApplyBootRanges(mk(), boot);
    const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} vs ${b}`);
    // A: the refits reach 11.4 below (wider than the posterior's 3.92) but only 3.8 above (narrower than its 5.88)
    close(rows[0].lo, 60 - 11.4); close(rows[0].hi, plain[0].hi);
    assert.deepEqual(rows[0].rangeFrom, { lo: 'refits', hi: 'fit' });
    close(rows[0].postLo, plain[0].lo); close(rows[0].postHi, plain[0].hi);
    // B: its refits barely move -> the posterior stands on both ends; N: no refits at all -> the posterior
    assert.deepEqual([rows[1].lo, rows[1].hi, rows[1].rangeFrom], [plain[1].lo, plain[1].hi, { lo: 'fit', hi: 'fit' }]);
    assert.deepEqual([rows[2].lo, rows[2].hi, rows[2].rangeFrom], [plain[2].lo, plain[2].hi, { lo: 'fit', hi: 'fit' }]);
    for (const r of rows) assert.ok(r.lo <= r.postLo && r.hi >= r.postHi && r.lo <= r.strength && r.hi >= r.strength, 'never narrower than the posterior, always holds the strength');
    // newer results than the refits: their spread around the CURRENT strength; clipped to 0..100
    const moved = C.curatedApplyBootRanges([rowOf('A', 70, 2, 3, { fitKey: 'a', rec: [41, 21] })], boot)[0];
    close(moved.lo, 70 - 11.4);
    const top = C.curatedApplyBootRanges([{ label: 'T', strength: 99, lo: 97, hi: 99.5, fitKey: 'top' }], boot)[0];
    assert.equal(top.hi, 100);
    // no usable payload: the posterior, marked as such
    const none = C.curatedApplyBootRanges(mk(), null);
    assert.deepEqual(none.map((r) => [r.lo, r.hi]), plain.map((r) => [r.lo, r.hi]));
    assert.deepEqual(none[0].rangeFrom, { lo: 'fit', hi: 'fit' });
    // "ahead of next" / "#1" are the same numbers whether or not the shown range was widened (the shared shift cancels)
    assert.deepEqual(C.curatedConfidence(rows, { boot }).map((c) => [c.ahead, c.first, c.basis]), C.curatedConfidence(plain, { boot }).map((c) => [c.ahead, c.first, c.basis]));
    assert.equal(C.aheadProbability(rows[0], rows[1]), C.aheadProbability(plain[0], plain[1]));
    // the words
    assert.equal(C.curatedRangeNote(rows[0]), '95% range: the low end from how far the row moves when the table is refitted on redrawn problems, the high end from the fit\'s own range');
    assert.equal(C.curatedRangeNote(rows[1]), '95% range: both ends from the fit\'s own range');
    assert.match(C.CURATED_METHOD, /Each end of a row's 95% range is the wider of two: the fit's own range, and how far the row moves when the table is refitted on redrawn problems/);
    assert.doesNotMatch(C.CURATED_METHOD, /ranges are its posterior/);
});

test('curatedBoard applies the catalog\'s Leaderboard bootstrap to the shown ranges; strengths, order and the bootstrap itself do not move', async () => {
    const C = await ui('shared/curated.js');
    const ids = Array.from({ length: 16 }, (_, i) => 'p' + i);
    let seed = 777; const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    const mk = (i, th) => model(`local:fam${i}:q4`, 'Fam' + i, 'Q4', [cfg(Object.fromEntries(ids.map((t, k) => [t, cell(rnd() < 1 / (1 + Math.exp(-(th - (k - 8) / 3))) ? 1 : 0, 1)])))]);
    const catalog = cat([mk(0, 2), mk(1, 1), mk(2, 0.5), mk(3, 0), mk(4, -1), mk(5, -2)], { allTaskIds: ids });
    const before = C.curatedBoard(catalog);
    const p = C.curatedBootRun(catalog, { B: 60, at: '2026-11-24T23:00:00.000Z' });
    const after = C.curatedBoard({ ...catalog, strengthBootstrap: { leaderboard: p } });
    assert.deepEqual(after.rows.map((r) => [r.key, r.strength]), before.rows.map((r) => [r.key, r.strength]));
    let wider = 0;
    after.rows.forEach((r, i) => {
        const b = before.rows[i];
        assert.equal(r.postLo, b.lo); assert.equal(r.postHi, b.hi);
        assert.ok(r.lo <= b.lo && r.hi >= b.hi);
        if (r.lo < b.lo || r.hi > b.hi) wider += 1;
    });
    assert.ok(wider >= 1, 'with 16 problems the redraws move some row further than its posterior says');
    assert.deepEqual(before.rows.map((r) => r.rangeFrom), before.rows.map(() => ({ lo: 'fit', hi: 'fit' })));
    // a bootstrap run on a catalog that already carries one gives the same payload (the answer is never its own input)
    assert.deepEqual(C.curatedBootRun({ ...catalog, strengthBootstrap: { leaderboard: p } }, { B: 60, at: '2026-11-24T23:00:00.000Z' }), p);
    // the page: the cell's tooltip says where the range comes from
    const page = fs.readFileSync(path.join(__dirname, '..', 'ui', 'models', 'index.js'), 'utf8');
    assert.match(page, /data-cu-strength\$\{r\.lo != null \? ` title="\$\{esc\(curatedRangeNote\(r\)\)\}"` : ''\}/);
    assert.match(page, /per end the wider of the fit's own range and how far the row moves/);
});

// ---------------------------------------------------------------- Kyle 2026-11-30: no suffix excludes, docs are no config, the strongest config, bonus tests, tentative rows
test('curatedSetup: the docs are no setup; system prompt and driver are', async () => {
    const { curatedSetup, curatedSetupWords } = await ui('shared/curated.js');
    for (const [pl, want] of [['L2', null], ['L3', null], [null, null], ['L2+docs', null], ['L3+docs', null], ['L2+seq', null],
        ['L2+docs+sysprompt-v1-3+taskdriver-v4.3-2', 'sysprompt-v1-3+taskdriver-v4.3-2'], ['L3+sysprompt-v1-3+taskdriver-v4.3-2', 'sysprompt-v1-3+taskdriver-v4.3-2'], ['L2+careful-tone', 'careful-tone']])
        assert.equal(curatedSetup(pl), want, String(pl));
    assert.equal(curatedSetupWords('sysprompt-v1-3+taskdriver-v4.3-2'), 'system prompt v1.3 + driver v4.3-2');
    assert.equal(curatedSetupWords('careful-tone'), 'careful-tone');
    assert.equal(curatedSetupWords(null), null);
});

test('curatedSetupWords: the released names of the candidate keys (Kyle 12-08: prompt cand-1201b2 = v1.3b, driver B4 = 4.4), by part', async () => {
    const { curatedSetupWords } = await ui('shared/curated.js');
    assert.equal(curatedSetupWords('sysprompt-v1-3b+taskdriver-v4.4'), 'system prompt v1.3b + driver v4.4');
    assert.equal(curatedSetupWords('sysprompt-cand-1201b2+taskdriver-cand-1203b4'), 'system prompt v1.3b + driver v4.4', 'one row with v4.4 since 12-08 ("count the same")');
    assert.equal(curatedSetupWords('sysprompt-cand-1201b2+taskdriver-cand-1201b2'), 'system prompt v1.3b + taskdriver-cand-1201b2', 'B2 as a DRIVER keeps its key');
    assert.equal(curatedSetupWords('sysprompt-v1-3+taskdriver-v4.3-2'), 'system prompt v1.3 + driver v4.3-2');
});

test('curatedBoard: docs-on and docs-off runs are one config; a system-prompt + driver run is another, and the strongest shows', async () => {
    const { curatedBoard } = await ui('shared/curated.js');
    const ids = Array.from({ length: 12 }, (_, i) => `q${i + 1}`);
    const tasks = (n, from = 0) => Object.fromEntries(ids.slice(from, from + n).map((t) => [t, cell(1, 1)]));
    const fails = (n, from = 0) => Object.fromEntries(ids.slice(from, from + n).map((t) => [t, cell(0, 1)]));
    const up = 'L2+docs+sysprompt-v1-3+taskdriver-v4.3-2';
    const A = model('local:m:q4', 'M', 'Q4', [cfg({ ...tasks(4), ...fails(2, 4) }, { pl: 'L2' }), cfg({ ...fails(3, 6) }, { pl: 'L2+docs', cap: 28800 }),   // plain, docs off and on: one config (9 problems)
        cfg({ ...tasks(11), ...fails(1, 11) }, { pl: up })]);                                                                    // the upgraded setup
    const b = curatedBoard({ ...cat([A]), allTaskIds: ids });
    assert.equal(b.rows.length, 1, 'one row per quant file');
    const r = b.rows[0];
    assert.equal(r.chosenBy, 'strongest');
    assert.match(r.config.label, /system prompt v1\.3 \+ driver v4\.3-2/);
    assert.equal(r.problems, 12);
    assert.equal(r.otherConfigs, 1, 'plain (docs on and off pooled) is the other config');
});

test('curatedBoard: a thin config cannot win the row, however lucky (bestConfigOf: 10 problems and a quarter of the most-tested)', async () => {
    const { curatedBoard } = await ui('shared/curated.js');
    const ids = Array.from({ length: 20 }, (_, i) => `q${i + 1}`);
    const A = model('local:m:q4', 'M', 'Q4', [cfg(Object.fromEntries(ids.map((t, i) => [t, cell(i % 2, 1)])), { pl: 'L2' }),
        cfg(Object.fromEntries(ids.slice(0, 4).map((t) => [t, cell(1, 1)])), { pl: 'L2+taskdriver-v9' })]);
    assert.equal(curatedBoard({ ...cat([A]), allTaskIds: ids }).rows[0].problems, 20, 'the 4-of-4 config stays off');
});

test('curatedBoard: bonus tests count in the strength as problems of their own, not in the problem counts', async () => {
    const { curatedBoard } = await ui('shared/curated.js');
    const ids = Array.from({ length: 12 }, (_, i) => `q${i + 1}`);
    const base = Object.fromEntries(ids.map((t, i) => [t, cell(i < 8 ? 1 : 0, 1)]));
    const mk = (bonus) => curatedBoard({ ...cat([model('local:m:q4', 'M', 'Q4', [cfg({ ...base, ...bonus })])]), allTaskIds: [...ids, 'q1+bonus', 'q2+bonus'] }).rows[0];
    const won = mk({ 'q1+bonus': cell(1, 1), 'q2+bonus': cell(1, 1) }), lost = mk({ 'q1+bonus': cell(0, 1), 'q2+bonus': cell(0, 1) }), none = mk({});
    assert.equal(won.problems, 12); assert.equal(won.attempts, 12); assert.equal(won.rawRate, none.rawRate, 'the raw rate is the main problems\'');
    assert.deepEqual(won.bonus, { of: 2, solved: 2 }); assert.deepEqual(lost.bonus, { of: 2, solved: 0 }); assert.equal(none.bonus, null);
    assert.ok(won.strength > lost.strength, `${won.strength} > ${lost.strength}`);
});

test('curatedBoard: an official entry counts from its first full pass, marked tentative; part of a pass does not; the strongest ready entry of the quant shows', async () => {
    const { curatedBoard } = await ui('shared/curated.js');
    const ids = ['t1', 't2', 't3', 't4', 't5', 't6', 't7', 't8'];
    const probs = (n, passes) => Object.fromEntries(ids.map((t, i) => [t, { attempts: i < n ? 1 : 0, passes: i < Math.min(n, passes) ? 1 : 0 }]));
    const set = { status: 'current', problems: ids, attempts: 3, cap_s: 7200, note: null };
    const e = (id, problems, dir) => ({ set: 'official-v1.1', id, label: `${id} label`, row: 'local|Nothing|In The Catalog|nowhere', needed: 24, counted: Object.values(problems).reduce((n, p) => n + p.attempts, 0),
        complete: false, problems, score: 0, leveraged: 0, fresh: 8, atCap: 0, from: null, to: null, predates: null, freshBatteries: [dir], speed: null });
    // the two configs in the catalog, each with its run dir: the entry's row key names no catalog row, its battery dirs do
    const A = model('local:m:q4', 'M', 'Q4', [cfg({ t1: cell(1, 1), t2: cell(1, 1) }, { pl: 'L2+docs', dirs: ['plain-run'] }), cfg({ t1: cell(1, 1) }, { pl: 'L2+docs+sysprompt-v1-3+taskdriver-v4.3-2', dirs: ['up-run'] })]);
    const brd = (entries) => ({ current: 'official-v1.1', sets: { 'official-v1.1': set }, entries });
    const at = (entries) => curatedBoard({ ...cat([A]), allTaskIds: ids, officialBoard: brd(entries) }).rows;
    const part = at([e('up', probs(7, 7), 'up-run')]);
    assert.equal(part.length, 1); assert.equal(part[0].kind, 'preliminary', '7 of 8 problems is not a pass'); assert.equal(part[0].official.id, 'up', 'named as in progress');
    const one = at([e('plain', probs(8, 4), 'plain-run'), e('up', probs(8, 7), 'up-run')]);
    assert.equal(one.length, 1, 'one row for the quant');
    assert.equal(one[0].kind, 'official'); assert.equal(one[0].official.id, 'up', 'the stronger of the two entries');
    assert.equal(one[0].tentative, true); assert.equal(one[0].passesDone, 1); assert.equal(one[0].problems, 8); assert.equal(one[0].setScore, 7 / 8, 'of the attempts made so far');
    assert.equal(one[0].key, 'local|M|Q4', 'found by its battery dirs, not by its row key');
});

test('lib/officialboard: the bonus results of the counted attempts, by the attempt\'s own battery; not in needed / counted / score', () => {
    const OB = require('../lib/officialboard');
    const Database = require('better-sqlite3');
    const db = new Database(':memory:');
    db.exec(`CREATE TABLE runs (battery TEXT, task TEXT, prompt_level TEXT, status TEXT, excluded INTEGER, wall_s REAL, timeout_s REAL, started_at TEXT, model_path TEXT, n_ctx INTEGER,
        launch_command TEXT, build_info TEXT, result_path TEXT, runner TEXT)`);
    const ins = db.prepare('INSERT INTO runs VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
    let n = 0;
    const run = (battery, task, status, excluded = 0, pl = 'L3') => ins.run(battery, task, pl, status, excluded, 60, 7200, `2026-11-29T0${n++}:00:00Z`, 'M.gguf', 131072, '', '', `/r/${battery}`, 'opencode');
    run('b1', 'p', 'pass'); run('b1', 'p+bonus', 'pass'); run('b2', 'p', 'fail'); run('b2', 'p+bonus', 'pass'); run('b3', 'p', 'pass'); run('b3', 'p+bonus', 'fail', 1);
    const set = { status: 'current', problems: ['p@L3'], attempts: 3, cap_s: 7200 };
    const e = { id: 'x', set: 's', label: 'x', row: 'local|M|Q|e', fresh_prefix: 'b', filter: { model_path_like: ['%M.gguf'], battery_like: [], n_ctx: null, kv: null, engine: null } };
    const c = OB.countEntry(db, set, { ...e, set: 's' });
    assert.equal(c.counted, 3); assert.equal(c.needed, 3);
    assert.deepEqual(c.bonus, { 'p@L3+bonus': { attempts: 2, passes: 2 } }, 'a bonus pass counts though its main test failed; an excluded bonus row does not count');
    db.close();
});
