'use strict';
// MAYA: SEPARATE FOR SPEED, SHARED FOR QUALITY (2026-11-22, Kyle on the combo config: "Separate for speed, shared for
// quality", refined: "The config name should only include quality elements. Speed elements should live in tags that can be
// optionally differentiated"). maya-maya-s24-hip-tuned-combo.json is maya-maya-s24-hip-tuned.json +
// MAYA_GLM_PREFILL_CPU_GATE=0 + MAYA_GLM_RESERVE_MB 512 (speed round 2, queue 2192; real-run test 2196): speed knobs only.
//   - QUALITY ("Other quality elements are e.g. context size"): read from the config's CONTENT (lib/models.js mayaClassify,
//     the table MAYA_FIELDS / MAYA_ARGS): the row is model + quant + engine + ablation-on / thinking-off; sampling,
//     reasoning effort and fit_max_tokens are the `output` quality facet, the context the n_ctx; anything unclassified the
//     `other` facet. Every name word (tuned, combo, ...) is a speed tag: the tuned and combo configs, the untuned and tuned
//     Maya-M, on either install, are one row each, a misleading name moves nothing, and the planner's "already ran" index
//     (lib/configid.js) treats them as one config too. The name's quality words (MAYA_QUALITY_WORDS) stand in only for a
//     launched file that is gone;
//   - SPEED: every Maya speed figure comes from ONE serving config -- the launched config file + the install's engine
//     version. A stored run's config carries the config file in its placement facet and the engine version in its build
//     facet (off for quality, on for speed: the time groups split, the quality groups pool); a logged request's speed
//     group is its serving config (before: every Maya launch read "?build" and pooled); the model's own speed summary
//     (at8k / at32k / at64k) is its best-measured serving config's, named, never a pool of them.
// Every file is a temp fixture.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const M = require('../plugins/bench/lib/models') /* TRANSITIONAL-BENCH */;
const C = require('../plugins/bench/lib/codebench') /* TRANSITIONAL-BENCH */;
const ID = require('../plugins/bench/lib/configid') /* TRANSITIONAL-BENCH */;
const A = require('../plugins/bench/lib/annotations') /* TRANSITIONAL-BENCH */;

const touch = (p, data = 'x') => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data); return p; };
function tmpRoot(t, tag) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), `maya-split-${tag}-`));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    return root;
}
let uiDir = null;
async function ui(rel) {
    if (!uiDir) {
        uiDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-mayasplit-'));
        fs.cpSync(path.join(__dirname, '..', 'ui'), path.join(uiDir, 'ui'), { recursive: true, filter: (s) => !/\.bak/.test(s) });
        fs.writeFileSync(path.join(uiDir, 'package.json'), JSON.stringify({ type: 'module' }));
        if (globalThis.window === undefined) globalThis.window = { addEventListener() {} };
    }
    return import(`file://${path.join(uiDir, 'ui', rel)}`);
}
test.after(() => { if (uiDir) fs.rmSync(uiDir, { recursive: true, force: true }); });

