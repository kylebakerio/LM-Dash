// The launcher's Images switch (2026-11-13, Kyle: "the dash launcher should allow enabling image features").
// What the launch command gains with it on, and that it gains nothing with it off, per engine:
//   - llama-server: buildLlamaArgs (cut out of server4.js) with mmprojEnabled on / off;
//   - Strata: lib/strata.js resolveLaunch with the `images` option on / off. On: a copy with --vision and the CPU
//     picture reader. Off: the same launch as before, byte for byte.
// Also: whether a launch can read pictures here (lib/images.js); the bench plugin's queue presets never get it (its own test); what
// the row shows and what a profile is saved with (ui/shared/launchimages.js); and the server wiring
// (resolveLaunchCommand, launchImages). Every file is a temp fixture. Nothing starts.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const images = require('../lib/images');
const strata = require('../lib/strata');
const LI = require('../ui/shared/launchimages');

const server = fs.readFileSync(path.join(__dirname, '..', 'server4.js'), 'utf8');
const touch = (p, text = 'x') => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); return p; };
function sliceFn(src, name) {
    let start = src.indexOf(`\nfunction ${name}(`);
    if (start < 0) start = src.indexOf(`\nasync function ${name}(`);
    assert.ok(start >= 0, `the file has function ${name}`);
    let i = src.indexOf('{', src.indexOf(')', start)), depth = 0;
    for (; i < src.length; i++) { if (src[i] === '{') depth++; else if (src[i] === '}' && --depth === 0) break; }
    return src.slice(start + 1, i + 1);
}

// A Strata install the way ours look: serve/server.py with the picture code, an engine that knows --vision, its
// queue-serve.sh, the Flash-Next shards in a models folder. `reader` / `projector` add the two files images need.
function strataFixture(t, { reader = false, projector = false, projectorUp = false, swift = false, serve = 'class Vision:\n', engine = 'strata --vision --pack' } = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'images-strata-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const dir = path.join(root, 'Strata-9.9.9');
    touch(path.join(dir, 'serve', 'server.py'), serve);
    const exe = touch(path.join(dir, 'engine', 'strata'), engine);
    touch(path.join(dir, 'queue-serve.sh'), '#!/bin/sh\n');
    const stem = swift ? 'Swift-Qwen3.8-Flash-Next-GSQ-RCO-IQ3_XXS' : 'Qwen3.8-Flash-Next-GSQ-RCO-IQ3_XXS';
    const native = touch(path.join(root, 'data', 'models', 'IQ3_XXS', `${stem}-00001-of-00002.gguf`));
    touch(path.join(root, 'data', 'models', 'IQ3_XXS', `${stem}-00002-of-00002.gguf`));
    const mmName = swift ? 'mmproj-Swift-Qwen3.8-Flash-Next-BF16.gguf' : 'mmproj-Qwen3.8-Flash-Next-BF16.gguf';
    const mm = projectorUp ? path.join(root, 'data', 'models', mmName) : path.join(path.dirname(native), mmName);
    if (projector || projectorUp) touch(mm, 'p'.repeat(1234));
    if (reader) touch(path.join(dir, 'engine', 'strata-vision'));
    const cfg = {
        exe, args: ['--pack', path.join(root, 'data', 'packs', 'iq3_xxs'), '--native', native, '--max-context', '131072', '--kv', 'int8', '--spec', '4'],
        cwd: dir, model_name: 'qwen3.8-flash-next-iq3_xxs', log: path.join(dir, 'strata-iq3_xxs.log'), port: 8080, backend: 'hip',
        sampling: { temperature: 1.0, top_p: 0.95, top_k: 20 }, gpu: 0,
    };
    const basePath = path.join(dir, 'strata-iq3_xxs.json');
    fs.writeFileSync(basePath, JSON.stringify(cfg, null, 2));
    const out = path.join(root, 'derived');
    return { root, dir, exe, native, mm, basePath, cfg, out, reader: path.join(dir, 'engine', 'strata-vision') };
}

