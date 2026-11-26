'use strict';
// SPEED FROM ONE EXACT SERVING CONFIG, FOR EVERY ENGINE (2026-11-24). Kyle 11-19: "why are you showing the t/s for a row
// that mixes different configs? ... it makes no sense to mix them for speed"; 11-24: "we should actually just use the
// fastest numbers in those pooled rows that are temporary composites".
// A Strata-family launch (`<install>/queue-serve.sh <config>.json`; the EXL3 and rdna3 forks are Strata installs too) has
// no llama-server flags, so its logged requests' speed group (lib/models.js speedLaunchKey -> normalizeLaunch) read
// "?build": every install, card layout and CONTEXT of a model was ONE speed config, labelled with whichever request came
// first (Flash-Next GSQ-RCO IQ3_XXS: 90,785 requests from ten installs, one and two cards, 128k and 256k, read "128k").
// Now its group is its SERVING CONFIG (strataServing): the install that launched it (the dir of its queue-serve.sh, so
// Strata-0.2.2-thp is not Strata-0.2.2), the config file, any wrapper (dual-serve*.sh --helper ...) and the request's
// context; labelled like a llama.cpp config: "Strata-0.2.2 · strata-iq3_xxs-2xtx-pw2-kcopy-rb16 · 2 cards · 128k" (the
// cards from the config file's `gpu`). Maya, llama.cpp and hipfire keys are unchanged (hipfire's label names its engine).
// The Leaderboard's speed cell (ui/shared/curated.js fastestServing) then shows the FASTEST exact serving config at the
// row's context, by that name. Every file is a temp fixture.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const M = require('../plugins/bench/lib/models') /* TRANSITIONAL-BENCH */;

const touch = (p, data = 'x') => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data); return p; };
function tmpRoot(t, tag) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), `speedid-${tag}-`));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    return root;
}
let uiDir = null;
async function ui(rel) {
    if (!uiDir) {
        uiDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-speedid-'));
        fs.cpSync(path.join(__dirname, '..', 'ui'), path.join(uiDir, 'ui'), { recursive: true, filter: (s) => !/\.bak/.test(s) });
        fs.writeFileSync(path.join(uiDir, 'package.json'), JSON.stringify({ type: 'module' }));
        if (globalThis.window === undefined) globalThis.window = { addEventListener() {} };
    }
    return import(`file://${path.join(uiDir, 'ui', rel)}`);
}
test.after(() => { if (uiDir) fs.rmSync(uiDir, { recursive: true, force: true }); });

// Strata installs the way ours look: one-card stock configs (no `gpu`), two-card ones (`"gpu": [0, 1]`), a 256k one, a
// `"gpu": 0` one, the -thp install that launches Strata-0.2.2's config file, and the dual-serve wrapper
const strataCfg = (dir, name, ctx, gpu) => touch(path.join(dir, `${name}.json`), JSON.stringify({
    exe: path.join(dir, 'engine', 'strata'), args: ['--pack', '/p/iq3_xxs', '--max-context', String(ctx), '--kv', 'int8'], cwd: dir,
    model_name: 'qwen3.8-flash-next-iq3_xxs', backend: 'hip', sampling: { temperature: 1.0, top_p: 0.95, top_k: 20 }, ...(gpu === undefined ? {} : { gpu }) }));
function installs(root) {
    const I = {};
    for (const v of ['0.1.32', '0.2.2', '0.2.2-thp']) {
        const dir = path.join(root, `Strata-${v}`);
        touch(path.join(dir, 'queue-serve.sh'), '#!/bin/bash\n');
        I[v] = { dir, qs: path.join(dir, 'queue-serve.sh') };
    }
    I.one = strataCfg(I['0.1.32'].dir, 'strata-iq3_xxs', 131072);
    I.two = strataCfg(I['0.2.2'].dir, 'strata-iq3_xxs-2xtx-pw2-kcopy-rb16', 131072, [0, 1]);
    I.long = strataCfg(I['0.2.2'].dir, 'strata-iq3_xxs-262k-int8-2xtx-pw2-kcopy-rb16', 262144, [0, 1]);
    I.gpu0 = strataCfg(I['0.2.2'].dir, 'strata-coder-iq1_m-128k-int8', 131072, 0);
    I.wrap = touch(path.join(root, 'sweeps', 'dual-serve-xtx.sh'), '#!/bin/bash\n');
    return I;
}
const launch = (inst, cfg) => `${inst.qs} ${cfg}`;
const req = (cmd, ctx, gen, extra = {}) => ({ modelPath: '/m/Qwen3.8-Flash-Next-GSQ-RCO-IQ3_XXS-00001-of-00002.gguf', launchCommand: cmd, ctx,
    ctxDepth: 32768, promptTokens: 4000, promptTps: gen * 7, genTps: gen, aborted: false, ...extra });