// two installs the way ours look: project-maya-<commit> (VERSION 1.1.70) and project-maya-v1.1.73, each with the S24
// tuned config; v1.1.73 also has the -combo copy (its env + gate 0 + RESERVE 512)
function installs(root) {
    const out = {};
    for (const [tag, dir, version] of [['v70', 'project-maya-6fc4efb111', '1.1.70'], ['v73', 'project-maya-v1.1.73', '1.1.73']]) {
        const d = path.join(root, dir);
        touch(path.join(d, 'VERSION'), `${version}\n`);
        const qs = touch(path.join(d, 'queue-serve.sh'), '#!/bin/bash\nexec ./maya.sh --config "$1"\n');
        const cfg = { exe: path.join(d, 'build-hip', 'maya'), args: ['--glm-pack', path.join(root, 'Maya', 'Maya-S24', 'pack'), '--max-context', '262144'],
            cwd: d, model_name: 'glm-5.3-flash', gpu: [0, 1], sampling: { temperature: 1.0, top_p: 0.95 }, reasoning_effort: 'max', backend: 'hip',
            env: { MAYA_GLM_RESERVE_MB: '1024', MAYA_GLM_RAM_RESIDENT: '1' }, fit_max_tokens: true,
            // every installer field our setups write (setup v1.1.73 adds `ablate: "loaded"`): none unclassified
            installer: { models_dir: path.join(root, 'Maya'), quant: 'Maya-S24', gguf: null, gguf_dir: null, draft: 'mtp', written: '2026-11-22 03:56', ablate: 'loaded' } };
        const tuned = touch(path.join(d, 'maya-maya-s24-hip-tuned.json'), JSON.stringify(cfg));
        out[tag] = { dir: d, qs, tuned, version };
        if (tag === 'v73') {
            out[tag].combo = touch(path.join(d, 'maya-maya-s24-hip-tuned-combo.json'),
                JSON.stringify({ ...cfg, env: { ...cfg.env, MAYA_GLM_PREFILL_CPU_GATE: '0', MAYA_GLM_RESERVE_MB: '512' } }));
            out[tag].yarn = touch(path.join(d, 'maya-maya-s24-hip-tuned-yarn2.json'), JSON.stringify(cfg));     // a misleading name, base content
            out[tag].fast = touch(path.join(d, 'maya-maya-s24-hip-fastpath2.json'), JSON.stringify(cfg));       // a word nobody listed: a speed tag
            out[tag].nothink = touch(path.join(d, 'maya-maya-s24-hip-tuned-nothink.json'), JSON.stringify(cfg)); // named nothink, thinking ON
            out[tag].off = touch(path.join(d, 'maya-maya-s24-hip-tuned-x.json'), JSON.stringify({ ...cfg, reasoning_effort: 'none' }));   // thinking off
            out[tag].abl = touch(path.join(d, 'maya-maya-s24-hip-tuned-y.json'), JSON.stringify({ ...cfg, args: [...cfg.args, '--ablate', '/x/dir.gguf', '--ablate-default', 'on'] }));
            out[tag].cool = touch(path.join(d, 'maya-maya-s24-hip-tuned-z.json'), JSON.stringify({ ...cfg, sampling: { temperature: 0.6, top_p: 0.95 } }));
            out[tag].unk = touch(path.join(d, 'maya-maya-s24-hip-tuned-w.json'), JSON.stringify({ ...cfg, args: [...cfg.args, '--rope-scale', '2'], env: { ...cfg.env, FOO_X: '1' } }));
            out[tag].mm = touch(path.join(d, 'maya-maya-m-hip.json'), JSON.stringify({ ...cfg, installer: { quant: 'Maya-M' } }));
            out[tag].mmTuned = touch(path.join(d, 'maya-maya-m-hip-tuned.json'), JSON.stringify({ ...cfg, installer: { quant: 'Maya-M' } }));
        }
    }
    return out;
}
const q = (inst, cfgPath) => `${inst.qs} ${cfgPath}`;
const RUN_CFG = { runner: 'opencode', model: 'llama-local/local-262k', timeout_s: 7200, harness_mode: 'agentic', prompt_level: 'L3' };
// what a stored Maya result carries: model_path "pack/full", no launch command, no build_info (Maya's /props)
const run = (dir) => ({ dir, config: RUN_CFG, server: { model_path: 'pack/full', n_ctx: 262144 } });
const TUNED = 'local:glm-5.3-flash:maya-s24~maya';   // the row: model + engine + quality words only (no "tuned")