// ---------------------------------------------------------------- lib/images.js
test('llamaSupport: the projector the form holds -- none, gone, here; a build without --mmproj hides the switch', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'images-llama-'));
    try {
        const model = touch(path.join(root, 'Qwen3.8-27B-UD-Q4_K_XL.gguf'));
        const mm = touch(path.join(root, 'mmproj-F16.gguf'), 'm'.repeat(2000));
        const none = images.llamaSupport({ modelPath: model });
        assert.deepEqual([none.supported, none.available, none.projector], [true, false, null]);
        assert.match(none.reason, /no projector paired with Qwen3\.8-27B-UD-Q4_K_XL\.gguf/);
        const gone = images.llamaSupport({ modelPath: model, mmprojPath: path.join(root, 'gone-mmproj.gguf') });
        assert.deepEqual([gone.available, gone.missing], [false, [path.join(root, 'gone-mmproj.gguf')]]);
        assert.match(gone.reason, /gone-mmproj\.gguf \(not on this machine\)/);
        const here = images.llamaSupport({ modelPath: model, mmprojPath: mm, mmprojEnabled: false });
        assert.deepEqual([here.supported, here.available, here.projector, here.bytes, here.missing], [true, true, mm, 2000, []], 'the switch being off does not change what is available');
        assert.match(here.cost, /offloaded to GPU/);
        assert.match(here.costLine, /no size/);
        assert.equal(images.llamaSupport({ modelPath: model, mmprojPath: mm }, { buildKnows: () => false }).supported, false);
        assert.equal(images.llamaSupport({ modelPath: model, mmprojPath: mm }, { buildKnows: () => true }).available, true);
        assert.equal(images.llamaSupport({ modelPath: model, mmprojPath: 'rel/mm.gguf' }).available, false, 'a relative path is not judged a file');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('strataSupport: the picture reader and the projector, both named when missing; found where setup puts them', (t) => {
    const bare = strataFixture(t);
    const a = images.strataSupport(bare.cfg, { basePath: bare.basePath });
    assert.deepEqual([a.supported, a.available], [true, false]);
    assert.deepEqual(a.missing, [bare.reader, path.join(path.dirname(bare.native), 'mmproj-Qwen3.8-Flash-Next-BF16.gguf')]);
    assert.match(a.reason, /picture reader .*strata-vision.*--vision cpu/);
    assert.match(a.reason, /mmproj-Qwen3\.8-Flash-Next-BF16\.gguf beside Qwen3\.8-Flash-Next-GSQ-RCO-IQ3_XXS-00001-of-00002\.gguf/);
    assert.equal(a.model, bare.native);

    const both = strataFixture(t, { reader: true, projector: true });
    const b = images.strataSupport(both.cfg, { basePath: both.basePath });
    assert.deepEqual([b.supported, b.available, b.reader, b.projector, b.bytes, b.missing], [true, true, both.reader, both.mm, 1234, []]);
    assert.match(b.cost, /nothing taken from the card's memory/);
    assert.match(b.cost, /1\.4 GiB of VRAM/);
    assert.match(b.costLine, /no VRAM/);

    const up = strataFixture(t, { reader: true, projectorUp: true });
    assert.equal(images.strataSupport(up.cfg, { basePath: up.basePath }).projector, up.mm, 'the models root (one folder up) counts too');

    const noReader = strataFixture(t, { projector: true });
    const c = images.strataSupport(noReader.cfg, { basePath: noReader.basePath });
    assert.deepEqual([c.available, c.missing], [false, [noReader.reader]]);

    // Swift has its own projector: the plain Flash-Next one beside it is not taken
    const swift = strataFixture(t, { reader: true, swift: true });
    touch(path.join(path.dirname(swift.native), 'mmproj-Qwen3.8-Flash-Next-BF16.gguf'));
    const s = images.strataSupport(swift.cfg, { basePath: swift.basePath });
    assert.equal(s.available, false);
    assert.match(s.reason, /mmproj-Swift-Qwen3\.8-Flash-Next-BF16\.gguf/);

    // the base file's own "vision" section wins
    const own = strataFixture(t, { reader: true });
    const ownMm = touch(path.join(own.root, 'elsewhere', 'mmproj-x.gguf'));
    assert.equal(images.strataSupport({ ...own.cfg, vision: { mmproj: ownMm } }, { basePath: own.basePath }).projector, ownMm);
});

test('strataSupport: an install or engine without picture code hides the switch; lazy_load is text only', (t) => {
    const oldServe = strataFixture(t, { reader: true, projector: true, serve: 'def main():\n    pass\n' });
    const a = images.strataSupport(oldServe.cfg, { basePath: oldServe.basePath });
    assert.deepEqual([a.supported, a.available], [false, false]);
    assert.match(a.reason, /server has no picture support/);
    const oldEngine = strataFixture(t, { reader: true, projector: true, engine: 'strata --pack' });
    assert.equal(images.strataSupport(oldEngine.cfg, { basePath: oldEngine.basePath }).supported, false);
    const lazy = strataFixture(t, { reader: true, projector: true });
    const l = images.strataSupport({ ...lazy.cfg, lazy_load: true }, { basePath: lazy.basePath });
    assert.deepEqual([l.supported, l.available], [true, false]);
    assert.match(l.reason, /lazy_load/);
    // no cwd in the file: the install is the folder the base file sits in
    const noCwd = { ...lazy.cfg }; delete noCwd.cwd;
    assert.equal(images.strataSupport(noCwd, { basePath: lazy.basePath }).available, true);
});

test('withStrataVision: --vision once and the CPU reader section, as setup.py writes it; the input is not changed', (t) => {
    const f = strataFixture(t, { reader: true, projector: true });
    const info = images.strataSupport(f.cfg, { basePath: f.basePath });
    const before = JSON.stringify(f.cfg);
    const v = images.withStrataVision(f.cfg, info, { cpuCount: () => 32 });
    assert.equal(JSON.stringify(f.cfg), before);
    assert.deepEqual(v.args, [...f.cfg.args, '--vision']);
    assert.deepEqual(v.vision, { exe: f.reader, mmproj: f.mm, model: f.native, gpu: false, max_tokens: 300, threads: 16 });
    assert.equal(images.withStrataVision(v, info, { cpuCount: () => 6 }).args.filter((x) => x === '--vision').length, 1, 'never twice');
    assert.equal(images.withStrataVision(f.cfg, info, { cpuCount: () => 6 }).vision.threads, 3, 'half the logical CPUs');
    assert.equal(images.withStrataVision(f.cfg, info, { cpuCount: () => 1 }).vision.threads, 1);
    assert.throws(() => images.withStrataVision(f.cfg, { available: false, reason: 'needs X' }), /needs X/);
});

// ---------------------------------------------------------------- Strata: resolveLaunch on / off
test('Strata resolveLaunch: off is the launch it always was (base file, or the same overrides copy, byte for byte)', (t) => {
    const f = strataFixture(t, { reader: true, projector: true });
    const plain = strata.resolveLaunch(f.basePath, {}, { outDir: f.out });
    assert.equal(plain.command, `${path.join(f.dir, 'queue-serve.sh')} ${f.basePath} --port 8080`);
    for (const off of [{ outDir: f.out }, { outDir: f.out, images: false }, { outDir: f.out, images: undefined }, { outDir: f.out, images: 'true' }]) {
        assert.deepEqual(strata.resolveLaunch(f.basePath, {}, off), plain, `images ${JSON.stringify(off.images)} = off`);
    }
    assert.equal(fs.existsSync(f.out), false, 'no copy written without overrides');
    // with overrides: the same copy, same name and bytes, whether `images` is absent or false
    const o = { maxContext: 65536, kv: 'fp16' };
    const a = strata.resolveLaunch(f.basePath, o, { outDir: f.out });
    const aText = fs.readFileSync(a.path, 'utf8');
    const b = strata.resolveLaunch(f.basePath, o, { outDir: f.out, images: false });
    assert.equal(b.path, a.path);
    assert.equal(fs.readFileSync(b.path, 'utf8'), aText);
    assert.doesNotMatch(aText, /--vision|"vision"/);
    assert.equal(path.basename(a.path), 'strata-iq3_xxs.9.9.9.dash.json');
});

test('Strata resolveLaunch: on writes <base>.<version>.images.dash.json with --vision + the CPU reader; the base file is untouched', (t) => {
    const f = strataFixture(t, { reader: true, projector: true });
    const baseText = fs.readFileSync(f.basePath, 'utf8');
    const r = strata.resolveLaunch(f.basePath, { maxContext: 65536 }, { outDir: f.out, images: true });
    assert.equal(r.path, path.join(f.out, 'strata-iq3_xxs.9.9.9.images.dash.json'));
    assert.equal(r.command, `${path.join(f.dir, 'queue-serve.sh')} ${r.path} --port 8080`);
    const copy = JSON.parse(fs.readFileSync(r.path, 'utf8'));
    const expectArgs = [...f.cfg.args]; expectArgs[expectArgs.indexOf('--max-context') + 1] = '65536'; expectArgs.push('--vision');
    assert.deepEqual(copy.args, expectArgs, 'the overrides, then exactly one --vision');
    assert.deepEqual({ ...copy.vision, threads: 0 }, { exe: f.reader, mmproj: f.mm, model: f.native, gpu: false, max_tokens: 300, threads: 0 });
    assert.ok(copy.vision.threads >= 1 && copy.vision.threads <= 16);
    assert.equal(copy.log, path.join(f.out, 'strata-iq3_xxs.9.9.9.images.dash.log'), 'its own log');
    const rest = { ...copy }; delete rest.args; delete rest.vision; delete rest.log;
    const baseRest = { ...f.cfg }; delete baseRest.args; delete baseRest.log;
    assert.deepEqual(rest, baseRest, 'nothing else in the config changes');
    assert.equal(fs.readFileSync(f.basePath, 'utf8'), baseText);
    assert.equal(r.images.available, true);
    // no overrides at all: still a copy (the base has no vision)
    const r2 = strata.resolveLaunch(f.basePath, {}, { outDir: f.out, images: true });
    assert.deepEqual(JSON.parse(fs.readFileSync(r2.path, 'utf8')).args, [...f.cfg.args, '--vision']);
    // the copy without images is a different file: switching never rewrites the text-only launch
    const off = strata.resolveLaunch(f.basePath, { maxContext: 65536 }, { outDir: f.out });
    assert.notEqual(off.path, r.path);
});

test('Strata resolveLaunch: on, where this machine cannot read pictures, is refused with the missing reader named', (t) => {
    const f = strataFixture(t, { projector: true });
    assert.throws(() => strata.resolveLaunch(f.basePath, {}, { outDir: f.out, images: true }), (e) => /Images for strata-iq3_xxs\.json/.test(e.message) && e.message.includes(f.reader));
    assert.equal(fs.existsSync(f.out), false, 'nothing written');
});

test('Strata resolveLaunch: `images` inside the overrides (a saved profile\'s config) is not the option -- no pictures', (t) => {
    const f = strataFixture(t, { reader: true, projector: true });
    assert.deepEqual(strata.resolveLaunch(f.basePath, { images: true }, { outDir: f.out }), strata.resolveLaunch(f.basePath, {}, { outDir: f.out }));
    assert.equal(strata.hasOverrides({ images: true }), false);
    assert.ok(!strata.OVERRIDE_KEYS.includes('images'));
});

// ---------------------------------------------------------------- llama-server: buildLlamaArgs on / off
function llamaArgsFn() {
    const code = ['toFiniteNumber', 'toNonEmptyString', 'buildSupportsFlag', 'buildLlamaArgs'].map((n) => sliceFn(server, n)).join('\n') + '\nreturn buildLlamaArgs;';
    // projectionModel (2026-11-21): buildLlamaArgs asks it whether the Projection switch is on (off here: nothing is added)
    return (flagsByBuild = new Map()) => new Function('S', `with (S) { return (function () { ${code} })(); }`)({ cachedFlagReferenceByBuild: flagsByBuild, getLlamaHost: () => '127.0.0.1', projectionModel: require('../lib/projection'),
        tokenizeCommand: require('../lib/cmdline').tokenizeCommand });
}
const DEV = { mapModelPath: (p) => p, deviceArgs: ['-dev', 'ROCm0'] };
const LLAMA = { modelPath: '/m/Qwen3.8-27B-UD-Q4_K_XL.gguf', build: 'b', ctx: 131072, ngl: 999, fa: true, cacheK: 'q8_0', cacheV: 'q8_0',
    specType: 'draft-mtp,ngram-mod', specDraftNMax: 2, specDraftDevice: 'ROCm0', jinja: true, reasoningPreserve: true, loadMode: 'none' };

test('llama-server buildLlamaArgs: Images off is today\'s command whatever the projector fields hold', () => {
    const build = llamaArgsFn()();
    const today = build(LLAMA, DEV);
    for (const off of [{}, { mmprojEnabled: false, mmprojPath: '/p/mmproj-F16.gguf', mmprojOffload: true }, { mmprojEnabled: false, mmprojPath: '/p/mmproj-F16.gguf', mmprojOffload: false },
        { mmprojEnabled: true, mmprojPath: null }, { mmprojEnabled: true, mmprojPath: '  ' }, { images: true }]) {
        assert.deepEqual(build({ ...LLAMA, ...off }, DEV), today, JSON.stringify(off));
    }
    assert.ok(!today.some((a) => /mmproj/.test(a)));
});

test('llama-server buildLlamaArgs: Images on adds exactly --mmproj PATH (+ --no-mmproj-offload in system RAM), after the template flags', () => {
    const build = llamaArgsFn()();
    const today = build(LLAMA, DEV);
    const at = today.indexOf('--jinja') + 1;
    const ram = build({ ...LLAMA, mmprojEnabled: true, mmprojPath: '/p/mmproj-F16.gguf', mmprojOffload: false }, DEV);
    assert.deepEqual(ram, [...today.slice(0, at), '--mmproj', '/p/mmproj-F16.gguf', '--no-mmproj-offload', ...today.slice(at)]);
    const card = build({ ...LLAMA, mmprojEnabled: true, mmprojPath: '/p/mmproj-F16.gguf', mmprojOffload: true }, DEV);
    assert.deepEqual(card, [...today.slice(0, at), '--mmproj', '/p/mmproj-F16.gguf', ...today.slice(at)], 'on the card: llama.cpp\'s own default, no flag');
    // a build whose --help is known and lacks --mmproj-offload gets no placement flag (it would refuse an unknown option)
    const old = llamaArgsFn()(new Map([['b', [{ flags: '-mm, --mmproj FILE' }]]]));
    assert.deepEqual(old({ ...LLAMA, mmprojEnabled: true, mmprojPath: '/p/mm.gguf' }, DEV), [...today.slice(0, at), '--mmproj', '/p/mm.gguf', ...today.slice(at)]);
});

// ---------------------------------------------------------------- server4.js wiring
test('server4.js resolveLaunchCommand: a Strata config\'s `images` reaches resolveLaunch as the option; launchImages answers per engine', (t) => {
    const f = strataFixture(t, { reader: true, projector: true });
    const calls = [];
    const S = {
        strataModel: { ...strata, resolveLaunch: (b, o, opt) => { calls.push(opt); return strata.resolveLaunch(b, o, { ...opt, outDir: f.out }); } },
        imagesModel: images, strataPlanDevices: () => [], buildSupportsFlag: () => true,
        mayaModel: require('../lib/maya'),   // 2026-11-21: launchImages answers a Maya config itself (lib/maya.js)
        tokenizeCommand: require('../lib/cmdline').tokenizeCommand,
        strataBaseOk: () => null,   // 2026-12-02: the install-base guard (test/launchallow.test.js); this fixture's base is a temp dir
    };
    const code = [sliceFn(server, 'resolveLaunchCommand'), sliceFn(server, 'launchImages'), 'return { resolveLaunchCommand, launchImages };'].join('\n');
    const fns = new Function('S', `with (S) { return (function () { ${code} })(); }`)(S);
    const off = fns.resolveLaunchCommand({ engine: 'strata', strataBase: f.basePath });
    assert.deepEqual([off.command, off.args], [path.join(f.dir, 'queue-serve.sh'), [f.basePath, '--port', '8080']]);
    const on = fns.resolveLaunchCommand({ engine: 'strata', strataBase: f.basePath, images: true });
    assert.deepEqual(on.args, [path.join(f.out, 'strata-iq3_xxs.9.9.9.images.dash.json'), '--port', '8080']);
    assert.deepEqual(calls.map((c) => c.images), [false, true]);
    assert.equal(fns.launchImages({ engine: 'strata', strataBase: f.basePath }).available, true);
    assert.equal(fns.launchImages({ engine: 'strata' }), null);
    assert.equal(fns.launchImages({ modelPath: '/m/x.gguf', mmprojPath: f.mm }).available, true);
    // the two preview endpoints answer with it
    assert.match(server, /signature: topology\.signature, images(?:, projection)? \}/);   // + projection (2026-11-21)
    assert.match(server, /resolveLaunch\(body && body\.base, \(body && body\.overrides\) \|\| \{\}, \{ images: !!body && body\.images === true \}\)/);
});

// ---------------------------------------------------------------- ui/shared/launchimages.js
test('LaunchImages.rowState: hidden where the engine reads no pictures, greyed out with the reason, on/off with the cost', () => {
    assert.equal(LI.rowState(null).visible, false);
    assert.equal(LI.rowState({ supported: false }).visible, false);
    const no = LI.rowState({ engine: 'strata', supported: true, available: false, reason: 'needs the picture reader /x/strata-vision', missing: ['/x/strata-vision'], cost: 'C' }, { wanted: true });
    assert.deepEqual([no.visible, no.enabled, no.checked, no.status, no.tone, no.detail], [true, false, false, 'unavailable', 'warn', 'needs the picture reader /x/strata-vision']);
    assert.equal(no.title, '/x/strata-vision\nC');
    assert.equal(LI.rowState({ engine: 'strata', supported: true, available: false, costLine: 'L' }).costLine, 'L', 'the documented cost shows even while unavailable');
    const llama = { engine: 'llama-server', supported: true, available: true, projector: '/p/mmproj-F16.gguf', bytes: 927607488, cost: 'C' };
    const offRow = LI.rowState(llama, { wanted: false });
    assert.deepEqual([offRow.enabled, offRow.checked, offRow.status, offRow.ramVisible], [true, false, 'off', false]);
    assert.equal(offRow.detail, 'mmproj-F16.gguf (0.93 GB) · projector in system RAM');
    const onRow = LI.rowState(llama, { wanted: true });
    assert.deepEqual([onRow.checked, onRow.status, onRow.tone, onRow.ramVisible], [true, 'on', 'ok', true]);
    // on the card only when the answer says it fits (2026-11-13, test/projfit.test.js); without that it stays in system RAM
    assert.equal(LI.rowState({ ...llama, onCard: { fits: true, title: 'F' } }, { wanted: true, ram: false }).detail, 'mmproj-F16.gguf (0.93 GB) · projector on the card: about 0.93 GB of VRAM');
    assert.equal(LI.rowState(llama, { wanted: true, ram: false }).detail, 'mmproj-F16.gguf (0.93 GB) · projector in system RAM');
    const st = LI.rowState({ engine: 'strata', supported: true, available: true, projector: '/d/mmproj-Qwen3.8-Flash-Next-BF16.gguf', bytes: 907543008, reader: '/s/engine/strata-vision', cost: 'C' }, { wanted: true });
    assert.equal(st.detail, 'mmproj-Qwen3.8-Flash-Next-BF16.gguf (0.91 GB) · CPU picture reader, no VRAM');
    // Strata's box shows while the switch is on, ticked and greyed out: its GPU picture reader is never offered (2026-11-13)
    assert.deepEqual([st.ramVisible, st.ramEnabled, st.ramChecked], [true, false, true]);
    assert.match(st.title, /strata-vision/);
});

test('LaunchImages.forSave / wantsImages: a profile is never saved with Images on; the projector path stays', () => {
    const llama = { modelPath: '/m/x.gguf', mmprojEnabled: true, mmprojPath: '/p/mm.gguf', mmprojOffload: false };
    assert.equal(LI.wantsImages(llama), true);
    assert.deepEqual(LI.forSave(llama), { modelPath: '/m/x.gguf', mmprojEnabled: false, mmprojPath: '/p/mm.gguf', mmprojOffload: false });
    assert.equal(llama.mmprojEnabled, true, 'the input is not changed');
    const st = { engine: 'strata', strataBase: '/s/strata-iq3_xxs.json', maxContext: null, images: true };
    assert.equal(LI.wantsImages(st), true);
    assert.deepEqual(LI.forSave(st), { engine: 'strata', strataBase: '/s/strata-iq3_xxs.json', maxContext: null });
    assert.equal(LI.wantsImages(LI.forSave(st)), false);
    assert.equal(LI.wantsImages({ engine: 'strata' }), false);
    assert.deepEqual(LI.forSave({ engine: 'strata' }), { engine: 'strata' }, 'no mmprojEnabled key is added');
});

// ---------------------------------------------------------------- the page
test('index.html / script.js: the switch is in the Model section, off by default, never restored from a config', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const script = fs.readFileSync(path.join(__dirname, '..', 'script.js'), 'utf8');
    const model = html.slice(html.indexOf('id="hardware-config-section"'), html.indexOf('</section>', html.indexOf('id="hardware-config-section"')));
    assert.match(model, /id="images-row"/);
    assert.match(model, /<input type="checkbox" id="mmproj-toggle"[^>]*disabled>/);
    assert.doesNotMatch(model.match(/<input type="checkbox" id="mmproj-toggle"[^>]*>/)[0], /checked/);
    assert.equal((html.match(/id="mmproj-toggle"/g) || []).length, 1, 'one switch');
    assert.ok(html.indexOf('ui/shared/launchimages.js') < html.indexOf('src="./script.js"'));
    assert.doesNotMatch(script, /mmproj-toggle'\)\.checked = !!config\.mmprojEnabled/, 'a config no longer turns it on');
    assert.match(sliceFn(script, 'applyConfigToUI'), /setImagesOff\(\)/);
    assert.match(sliceFn(script, 'applyStrataProfileToUI'), /setImagesOff\(\)/);
    assert.match(sliceFn(script, 'setEngine'), /setImagesOff\(\)/);
    assert.match(script, /async function saveCurrentConfig\(\)[\s\S]*?LaunchImages\.forSave\(asked\)/);
});

// 2026-12-08 (Kyle: "launch all engines capable of multi-modal ... input with that feature enabled by default ... though
// on [her laptop] it should be disabled by default"): the launcher's switch turns on at the first preview that says the
// launch can read pictures, unless dashboard.config.json says imagesDefault false or the switch was touched; profiles and
// queue items are unchanged (a profile is never saved with it on).
test('images: on by default where the launch can read them, off where the config says imagesDefault false', () => {
    const fs = require('fs'); const path = require('path');
    const src = fs.readFileSync(path.join(__dirname, '..', 'script.js'), 'utf8');
    assert.match(src, /if \(!imagesTouched && info && info\.supported && info\.available && info\.defaultOn !== false && !toggle\.checked\) toggle\.checked = true;/);
    assert.match(src, /if \(id === 'mmproj-toggle'\) imagesTouched = true;/);
    assert.match(src, /function setImagesOff\(\) \{\n    imagesTouched = false;/);
    const srv = fs.readFileSync(path.join(__dirname, '..', 'server4.js'), 'utf8');
    assert.equal((srv.match(/if \(images\) images\.defaultOn = imagesDefaultOn\(\);/g) || []).length, 2, 'llama-server and Strata previews');
    assert.match(srv, /\.imagesDefault !== false; \} catch \{ return true; \}/);
    const LI = require('../ui/shared/launchimages.js');
    assert.equal(LI.forSave({ mmprojEnabled: true, images: true }).mmprojEnabled, false, 'a profile is still saved with it off');
});

// 2026-12-08 (coordinator: "the lab's Simple launcher and lmdash-cli start <profile> should also turn images on by default,
// using a server-side default, whenever the model has a projector and the profile doesn't explicitly say off")
test('a started profile gets Images by default (server4.js withImagesDefault), unless chosen, raw, off, or imagesDefault false', () => {
    const fs = require('fs'); const path = require('path'); const os = require('os');
    const src = fs.readFileSync(path.join(__dirname, '..', 'server4.js'), 'utf8');
    const grab = (name) => { const i = src.indexOf(`function ${name}(`); const j = src.indexOf('\n}\n', i); return src.slice(i, j + 2); };
    assert.match(src, /config = withImagesDefault\(config, body\);/);
    let dflt = true;
    const info = { supported: true, available: true, projector: null };
    const make = new Function('mmprojModel', 'fsSync', 'path', 'launchImages', 'imagesDefaultOn', `${grab('withImagesDefault')}\n${grab('pairedProjector')}\nreturn { withImagesDefault, pairedProjector };`);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imgdef-'));
    fs.writeFileSync(path.join(dir, 'Qwen3.8-27B-UD-Q4_K_XL.gguf'), ''); fs.writeFileSync(path.join(dir, 'qwen3.8-mmproj-F16.gguf'), '');
    const F = make(require('../lib/mmproj.js'), fs, path, (c) => (c.engine === 'strata' || c.mmprojPath ? { ...info, projector: c.mmprojPath || null } : { supported: true, available: false }), () => dflt);
    const prof = { engine: 'llama', modelPath: path.join(dir, 'Qwen3.8-27B-UD-Q4_K_XL.gguf'), mmprojEnabled: false };
    const on = F.withImagesDefault(prof, prof);
    assert.deepEqual([on.mmprojEnabled, path.basename(on.mmprojPath), on.mmprojOffload], [true, 'qwen3.8-mmproj-F16.gguf', false], 'paired, in system RAM');
    assert.equal(F.withImagesDefault(prof, { ...prof, imagesChosen: true }), prof, 'the Advanced launcher\'s own choice');
    assert.equal(F.withImagesDefault({ ...prof, imagesOff: true }, prof).mmprojEnabled, false, 'a profile that says off');
    assert.equal(F.withImagesDefault({ ...prof, rawCommand: 'llama-server -m x' }, prof).mmprojEnabled, false, 'a raw command is what runs');
    assert.equal(F.withImagesDefault({ ...prof, engine: 'kit' }, prof).mmprojEnabled, false);
    assert.equal(F.withImagesDefault({ engine: 'llama', modelPath: path.join(dir, 'other.gguf') }, {}).mmprojEnabled, undefined, 'no projector: as it was');
    assert.equal(F.withImagesDefault({ engine: 'strata', strataBase: '/x.json' }, {}).images, true);
    dflt = false;
    assert.equal(F.withImagesDefault(prof, prof).mmprojEnabled, false, 'imagesDefault false (her laptop)');
    const LI = require('../ui/shared/launchimages.js');
    assert.equal('imagesChosen' in LI.forSave({ imagesChosen: true, mmprojEnabled: true }), false, 'never saved with a profile');
});