const many = (n, f) => Array.from({ length: n }, (_x, i) => f(i));

// ---------------------------------------------------------------- the serving config of one launch
test('strataServing: the launching install + the config file + the context; the cards from the config file', (t) => {
    const I = installs(tmpRoot(t, 'sv'));
    const two = M.strataServing(launch(I['0.2.2'], I.two), 131072), one = M.strataServing(launch(I['0.1.32'], I.one), 131072);
    assert.equal(two.label, 'Strata-0.2.2 · strata-iq3_xxs-2xtx-pw2-kcopy-rb16 · 2 cards · 128k');
    assert.equal(one.label, 'Strata-0.1.32 · strata-iq3_xxs · 1 card · 128k', 'no `gpu` in the file: the engine takes its first card');
    assert.deepEqual([two.install, two.config, two.cards, two.ctx], ['Strata-0.2.2', 'strata-iq3_xxs-2xtx-pw2-kcopy-rb16.json', 2, 131072]);
    assert.equal(M.strataServing(launch(I['0.2.2'], I.gpu0), 131072).cards, 1, '"gpu": 0 is one card');
    assert.notEqual(two.key, one.key);
    assert.notEqual(M.strataServing(launch(I['0.2.2'], I.long), 262144).key, M.strataServing(launch(I['0.2.2'], I.long), 131072).key, 'another context: another serving config');
    // the -thp install launching Strata-0.2.2's file is another engine build: another serving config, the file named with its dir
    const thp = M.strataServing(launch(I['0.2.2-thp'], I.long), 262144);
    assert.notEqual(thp.key, M.strataServing(launch(I['0.2.2'], I.long), 262144).key);
    assert.equal(thp.label, 'Strata-0.2.2-thp · Strata-0.2.2/strata-iq3_xxs-262k-int8-2xtx-pw2-kcopy-rb16 · 2 cards · 256k');
    // a wrapper that starts a helper model first: another serving config, named
    const wrapped = M.strataServing(`${I.wrap} --helper 27b-q4 ${launch(I['0.1.32'], I.one)}`, 131072);
    assert.notEqual(wrapped.key, one.key);
    assert.equal(wrapped.label, 'Strata-0.1.32 · strata-iq3_xxs · 1 card · 128k · with dual-serve-xtx.sh --helper 27b-q4');
    // where it listens and the row-variant tag say nothing about speed
    assert.equal(M.strataServing(`${launch(I['0.2.2'], I.two)} --port 8080`, 131072).key, two.key);
    assert.equal(M.strataServing(`${launch(I['0.2.2'], I.two)} #row-variant=transcript-ctl`, 131072).key, two.key);
    // a request that recorded no context: the config file's --max-context
    assert.equal(M.strataServing(launch(I['0.2.2'], I.long), null).key, M.strataServing(launch(I['0.2.2'], I.long), 262144).key);
    // a config file that is gone: its cards are not known (never guessed from the machine reading the log)
    const gone = M.strataServing(launch(I['0.2.2'], path.join(I['0.2.2'].dir, 'strata-gone.json')), 131072);
    assert.equal(gone.cards, null);
    assert.equal(gone.label, 'Strata-0.2.2 · strata-gone · cards not known · 128k');
    // ids and labels carry no absolute path (the public site cuts paths to their last segment)
    for (const s of [two, one, thp, wrapped, gone]) { assert.doesNotMatch(s.key, /(?:^|\s)\//); assert.doesNotMatch(s.label, /(?:^|\s)\//); }
    // not a Strata launch
    assert.equal(M.strataServing('/b/llama.cpp/build/bin/llama-server -m /m/x.gguf -c 65536', 65536), null);
    assert.equal(M.strataServing('/x/project-maya-v1.1.73/queue-serve.sh /x/project-maya-v1.1.73/maya-maya-s24-hip-tuned.json', 262144), null, 'Maya: mayaServing');
});

// ---------------------------------------------------------------- the speed groups of a model's requests
function strataModel(I) {
    const m = { _bench: [], _requests: [] };
    const add = (n, cmd, ctx, gen, extra) => m._requests.push(...many(n, () => req(cmd, ctx, gen, extra)));
    add(22, launch(I['0.1.32'], I.one), 131072, 70);                       // one card, 128k
    add(20, launch(I['0.2.2'], I.two), 131072, 108);                       // two cards, 128k
    add(3, `${launch(I['0.2.2'], I.two)} --port 8080`, 131072, 108);       // the same, as a live row records it
    add(24, launch(I['0.2.2'], I.long), 262144, 95);                       // two cards, 256k
    add(1, launch(I['0.2.2'], I.long), null, 95);                          // the same, no context recorded
    add(21, launch(I['0.2.2-thp'], I.long), 262144, 99);                   // the -thp install, 256k
    add(5, `${I.wrap} --helper 27b-q4 ${launch(I['0.1.32'], I.one)}`, 131072, 60);   // with a helper model
    return m;
}
test('speed groups: one per Strata serving config (was ONE "?build" group across installs, cards and contexts)', (t) => {
    const I = installs(tmpRoot(t, 'groups'));
    const cfgs = M.speedConfigsFor(strataModel(I));
    const by = Object.fromEntries(cfgs.map((c) => [c.configKey, c]));
    assert.deepEqual(Object.keys(by).sort(), [
        'Strata-0.1.32 · strata-iq3_xxs · 1 card · 128k',
        'Strata-0.1.32 · strata-iq3_xxs · 1 card · 128k · with dual-serve-xtx.sh --helper 27b-q4',
        'Strata-0.2.2 · strata-iq3_xxs-262k-int8-2xtx-pw2-kcopy-rb16 · 2 cards · 256k',
        'Strata-0.2.2 · strata-iq3_xxs-2xtx-pw2-kcopy-rb16 · 2 cards · 128k',
        'Strata-0.2.2-thp · Strata-0.2.2/strata-iq3_xxs-262k-int8-2xtx-pw2-kcopy-rb16 · 2 cards · 256k',
    ]);
    // each group's own requests, its own context, its own speed: never a mix
    const two = by['Strata-0.2.2 · strata-iq3_xxs-2xtx-pw2-kcopy-rb16 · 2 cards · 128k'];
    assert.deepEqual([two.requests, two.ctx, two.at32k.genTps, two.at32k.n], [23, 131072, 108, 23]);
    const long = by['Strata-0.2.2 · strata-iq3_xxs-262k-int8-2xtx-pw2-kcopy-rb16 · 2 cards · 256k'];
    assert.deepEqual([long.requests, long.ctx, long.at32k.genTps], [25, 262144, 95]);
    assert.equal(by['Strata-0.1.32 · strata-iq3_xxs · 1 card · 128k'].at32k.genTps, 70);
    assert.equal(cfgs.reduce((s, c) => s + c.requests, 0), 96, 'every request counted once');
    for (const c of cfgs) assert.equal(c.serving, 'strata');
    assert.equal(two.cards, 2, 'the card count rides on the config, for the Leaderboard cell');
    assert.equal(by['Strata-0.1.32 · strata-iq3_xxs · 1 card · 128k'].cards, 1);
    // the prefill chart's per-config curves use the same groups and names
    const pc = M.prefillCurve(strataModel(I));
    assert.deepEqual(pc.byConfig.map((c) => c.id).sort(), cfgs.map((c) => c.id).sort());
    assert.deepEqual(pc.byConfig.map((c) => c.label).sort(), Object.keys(by).sort());
});

test('unchanged keys: llama.cpp, Avalon, Maya and hipfire launches group as before; hipfire\'s label names its engine', (t) => {
    const ll = '/home/k/AI/llama.cpp-b11815/build-hip/bin/llama-server -m /m/x.gguf -c 131072 -dev ROCm0,ROCm1 -ts 47,1 --port 8080';
    assert.equal(M.speedLaunchKey(ll, 131072), M.normalizeLaunch(ll));
    const av = '/home/k/AI/avalon-762a3dae8-rocm10.1/build/bin/llama-server -m /m/a.gguf -c 262144 -dev ROCm0 --cache-type-k q8_0';
    assert.equal(M.speedLaunchKey(av, 262144), M.normalizeLaunch(av));
    const root = tmpRoot(t, 'maya');
    const md = path.join(root, 'project-maya-v1.1.73');
    touch(path.join(md, 'queue-serve.sh'), '#!/bin/bash\n');
    const mcfg = touch(path.join(md, 'maya-maya-s24-hip-tuned.json'), JSON.stringify({ model_name: 'glm-5.3-flash', installer: { quant: 'Maya-S24' }, args: ['--max-context', '262144'] }));
    const mc = `${md}/queue-serve.sh ${mcfg}`;
    assert.equal(M.speedLaunchKey(mc, 262144), M.mayaServing(mc).key);
    const hf = '/home/k/code/codebench/tools/hipfire_shim.py -m /data/models/hipfire/qwen3.8-27b.mq4-xts -c 131072 --tag qwen3.8:27b-mq4-xts --spec mtp --kv-mode q8 -dev ROCm1 --bin /home/k/AI/hipfire-165cf0e962-home/bin/hipfire';
    assert.equal(M.speedLaunchKey(hf, 131072), M.normalizeLaunch(hf), 'hipfire: its full command was already its own group');
    const m = { _bench: [], _requests: [req(ll, 131072, 30), req(hf, 131072, 50), req(hf.replace('ROCm1', 'ROCm0'), 131072, 51)] };
    const cfgs = M.speedConfigsFor(m);
    assert.equal(cfgs.length, 3);
    assert.equal(cfgs.find((c) => c.id === M.normalizeLaunch(ll)).configKey, M.configKey(M.parseFlags(ll)), 'a llama.cpp label is what it was');
    assert.equal(cfgs.find((c) => c.id === M.normalizeLaunch(ll)).serving, undefined);
    assert.equal('cards' in cfgs.find((c) => c.id === M.normalizeLaunch(ll)), false, 'a llama.cpp config: its devices are in its label');
    assert.equal(cfgs.find((c) => c.id === M.normalizeLaunch(hf)).configKey, 'hipfire-165cf0e962-home · ROCm1 · 128k · KV q8 · MTP');
});

// ---------------------------------------------------------------- the Leaderboard's speed cell
const cell = (passes, attempts) => ({ status: passes ? 'pass' : 'fail', solved: passes > 0, excluded: false, attempts, passes, credit: passes / attempts, ran_at: 1790000000000 });
const tasks = { t1: cell(1, 1), t2: cell(1, 1), t3: cell(0, 1), t4: cell(1, 1), t5: cell(0, 1), t6: cell(1, 1) };
const cfg = (ctx, ctxLabel, bi) => ({ key: JSON.stringify([ctx, bi]), facets: { harness: { prompt_level: 'L2', harness_mode: 'agentic', timeout_s: 7200 }, build: { build_info: bi, dir: null }, output: [] },
    prompt_level: 'L2', harness_mode: 'agentic', timeout_s: 7200, n_ctx: ctx, ctx_label: ctxLabel, runner: 'opencode', dirs: ['b'], agg: { attempted: 6, scored: 6 }, tasks });
test('Leaderboard: the speed cell is the FASTEST exact serving config at the row\'s context, named with its install, file, cards and context', async (t) => {
    const { curatedBoard } = await ui('shared/curated.js');
    const I = installs(tmpRoot(t, 'board'));
    const speedConfigs = M.speedConfigsFor(strataModel(I));
    const cat = (ctx, label) => ({ allTaskIds: ['t1', 't2', 't3', 't4', 't5', 't6'], diagnosticTaskIds: [], taskTotal: 6, models: [{
        key: 'local:qwen3.8-flash-next-gsq-rco:iq3-xxs', display: 'Qwen3.8-Flash-Next-GSQ-RCO IQ3_XXS', family: 'Qwen3.8-Flash-Next-GSQ-RCO', quant: 'IQ3_XXS',
        provider: 'local', efforts: [], counts: { qualityTasks: 6, requests: 96 }, quality: {},
        // the row's runs used every one of these serving configs (lib/models.js speedServed, 2026-11-24 speedrows)
        configs: [{ ...cfg(ctx, label, 'Strata 0.1.47'), speedServed: speedConfigs.map((s) => ({ model: 'local:qwen3.8-flash-next-gsq-rco:iq3-xxs', id: s.id, n: s.requests })) }], speedConfigs }] });
    // 256k row: before, the one pooled group was labelled 128k (its first request) and the row showed no speed at all
    const long = curatedBoard(cat(262144, '256k')).rows[0];
    assert.ok(long.speed, 'a 256k row gets its 256k serving configs');
    assert.equal(long.speed.genTps, 99);
    assert.equal(long.speed.config, 'Strata-0.2.2-thp · Strata-0.2.2/strata-iq3_xxs-262k-int8-2xtx-pw2-kcopy-rb16 · 2 cards · 256k');
    // 128k row: the two-card config (108) is the fastest; its line says two cards, and it is that config's number alone
    const short = curatedBoard(cat(131072, '128k')).rows[0];
    assert.equal(short.speed.genTps, 108);
    assert.equal(short.speed.config, 'Strata-0.2.2 · strata-iq3_xxs-2xtx-pw2-kcopy-rb16 · 2 cards · 128k');
    assert.equal(short.speed.n, 23);
    assert.equal(short.speed.cards, 2, 'the cards, for the cell to show first (its 15rem line cuts a long name)');
    assert.equal(long.speed.cards, 2);
    // the cell's tooltip says what it is: the fastest exact serving config of the row's data, not "its engine"
    assert.match(short.speedNote, /fastest single exact serving config/);
    assert.match(short.speedNote, /never pooled/);
    assert.doesNotMatch(short.speedNote, /its engine,/);
});