// ---------------------------------------------------------------- quality: one row
test('quality: only quality words make a row -- tuned / combo / any other word are speed tags (and the planner\'s same config)', (t) => {
    const I = installs(tmpRoot(t, 'id'));
    M.configure({ queueLaunch: new Map(), weightsRegistry: { paths: {} } });
    try {
        const tuned73 = M.batteryIdentity(run('b1'), [], q(I.v73, I.v73.tuned));
        const tuned70 = M.batteryIdentity(run('b2'), [], q(I.v70, I.v70.tuned));
        const combo = M.batteryIdentity(run('b3'), [], q(I.v73, I.v73.combo));
        assert.equal(tuned73.key, TUNED);
        assert.equal(tuned70.key, TUNED, 'the engine version is no row');
        assert.equal(combo.key, TUNED, 'combo = tuned + speed knobs: the same quality row');
        assert.deepEqual([combo.display, tuned73.display], ['GLM-5.3-Flash Maya-S24 (Maya engine)', 'GLM-5.3-Flash Maya-S24 (Maya engine)'], 'no speed word in the name');
        assert.equal(M.batteryIdentity(run('b4'), [], q(I.v73, I.v73.fast)).key, TUNED, 'a word nobody listed is a speed tag: no row');
        // the CONTENT decides, never the name
        assert.equal(M.batteryIdentity(run('b4'), [], q(I.v73, I.v73.yarn)).key, TUNED, 'named -yarn2, the base content: the base row');
        assert.equal(M.batteryIdentity(run('b4'), [], q(I.v73, I.v73.nothink)).key, TUNED, 'named -nothink, thinking on: the base row');
        const nt = M.batteryIdentity(run('b4'), [], q(I.v73, I.v73.off));
        assert.deepEqual([nt.key, nt.display], [`${TUNED}~nothink`, 'GLM-5.3-Flash Maya-S24 (Maya engine, thinking off)'], 'reasoning_effort none: thinking off');
        assert.equal(M.batteryIdentity(run('b4'), [], q(I.v73, I.v73.abl)).key, `${TUNED}~ablate`, 'the ablation on by default: its own row');
        // other quality elements are facets inside the row (as for llama.cpp): sampling / effort in `output`, unknowns in
        // `other` -- the planner keeps them apart, the row stays one
        const fac = (p) => M.runDescriptor(run('b9'), 'local', TUNED, q(I.v73, p)).facets;
        assert.deepEqual(fac(I.v73.tuned).output, ['fit_max_tokens=true', 'reasoning_effort=max', 'sampling.temperature=1', 'sampling.top_p=0.95']);
        assert.deepEqual(fac(I.v73.combo).output, fac(I.v73.tuned).output, 'combo: the same quality facets');
        assert.notDeepEqual(fac(I.v73.cool).output, fac(I.v73.tuned).output, 'another temperature: another quality config');
        assert.equal(M.batteryIdentity(run('b4'), [], q(I.v73, I.v73.cool)).key, TUNED, '... in the same row');
        assert.deepEqual(fac(I.v73.unk).other, ['unclassified argument --rope-scale 2', 'unclassified env FOO_X=1'], 'unknowns are flagged in a quality facet');
        assert.deepEqual(fac(I.v73.tuned).other, [], 'every field of our configs is classified');
        // speed tags: the knobs (placement), drafting (speculative), the engine (build) -- never in the quality facets
        assert.ok(fac(I.v73.combo).placement.includes('MAYA_GLM_RESERVE_MB=512') && fac(I.v73.combo).placement.includes('MAYA_GLM_PREFILL_CPU_GATE=0'));
        assert.ok(fac(I.v73.tuned).placement.includes('MAYA_GLM_RESERVE_MB=1024') && fac(I.v73.tuned).placement.includes('gpu=0,1'));
        assert.equal(fac(I.v73.tuned).build.build_info, 'Maya engine 1.1.73');
        const sk = (p) => ID.identityOfSpec({ dir: 'b5', config: RUN_CFG, launch: q(I.v73, p), env: {} }).key;
        assert.notEqual(sk(I.v73.cool), sk(I.v73.tuned), 'the planner: another temperature is another config');
        // Maya-M untuned and tuned: one row
        assert.equal(M.batteryIdentity(run('b4'), [], q(I.v73, I.v73.mmTuned)).key, M.batteryIdentity(run('b4'), [], q(I.v73, I.v73.mm)).key);
        assert.equal(M.batteryIdentity(run('b4'), [], q(I.v73, I.v73.mm)).key, 'local:glm-5.3-flash:maya-m~maya');
        // the whitelist is explicit
        for (const w of ['ablate', 'nothink', 'yarn2', 'loweffort', 'unslothtpl']) assert.ok(M.MAYA_QUALITY_WORDS.test(w), w);
        for (const w of ['tuned', 'combo', 'fastpath2', 's24b', 'reserve512']) assert.ok(!M.MAYA_QUALITY_WORDS.test(w), w);
        // the speed tags are carried
        assert.deepEqual(M.mayaVariant(q(I.v73, I.v73.combo)).speedTags, ['tuned', 'combo']);
        // the planner's identity (lib/configid.js): the same schedule key and solve-map cell, so "already ran" is shared
        const spec = (l) => ({ dir: 'b5', config: RUN_CFG, launch: l, env: {} });
        const a = ID.identityOfSpec(spec(q(I.v73, I.v73.tuned))), b = ID.identityOfSpec(spec(q(I.v73, I.v73.combo)));
        assert.deepEqual([b.rowKey, b.key, b.cell], [a.rowKey, a.key, a.cell]);
    } finally { M.configure({}); }
});

// ---------------------------------------------------------------- speed: the serving config
test('serving config: the install\'s engine version + the config file; null for any other launch', (t) => {
    const I = installs(tmpRoot(t, 'sv'));
    const s73 = M.mayaServing(q(I.v73, I.v73.combo)), s70 = M.mayaServing(q(I.v70, I.v70.tuned));
    assert.deepEqual([s73.version, s73.config, s73.engine], ['1.1.73', 'maya-maya-s24-hip-tuned-combo.json', 'Maya engine 1.1.73']);
    assert.deepEqual([s70.version, s70.config, s70.engine], ['1.1.70', 'maya-maya-s24-hip-tuned.json', 'Maya engine 1.1.70']);
    assert.notEqual(s73.key, M.mayaServing(q(I.v73, I.v73.tuned)).key, 'another config file: another serving config');
    assert.notEqual(s70.key, M.mayaServing(q(I.v73, I.v73.tuned)).key, 'another install: another serving config');
    assert.match(s73.label, /Maya engine 1\.1\.73/); assert.match(s73.label, /tuned \+ combo/); assert.match(s73.label, /tuned-combo\.json/);
    assert.deepEqual(s73.tags, ['tuned', 'combo']);
    assert.equal(M.mayaServing('/b/llama-server -m /m/x.gguf -c 4096'), null);
    assert.equal(M.mayaServing('/x/Strata-0.2.16/queue-serve.sh /x/Strata-0.2.16/strata-iq3_xxs-262k.json'), null);
    // how it ran, for display: the version from the install when the result recorded none (Maya's /props has no build_info)
    assert.equal(M.strataLaunchInfo(q(I.v73, I.v73.tuned), { model_path: 'pack/full' }, 0).engine, 'Maya engine 1.1.73');
});

test('request speed groups: one per Maya serving config (was one "?build" group for every Maya launch); llama.cpp unchanged', (t) => {
    const I = installs(tmpRoot(t, 'req'));
    const req = (cmd, depth, pp, tg) => ({ modelPath: 'pack/full', launchCommand: cmd, ctx: 262144, ctxDepth: depth, promptTokens: 4000, promptTps: pp, genTps: tg, aborted: false });
    const cmds = [q(I.v70, I.v70.tuned), q(I.v73, I.v73.tuned), q(I.v73, I.v73.combo)];
    const rates = [[400, 30], [410, 31], [430, 32]];
    const m = { _bench: [], _requests: [] };
    cmds.forEach((cmd, i) => { for (let k = 0; k < 5 + i; k++) m._requests.push(req(cmd, 32768, rates[i][0], rates[i][1])); });
    const cfgs = M.speedConfigsFor(m);
    assert.equal(cfgs.length, 3, 'three serving configs, three speed groups');
    const byLabel = Object.fromEntries(cfgs.map((c) => [c.configKey, c]));
    const combo = cfgs.find((c) => /tuned-combo/.test(c.configKey));
    assert.ok(combo, 'labelled with its serving config');
    assert.equal(combo.at32k.prefillTps, 430);
    assert.equal(combo.at32k.genTps, 32);
    assert.ok(Object.keys(byLabel).some((k) => /1\.1\.70/.test(k)) && Object.keys(byLabel).some((k) => /1\.1\.73/.test(k)));
    // the model's own summary: ONE serving config's (the best-measured: combo, 7 requests), named -- never the pool's median
    const s = M.servingSpeedOf(m);
    assert.equal(s.at32k.prefillTps, 430);
    assert.match(s.servingConfig, /tuned-combo/);
    assert.equal(s.servingConfigs, 3);
    // a llama.cpp model's requests are keyed as before (the full launch)
    const ll = { _bench: [], _requests: [{ modelPath: '/m/x.gguf', launchCommand: '/b/llama-server -m /m/x.gguf -c 65536 -fa on', ctx: 65536, ctxDepth: 32768, promptTokens: 4000, promptTps: 900, genTps: 50, aborted: false }] };
    assert.equal(M.speedConfigsFor(ll).length, 1);
    assert.equal(M.servingSpeedOf(ll).servingConfig, undefined, 'not a Maya model: its summary is what it was');
    assert.equal(M.speedLaunchKey(q(I.v73, I.v73.combo)), M.mayaServing(q(I.v73, I.v73.combo)).key);
    assert.equal(M.speedLaunchKey('/b/llama-server -m /m/x.gguf -c 65536'), M.normalizeLaunch('/b/llama-server -m /m/x.gguf -c 65536'));
});

// ---------------------------------------------------------------- the catalog: one quality row, three speed groups
function tree(t) {
    const root = tmpRoot(t, 'cat');
    for (const d of ['tasks', 'annotations', 'session-store']) fs.mkdirSync(path.join(root, d), { recursive: true });
    const I = installs(root);
    const T0 = Date.parse('2026-11-22T08:00:00Z') / 1000;
    // the configs were written before the runs (a config written after a run: "config edited after this run", below)
    for (const inst of [I.v70, I.v73]) for (const f of fs.readdirSync(inst.dir).filter((n) => n.endsWith('.json'))) fs.utimesSync(path.join(inst.dir, f), T0 - 3600, T0 - 3600);
    const put = (dir, task, status, at) => {
        const solved = status === 'pass';
        const f = touch(path.join(root, 'results', dir, `${task}.json`), JSON.stringify({
            task, runner: 'opencode', model: RUN_CFG.model, status, server: { model_path: 'pack/full', n_ctx: 262144 },
            manifest: { ...RUN_CFG, started_at: new Date((T0 + at) * 1000).toISOString() }, cap_used: 7200,
            run: { wall_s: 600, tokens_out: 100, tool_calls: 5, exit_code: 0 },
            score: { solved, assertions: { passed: solved ? 3 : 1, failed: solved ? 0 : 2, total: 3 } } }));
        fs.utimesSync(f, T0 + at + 600, T0 + at + 600);
    };
    const B = { v70: 'maya-s24-v70-tuned', v73: 'maya-s24-v73-tuned', combo: 'maya-s24-v73-combo' };
    put(B.v70, 'tk-a', 'pass', 0); put(B.v73, 'tk-b', 'fail', 1000); put(B.combo, 'tk-c', 'pass', 2000); put(B.combo, 'tk-a', 'pass', 3000);
    const queueLaunch = new Map([[B.v70, q(I.v70, I.v70.tuned)], [B.v73, q(I.v73, I.v73.tuned)], [B.combo, q(I.v73, I.v73.combo)]]);
    return { root, I, B, queueLaunch };
}
function catalogOf(t, x) {
    const had = process.env.CODEBENCH_ANNOTATIONS_DIR;
    process.env.CODEBENCH_ANNOTATIONS_DIR = path.join(x.root, 'annotations');
    A._resetForTests();
    t.after(() => { if (had === undefined) delete process.env.CODEBENCH_ANNOTATIONS_DIR; else process.env.CODEBENCH_ANNOTATIONS_DIR = had; A._resetForTests(); M.configure({}); });
    M.configure({
        paths: { csv: path.join(x.root, 'none.csv'), bestConfigs: path.join(x.root, 'none.md'), benchLog: path.join(x.root, 'none.log'), sweepState: path.join(x.root, 'none.json'),
            codebenchRoot: x.root, dashboardConfig: path.join(x.root, 'nope.json') },
        queueLaunch: x.queueLaunch, weightsRegistry: { paths: {} },
    });
    C.listRuns(x.root);
    return JSON.parse(JSON.stringify(M.listModels()));
}

test('catalog: the three batteries are ONE quality row; their configs name the config file (placement) and engine (build)', async (t) => {
    const x = tree(t);
    const cat = catalogOf(t, x);
    const maya = cat.models.filter((m) => /glm-5\.3-flash/.test(m.key));
    assert.deepEqual(maya.map((m) => m.key), [TUNED], 'one quality row (no ~combo row)');
    const m = maya[0];
    assert.equal(m.counts.qualityBatteries, 3);
    assert.equal(m.tasks['tk-a@L3'].attempts, 2, 'tk-a ran on v1.1.70 tuned and on v1.1.73 combo: one problem, two attempts');
    const facetsOf = (dir) => m.configs.find((c) => (c.dirs || []).includes(dir)).facets;
    const fp = (dir) => [facetsOf(dir).placement[0], facetsOf(dir).build && facetsOf(dir).build.build_info];
    assert.deepEqual(fp(x.B.v70), ['maya-maya-s24-hip-tuned.json', 'Maya engine 1.1.70']);
    assert.deepEqual(fp(x.B.v73), ['maya-maya-s24-hip-tuned.json', 'Maya engine 1.1.73']);
    assert.deepEqual(fp(x.B.combo), ['maya-maya-s24-hip-tuned-combo.json', 'Maya engine 1.1.73']);
    assert.ok(facetsOf(x.B.combo).placement.includes('MAYA_GLM_RESERVE_MB=512'), 'the speed tags: the knobs that ran');
    assert.deepEqual(facetsOf(x.B.combo).output, facetsOf(x.B.v70).output, 'the quality facets: the same');
    // a config edited after a run: its knobs then are not known -- the speed tags say so; the quality facets stay
    const later = M.mayaFacets(q(x.I.v73, x.I.v73.combo), Date.parse('2026-11-22T06:00:00Z'));
    assert.deepEqual(later.placement, ['maya-maya-s24-hip-tuned-combo.json', 'config edited after this run']);
    assert.deepEqual(later.output, facetsOf(x.B.combo).output);
    // the Models page's groups (ui/shared/leaderboard.js groupConfigs): quality pools all three, speed keeps three apart
    const L = await ui('shared/leaderboard.js');
    const entries = m.configs.map((c) => ({ m, c }));
    assert.equal(L.groupConfigs(entries, L.FACET_DEFAULTS.quality).length, 1, 'quality: one group');
    assert.equal(L.groupConfigs(entries, L.FACET_DEFAULTS.full).length, 3, 'speed / time: one group per serving config');
    // and the pooled quality group says what it pools
    const qg = L.groupConfigs(entries, L.FACET_DEFAULTS.quality)[0];
    assert.ok(qg.varies.includes('placement') && qg.varies.includes('build'), `the quality group lists what varies: ${qg.varies}`);
});
