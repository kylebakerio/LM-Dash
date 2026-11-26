// The launcher's Projection switch (2026-11-21, Kyle: "Make sure our launcher allows selecting this projection mode for
// Avalon, strata, etc."). The refusal-direction control vector for Qwen3.8-Flash-Next (lib/projection.js):
//   - Strata: lib/strata.js resolveLaunch with `projection` on writes a <base>-esp.<version> copy with the four engine
//     options, once; the base file is untouched; a second run gives the same bytes; off is the launch it always was;
//   - llama-server: buildLlamaArgs (cut out of server4.js) adds --control-vector-scaled / --control-vector-layer-range /
//     --control-vector-mode project, on a build whose binary (or the library beside it, through a wrapper) has
//     --control-vector-mode only; anything else is refused with the reason, and off adds nothing;
//   - refusals: an engine without --cvec-mode, a stock build, a model the vector was not made for (another architecture,
//     another width, Swift), a vector that is not here, a control vector already in Extra arguments;
//   - row identity: a run with it is its own row (`esp`, "projection on") on both engines, the row the Strata -esp configs
//     have; a stock run keeps its row; 0.2.16's copies are tagged with the install's version, not "terminal";
//   - the queue: a bench profile with it on queues the -esp copy / its own saved command, never a stock recipe;
//   - the row the page shows (ui/shared/launchprojection.js) and the page wiring.
// Every file is a temp fixture (GGUF headers written here). Nothing starts.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const gguf = require('../lib/gguf');
const projection = require('../lib/projection');
const strata = require('../lib/strata');
const recipes = require('../lib/recipes');
const M = require('../plugins/bench/lib/models') /* TRANSITIONAL-BENCH */;
const ID = require('../plugins/bench/lib/configid') /* TRANSITIONAL-BENCH */;
const LP = require('../ui/shared/launchprojection');

const server = fs.readFileSync(path.join(__dirname, '..', 'server4.js'), 'utf8');
const touch = (p, data = 'x') => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data); return p; };
function sliceFn(src, name) {
    let start = src.indexOf(`\nfunction ${name}(`);
    if (start < 0) start = src.indexOf(`\nasync function ${name}(`);
    assert.ok(start >= 0, `the file has function ${name}`);
    let i = src.indexOf('{', src.indexOf(')', start)), depth = 0;
    for (; i < src.length; i++) { if (src[i] === '{') depth++; else if (src[i] === '}' && --depth === 0) break; }
    return src.slice(start + 1, i + 1);
}

// ---------------------------------------------------------------- GGUF fixtures (just enough for lib/gguf.js)
const T = gguf.TYPE;
function ggufBytes(kv, tensors) {
    const parts = [];
    const u32 = (n) => { const x = Buffer.alloc(4); x.writeUInt32LE(n); parts.push(x); };
    const u64 = (n) => { const x = Buffer.alloc(8); x.writeBigUInt64LE(BigInt(n)); parts.push(x); };
    const str = (s) => { const x = Buffer.from(s, 'utf8'); u64(x.length); parts.push(x); };
    u32(gguf.MAGIC); u32(3); u64(tensors.length); u64(kv.length);
    for (const [k, t, v] of kv) { str(k); u32(t); if (t === T.STR) str(v); else u32(v); }
    let off = 0;
    for (const t of tensors) { str(t.name); u32(t.dims.length); for (const d of t.dims) u64(d); u32(0); u64(off); off += t.dims[0] * 4; }
    const head = Buffer.concat(parts);
    return Buffer.concat([head, Buffer.alloc(Math.ceil(head.length / 32) * 32 - head.length), Buffer.alloc(off)]);
}
const modelGguf = (file, { arch = 'qwen4exp', width = 2560, layers = 48, name = 'Qwen3.8-Flash-Next' } = {}) => touch(file, ggufBytes([
    ['general.architecture', T.STR, arch], ['general.name', T.STR, name], [`${arch}.embedding_length`, T.U32, width], [`${arch}.block_count`, T.U32, layers]], []));
const vectorGguf = (file, { hint = 'qwen4exp', width = 2560, layers = 47 } = {}) => touch(file, ggufBytes([
    ['general.architecture', T.STR, 'controlvector'], ['controlvector.model_hint', T.STR, hint], ['controlvector.layer_count', T.U32, layers]],
    Array.from({ length: layers }, (_, i) => ({ name: `direction.${i + 1}`, dims: [width] }))));

function tmpRoot(t, tag) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), `projection-${tag}-`));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    return root;
}
// the vector as dashboard.config.json `projection` names it (lib/projection.js settings)
function withVector(t, root, opts) {
    const vector = vectorGguf(path.join(root, 'cv', 'Qwen3.8-Flash-Next-experimental-speed-projection.gguf'), opts);
    projection.configure({ projection: { vector, scale: 1.0, layers: [4, 44] } });
    t.after(() => projection.configure(undefined));
    return vector;
}

// A Strata install the way ours look: an engine whose binary names the projection's options, queue-serve.sh, a Flash-Next
// GGUF. `terminal`: the 0.2.16 layout (the server and the engine in <install>/terminal, which the config's cwd names).
const ENGINE_TEXT = 'strata --pack --pipeline-windows --resident-budget-gib --control-vector --control-vector-scaled --control-vector-layer-range --cvec-mode --cvec-dir';
function strataFixture(t, root, { engine = ENGINE_TEXT, terminal = false, model = {}, name = 'strata-iq3_xxs-262k-int8-2xtx-pw2-kcopy-rb16', extraArgs = [], sampling = { temperature: 1.0, top_p: 0.95, top_k: 20 } } = {}) {
    const dir = path.join(root, 'Strata-9.9.9');
    const run = terminal ? path.join(dir, 'terminal') : dir;
    const exe = touch(path.join(run, 'engine', 'strata'), engine);
    touch(path.join(dir, 'queue-serve.sh'), '#!/bin/sh\n');
    const native = modelGguf(path.join(root, 'models', 'IQ3_XXS', 'Qwen3.8-Flash-Next-GSQ-RCO-IQ3_XXS-00001-of-00002.gguf'), model);
    touch(path.join(root, 'models', 'IQ3_XXS', 'Qwen3.8-Flash-Next-GSQ-RCO-IQ3_XXS-00002-of-00002.gguf'));
    const cfg = {
        exe, args: ['--pack', path.join(root, 'packs', 'iq3_xxs'), '--native', native, '--spec', '4', '--spec-min-p', '0.5', '--max-context', '262144', '--kv', 'int8', ...extraArgs],
        cwd: run, model_name: 'qwen3.8-flash-next-iq3_xxs', log: path.join(dir, `${name}.log`), port: 8080, backend: 'hip', sampling, gpu: [0, 1], layer_split: 'auto',
    };
    const basePath = path.join(dir, `${name}.json`);
    fs.writeFileSync(basePath, JSON.stringify(cfg, null, 2));
    return { dir, exe, native, basePath, cfg, out: path.join(root, 'derived') };
}
const PROJ_ARGS = (vector) => ['--control-vector-scaled', `${vector}:1.0`, '--control-vector-layer-range', '4', '44', '--cvec-mode', 'project', '--cvec-dir', 'per-layer'];
const count = (list, x) => list.filter((y) => y === x).length;

// ---------------------------------------------------------------- Strata: the merge
const ESP_COPY = /^strata-iq3_xxs-262k-int8-2xtx-pw2-kcopy-rb16-esp\.9\.9\.9\.(\d+)\.dash\.json$/;
test('Strata projection on: a <base>-esp copy with the four options once, the base file untouched, the same bytes twice', (t) => {
    const root = tmpRoot(t, 'strata');
    const vector = withVector(t, root);
    const f = strataFixture(t, root);
    const baseBytes = fs.readFileSync(f.basePath);
    const on = strata.resolveLaunch(f.basePath, { projection: true }, { outDir: f.out });
    const copy = on.path;
    assert.equal(path.dirname(copy), f.out);
    assert.match(path.basename(copy), ESP_COPY, '<base>-esp.<install version>.<content>.dash.json');
    assert.equal(on.command, `${path.join(f.dir, 'queue-serve.sh')} ${copy} --port 8080`);
    const written = JSON.parse(fs.readFileSync(copy, 'utf8'));
    assert.deepEqual(written.args, [...f.cfg.args, ...PROJ_ARGS(vector)], 'the base args, then the projection, nothing else');
    for (const flag of ['--control-vector-scaled', '--control-vector-layer-range', '--cvec-mode', '--cvec-dir']) assert.equal(count(written.args, flag), 1, flag);
    assert.equal(written.log, copy.replace(/\.dash\.json$/, '.dash.log'));
    assert.deepEqual({ ...written, args: f.cfg.args, log: f.cfg.log }, f.cfg, 'every other field as the base has it');
    assert.ok(baseBytes.equals(fs.readFileSync(f.basePath)), 'the base file is not touched');
    const first = fs.readFileSync(copy);
    assert.equal(strata.resolveLaunch(f.basePath, { projection: 'on' }, { outDir: f.out }).path, copy, 'the same settings: the same file');
    assert.ok(first.equals(fs.readFileSync(copy)), 'a second launch writes the same bytes');
    // applying it to its own output changes nothing (no second vector)
    assert.deepEqual(projection.withStrataProjection(written, projection.settings()).args, written.args);
    // with other overrides: one copy holding both -- a file of its own, so the first copy (which a queue item may name, and
    // read only when it starts) is never rewritten by a later preview with other settings; both are the same -esp row
    const both = strata.resolveLaunch(f.basePath, { projection: true, maxContext: 131072, temperature: 0.6 }, { outDir: f.out });
    assert.match(path.basename(both.path), ESP_COPY);
    assert.notEqual(both.path, copy);
    assert.ok(first.equals(fs.readFileSync(copy)), 'the first copy is untouched');
    assert.equal(both.config.args[both.config.args.indexOf('--max-context') + 1], '131072');
    assert.equal(both.config.sampling.temperature, 0.6);
    assert.equal(count(both.config.args, '--cvec-mode'), 1);
    assert.equal(M.strataLaunchName(both.command), 'strata-iq3_xxs-262k-int8-2xtx-pw2-kcopy-rb16-esp');
    assert.equal(M.strataLaunchName(on.command), M.strataLaunchName(both.command), 'the content number is dropped with the version: one row');
    assert.equal(on.projection.available, true);
});

test('Strata projection off: exactly the launch made before (no key, false, "off", blank)', (t) => {
    const root = tmpRoot(t, 'strata-off');
    withVector(t, root);
    const f = strataFixture(t, root);
    const plain = strata.resolveLaunch(f.basePath, {}, { outDir: f.out });
    assert.deepEqual([plain.path, plain.command], [f.basePath, `${path.join(f.dir, 'queue-serve.sh')} ${f.basePath} --port 8080`]);
    for (const off of [{ projection: false }, { projection: 'off' }, { projection: '' }, { projection: null }]) {
        const r = strata.resolveLaunch(f.basePath, off, { outDir: f.out });
        assert.deepEqual([r.path, r.command, r.projection], [plain.path, plain.command, undefined], JSON.stringify(off));
    }
    // with another override: the ordinary copy, the same bytes with or without projection: false
    const tweak = strata.resolveLaunch(f.basePath, { maxContext: 131072 }, { outDir: f.out });
    const tweakBytes = fs.readFileSync(tweak.path);
    const tweakOff = strata.resolveLaunch(f.basePath, { maxContext: 131072, projection: false }, { outDir: f.out });
    assert.equal(tweakOff.path, tweak.path);
    assert.equal(path.basename(tweak.path), 'strata-iq3_xxs-262k-int8-2xtx-pw2-kcopy-rb16.9.9.9.dash.json');
    assert.ok(tweakBytes.equals(fs.readFileSync(tweakOff.path)));
    assert.ok(!tweak.config.args.some((a) => /cvec|control-vector/.test(a)));
    assert.match(strata.overrideProblems({ projection: 'maybe' }).join(), /projection is on or off/);
});

test('Strata: a base that sets the projection itself launches as it is; a request default that turns it off is taken out', (t) => {
    const root = tmpRoot(t, 'strata-base');
    const vector = withVector(t, root);
    const esp = strataFixture(t, root, { name: 'strata-iq3_xxs-esp', extraArgs: PROJ_ARGS('/elsewhere/Qwen3.8-Flash-Next-experimental-speed-projection.gguf') });
    assert.equal(strata.describe(esp.cfg).projection, 'on');
    const r = strata.resolveLaunch(esp.basePath, { projection: true }, { outDir: esp.out });
    assert.equal(r.path, esp.basePath, 'nothing to add: the base file itself');
    assert.equal(r.projection.baseOn, true);
    const root2 = tmpRoot(t, 'strata-off-default');
    projection.configure({ projection: { vector } });
    const f = strataFixture(t, root2, { sampling: { temperature: 1.0, top_p: 0.95, top_k: 20, experimental_speed_projection: false } });
    assert.equal(strata.describe(f.cfg).projection, 'off');
    const on = strata.resolveLaunch(f.basePath, { projection: true }, { outDir: f.out });
    assert.deepEqual(on.config.sampling, { temperature: 1.0, top_p: 0.95, top_k: 20 }, 'a config default of "off for every request" would make it a stock run');
});

test('Strata refusals: an engine without --cvec-mode, an add-mode vector in the base, a vector not here, a model it was not made for', (t) => {
    const root = tmpRoot(t, 'strata-refuse');
    withVector(t, root);
    const old = strataFixture(t, root, { engine: 'strata --pack --pipeline-windows' });
    assert.throws(() => strata.resolveLaunch(old.basePath, { projection: true }, { outDir: old.out }), /Projection for strata-iq3_xxs-262k-int8-2xtx-pw2-kcopy-rb16\.json: .*has no --cvec-mode/);
    assert.equal(strata.resolveLaunch(old.basePath, {}, { outDir: old.out }).path, old.basePath, 'off: that engine launches as before');
    assert.equal(strata.projectionSupport(old.basePath).supported, false);
    const add = strataFixture(t, tmpRoot(t, 'strata-add'), { extraArgs: ['--control-vector', '/v/other.gguf'] });
    assert.throws(() => strata.resolveLaunch(add.basePath, { projection: true }, { outDir: add.out }), /already loads a control vector in add mode/);
    const r3 = tmpRoot(t, 'strata-27b');
    const wide = strataFixture(t, r3, { model: { arch: 'qwen35', width: 5120, layers: 64, name: 'Qwen3.8-27B' } });
    assert.throws(() => strata.resolveLaunch(wide.basePath, { projection: true }, { outDir: wide.out }), /the vector is for qwen4exp models \(Qwen3\.8-Flash-Next\); .* is qwen35/);
    const r4 = tmpRoot(t, 'strata-width');
    const narrow = strataFixture(t, r4, { model: { width: 2048 } });
    assert.throws(() => strata.resolveLaunch(narrow.basePath, { projection: true }, { outDir: narrow.out }), /the vector is 2560 wide; .* is 2048 wide/);
    const r5 = tmpRoot(t, 'strata-swift');
    const swift = strataFixture(t, r5, { model: { name: 'Swift-Qwen3.8-Flash-Next 1.5' } });
    assert.throws(() => strata.resolveLaunch(swift.basePath, { projection: true }, { outDir: swift.out }), /not Swift 1\.5/);
    projection.configure({ projection: { vector: path.join(root, 'gone', 'v.gguf') } });
    const r6 = tmpRoot(t, 'strata-novec');
    const nov = strataFixture(t, r6);
    assert.throws(() => strata.resolveLaunch(nov.basePath, { projection: true }, { outDir: nov.out }), /v\.gguf is not on this machine/);
    projection.configure({ projection: {} });
    assert.throws(() => strata.resolveLaunch(nov.basePath, { projection: true }, { outDir: nov.out }), /no projection vector is configured/);
});

test('Strata 0.2.16 layout (cwd <install>/terminal): copies carry the install\'s version, not "terminal"', (t) => {
    const root = tmpRoot(t, 'strata-0216');
    withVector(t, root);
    const f = strataFixture(t, root, { terminal: true });
    assert.equal(strata.versionOf(f.cfg.cwd), null, 'terminal/ has no version of its own');
    const tweak = strata.resolveLaunch(f.basePath, { maxContext: 131072 }, { outDir: f.out });
    assert.equal(path.basename(tweak.path), 'strata-iq3_xxs-262k-int8-2xtx-pw2-kcopy-rb16.9.9.9.dash.json');
    const on = strata.resolveLaunch(f.basePath, { projection: true }, { outDir: f.out });
    assert.match(path.basename(on.path), ESP_COPY);
    // the row reader keeps the name and drops only the version (and the content number)
    assert.equal(M.strataLaunchName(tweak.command), 'strata-iq3_xxs-262k-int8-2xtx-pw2-kcopy-rb16');
    assert.equal(M.strataLaunchName(on.command), 'strata-iq3_xxs-262k-int8-2xtx-pw2-kcopy-rb16-esp');
});

test('Strata projection + images: one copy with both, under the -esp name', (t) => {
    const root = tmpRoot(t, 'strata-images');
    const vector = withVector(t, root);
    const f = strataFixture(t, root, { engine: `${ENGINE_TEXT} --vision` });
    touch(path.join(f.dir, 'serve', 'server.py'), 'class Vision:\n');
    touch(path.join(f.dir, 'engine', 'strata-vision'));
    touch(path.join(path.dirname(f.native), 'mmproj-Qwen3.8-Flash-Next-BF16.gguf'), 'p'.repeat(100));
    const r = strata.resolveLaunch(f.basePath, { projection: true }, { outDir: f.out, images: true });
    assert.equal(path.basename(r.path), 'strata-iq3_xxs-262k-int8-2xtx-pw2-kcopy-rb16-esp.9.9.9.images.dash.json');
    assert.equal(count(r.config.args, '--vision'), 1);
    assert.deepEqual(r.config.args.slice(-PROJ_ARGS(vector).length - 1, -1), PROJ_ARGS(vector));
});

// ---------------------------------------------------------------- llama-server: the build, the model, the command
// A build: bin/llama-server (a stub binary) + bin/libllama-common.so.0.8.0 (where a shared build keeps the option texts).
function llamaBuildDir(root, name, { patched }) {
    const bin = path.join(root, name, 'build', 'bin');
    touch(path.join(bin, 'llama-server'), Buffer.from('\x7fELF stub'));
    touch(path.join(bin, 'libllama-common.so.0.8.0'), `--control-vector --control-vector-scaled --control-vector-layer-range${patched ? ' --control-vector-mode' : ''}`);
    fs.symlinkSync('libllama-common.so.0.8.0', path.join(bin, 'libllama-common.so.0'));
    return path.join(bin, 'llama-server');
}
function wrapperFixture(root, id, target) {
    const p = touch(path.join(root, 'wrap', id, 'llama-server'), `#!/bin/bash\n# exec /not/this/one "$@"\nexport HIP_VISIBLE_DEVICES=0\nexec ${target} "$@"\n`);
    fs.chmodSync(p, 0o755);
    return p;
}
function serverFns(builds) {
    const code = ['toFiniteNumber', 'toNonEmptyString', 'buildSupportsFlag', 'buildLlamaArgs', 'launchProjection', 'launchProjectionArgs']
        .map((n) => sliceFn(server, n)).join('\n') + '\nreturn { buildLlamaArgs, launchProjection };';
    const S = { cachedFlagReferenceByBuild: new Map(), getLlamaHost: () => '127.0.0.1', projectionModel: projection, strataModel: strata,
        getLlamaServerBuilds: () => builds, getLlamaServerBinary: (id) => (builds.find((b) => b.id === id) || builds[0]).path,
        tokenizeCommand: require('../lib/cmdline').tokenizeCommand };
    return new Function('S', `with (S) { return (function () { ${code} })(); }`)(S);
}
const DEV = { mapModelPath: (p) => p, deviceArgs: ['-dev', 'ROCm0'] };
function llamaSetup(t, tag) {
    const root = tmpRoot(t, tag);
    const vector = withVector(t, root);
    const patched = llamaBuildDir(root, 'avalon-cvec', { patched: true });
    const stock = llamaBuildDir(root, 'avalon-stock', { patched: false });
    const builds = [
        { id: 'stock', path: stock },
        { id: 'patched-wrap', path: wrapperFixture(root, 'patched-wrap', patched), projectionNote: 'GPU validation pending' },
        { id: 'stock-wrap', path: wrapperFixture(root, 'stock-wrap', stock) },
    ];
    const fn = modelGguf(path.join(root, 'models', 'Qwen3.8-Flash-Next-Avalon-IQ3KS-00001-of-00033.gguf'));
    const q27 = modelGguf(path.join(root, 'models', 'Qwen3.8-27B-UD-Q4_K_XL.gguf'), { arch: 'qwen35', width: 5120, layers: 64, name: 'Qwen3.8-27B' });
    const cfg = { modelPath: fn, build: 'patched-wrap', ctx: 262144, ngl: -1, fa: true, cacheK: 'q8_0', cacheV: 'q8_0', specType: 'draft-mtp', specDraftNMax: 2,
        specDraftModel: '/m/mtp.gguf', jinja: true, temp: 1, topK: 20, topP: 0.95, minP: 0, argString: '-b 9536 -ub 9536 -ubd 256 -ctkd q8_0 -ctvd q8_0' };
    return { root, vector, patched, stock, builds, fn, q27, cfg, fns: serverFns(builds) };
}
const LLAMA_FLAGS = (vector) => ['--control-vector-scaled', `${vector}:1.0`, '--control-vector-layer-range', '4', '44', '--control-vector-mode', 'project'];

test('binaryKnows: the option in the binary or the common library beside it, through a wrapper\'s exec line', (t) => {
    const s = llamaSetup(t, 'knows');
    const viaWrap = projection.binaryKnows(s.builds[1].path);
    assert.deepEqual([viaWrap.knows, viaWrap.binary, viaWrap.wrapper], [true, s.patched, s.builds[1].path], 'the exec line, not the commented one');
    assert.equal(projection.binaryKnows(s.patched).knows, true);
    assert.equal(projection.binaryKnows(s.stock).knows, false);
    assert.equal(projection.binaryKnows(s.builds[2].path).knows, false);
    assert.equal(projection.binaryKnows(path.join(s.root, 'nope', 'llama-server')).knows, null, 'unreadable: nothing assumed');
    const static_ = touch(path.join(s.root, 'static', 'llama-server'), 'ELF ... --control-vector-mode ...');
    assert.equal(projection.binaryKnows(static_).knows, true, 'a static build carries the text itself');
});

test('llama-server buildLlamaArgs: projection on adds exactly the three options on a patched build; off is today\'s command', (t) => {
    const s = llamaSetup(t, 'llama-on');
    const build = (c) => s.fns.buildLlamaArgs(c, DEV);
    const today = build(s.cfg);
    for (const off of [{}, { projection: false }, { projection: 'off' }, { projection: null }, { projection: '' }]) {
        assert.deepEqual(build({ ...s.cfg, ...off }), today, JSON.stringify(off));
    }
    assert.ok(!today.some((a) => /control-vector/.test(a)));
    const on = build({ ...s.cfg, projection: true });
    const at = today.indexOf('-b');   // before Extra arguments and the -lm/-lv tail, after the template flags
    assert.deepEqual(on, [...today.slice(0, at), ...LLAMA_FLAGS(s.vector), ...today.slice(at)]);
    for (const flag of ['--control-vector-scaled', '--control-vector-layer-range', '--control-vector-mode']) assert.equal(count(on, flag), 1, flag);
    assert.deepEqual(build({ ...s.cfg, projection: 'on' }), on);
    const info = s.fns.launchProjection({ ...s.cfg, projection: true });
    assert.deepEqual([info.supported, info.available, info.wanted, info.note, info.model.arch, info.model.nEmbd], [true, true, true, 'GPU validation pending', 'qwen4exp', 2560]);
});

test('llama-server refusals: stock builds (bare and wrapped), another model, a vector already in Extra arguments, no vector', (t) => {
    const s = llamaSetup(t, 'llama-refuse');
    const build = (c) => s.fns.buildLlamaArgs(c, DEV);
    for (const id of ['stock', 'stock-wrap']) {
        assert.throws(() => build({ ...s.cfg, build: id, projection: true }), /Projection: this build \(.+\) has no --control-vector-mode: stock llama\.cpp cannot project, and stock Avalon ignores --control-vector on Flash-Next/, id);
        assert.equal(s.fns.launchProjection({ ...s.cfg, build: id }).supported, false, id);
        assert.doesNotThrow(() => build({ ...s.cfg, build: id }), `${id} with it off launches as before`);
    }
    assert.throws(() => build({ ...s.cfg, modelPath: s.q27, projection: true }), /the vector is for qwen4exp models \(Qwen3\.8-Flash-Next\); Qwen3\.8-27B-UD-Q4_K_XL\.gguf is qwen35/);
    assert.throws(() => build({ ...s.cfg, argString: '--control-vector-scaled /x.gguf:0.5', projection: true }), /Extra arguments already set a control vector/);
    assert.throws(() => build({ ...s.cfg, modelPath: path.join(s.root, 'models', 'gone.gguf'), projection: true }), /gone\.gguf is not on this machine/);
    projection.configure({ projection: {} });
    assert.throws(() => build({ ...s.cfg, projection: true }), /no projection vector is configured/);
});

test('rawLaunchProblem: a control vector where it does nothing is refused; elsewhere left alone', (t) => {
    const s = llamaSetup(t, 'raw');
    const args = (model, extra) => ['-m', model, '-c', '8192', ...extra];
    const P = (cmd, a) => projection.rawLaunchProblem(cmd, a);
    assert.match(P(s.builds[2].path, args(s.fn, ['--control-vector-scaled', '/v.gguf:1.0'])), /ignores --control-vector on Qwen3\.8-Flash-Next \(qwen4exp\) without a word/);
    assert.match(P(s.stock, args(s.q27, ['--control-vector-mode', 'project'])), /has no --control-vector-mode; it would stop at start/);
    assert.equal(P(s.stock, args(s.q27, ['--control-vector', '/v.gguf'])), '', 'llama.cpp\'s own control vector on another model is fine');
    assert.equal(P(s.builds[1].path, args(s.fn, LLAMA_FLAGS(s.vector))), '', 'the patched build');
    assert.equal(P(s.stock, args(s.fn, [])), '', 'no control vector');
    // /api/start asks it for every non-Strata launch
    assert.match(server, /const cvecProblem = projectionModel\.rawLaunchProblem\(command, args\);/);
});

// ---------------------------------------------------------------- row identity
test('row identity, llama-server: projection on is its own row (esp, "projection on"); any other control vector too; stock keeps its row', () => {
    const base = { key: 'local:qwen3.8-flash-next-avalon:iq3ks', display: 'Qwen3.8-Flash-Next-Avalon IQ3KS', provider: 'local' };
    const run = (cmd) => ({ config: { runner: 'opencode' }, server: { launch_command: cmd } });
    const lc = '/b/llama-server -m /m/Qwen3.8-Flash-Next-Avalon-IQ3KS-00001-of-00033.gguf -c 262144';
    assert.equal(M.withLocalVariant(base, run(lc)).key, base.key);
    const on = M.withLocalVariant(base, run(`${lc} ${LLAMA_FLAGS('/v/x.gguf').join(' ')}`));
    assert.deepEqual([on.key, on.display], [`${base.key}~esp`, 'Qwen3.8-Flash-Next-Avalon IQ3KS (projection on)']);
    assert.equal(M.withLocalVariant(base, run(`${lc} --control-vector-mode=project --control-vector /v/x.gguf`)).key, `${base.key}~esp`);
    assert.equal(M.withLocalVariant(base, run(`${lc} --control-vector-scaled /v/x.gguf:0.8`)).key, `${base.key}~cvec`, 'an add-mode vector is not stock either');
    assert.equal(M.withLocalVariant(base, run(`${lc} --reasoning off ${LLAMA_FLAGS('/v/x.gguf').join(' ')}`)).key, `${base.key}~nothink~esp`);
    assert.equal(M.controlVectorVariant(`${lc} --control-vector-mode project`), null, 'a mode without a vector loads nothing');
});

test('row identity, llama-server: the queue\'s schedule key and row split (lib/configid.js)', () => {
    M.configure({ queueLaunch: new Map(), weightsRegistry: { paths: {} } });
    try {
        const launch = '/b/llama-server -m /m/Qwen3.8-27B-UD-Q4_K_XL.gguf -c 131072 -ngl 999 -fa on --jinja -dev ROCm0';
        const spec = (l) => ({ dir: 'b', config: { runner: 'opencode', model: 'llama-local/x', prompt_level: 'L2', harness_mode: 'agentic', timeout_s: 7200 }, launch: l, env: {} });
        const stock = ID.identityOfSpec(spec(launch));
        const on = ID.identityOfSpec(spec(`${launch} ${LLAMA_FLAGS('/v/x.gguf').join(' ')}`));
        assert.equal(on.rowKey, `${stock.rowKey}~esp`);
        assert.notEqual(on.key, stock.key, 'a stock run of a task does not count as the projection config\'s run, nor the other way');
    } finally { M.configure({}); }
});

test('row identity, Strata: the -esp copy is the -esp row (the one the queue\'s -esp configs have); a plain copy is stock', (t) => {
    const root = tmpRoot(t, 'strata-id');
    withVector(t, root);
    const f = strataFixture(t, root);
    const on = strata.resolveLaunch(f.basePath, { projection: true }, { outDir: f.out });
    const tweak = strata.resolveLaunch(f.basePath, { maxContext: 131072 }, { outDir: f.out });
    const run = { config: { runner: 'opencode' }, server: { model_path: f.native, build_info: 'Strata 0.1.62' } };
    assert.deepEqual(M.strataVariant(run, on.command), { keys: ['esp'], bits: ['projection on'] });
    assert.equal(M.strataVariant(run, tweak.command), null, 'speed-only name parts and the version: the stock row');
    // the same tokens as the queue's own -esp config of that name
    const espCfg = `${path.join(f.dir, 'queue-serve.sh')} ${path.join(f.dir, 'strata-iq3_xxs-262k-int8-2xtx-pw2-kcopy-rb16-esp.json')}`;
    assert.deepEqual(M.strataVariant(run, espCfg), M.strataVariant(run, on.command));
    M.configure({ queueLaunch: new Map(), weightsRegistry: { paths: {} } });
    try {
        const spec = (l) => ({ dir: 'b', config: { runner: 'opencode', model: 'llama-local/local-258k', prompt_level: 'L2', harness_mode: 'agentic', timeout_s: 7200 }, launch: l, env: {} });
        const a = ID.identityOfSpec(spec(on.command)), b = ID.identityOfSpec(spec(tweak.command)), c = ID.identityOfSpec(spec(`${path.join(f.dir, 'queue-serve.sh')} ${f.basePath}`));
        assert.equal(a.rowKey, `${c.rowKey}~esp`);
        assert.equal(b.rowKey, c.rowKey);
        assert.notEqual(a.key, c.key);
    } finally { M.configure({}); }
});

// ---------------------------------------------------------------- the queue
test('queue presets: a bench profile with projection queues the -esp copy / its own saved command; off is unchanged', (t) => {
    const { createQueue } = require('../plugins/bench/lib/queue') /* TRANSITIONAL-BENCH */;
    const root = tmpRoot(t, 'queue');
    const vector = withVector(t, root);
    const f = strataFixture(t, root);
    // lib/queue.js resolves without an outDir: the copy lands in the dashboard's own derived folder -- removed after. Its
    // name comes from its settings, the same wherever it is written.
    const profileCfg = { engine: 'strata', strataBase: f.basePath, temp: 1, topK: 20, topP: 0.95, projection: true };
    const derived = path.join(strata.DERIVED_DIR, path.basename(strata.resolveLaunch(f.basePath, profileCfg, { outDir: path.join(root, 'probe') }).path));
    assert.match(path.basename(derived), ESP_COPY);
    t.after(() => { for (const p of [derived]) fs.rmSync(p, { force: true }); });
    const flags = LLAMA_FLAGS(vector).join(' ');
    const raw = `/b/llama-server -m /m/Qwen3.8-27B-UD-Q4_K_XL.gguf -c 131072 -ngl 999 --host 127.0.0.1 --port 8080 -fa on --jinja -dev ROCm0`;
    const llama = { modelPath: '/m/Qwen3.8-27B-UD-Q4_K_XL.gguf', build: 'b', ctx: 131072, ngl: 999, fa: true, jinja: true, devices: [{ id: 'ROCm0', share: 100 }], rawCommand: raw };
    const presetsWith = (strataExtra, llamaExtra) => {
        const p = path.join(root, `profiles-${Math.random().toString(36).slice(2)}.json`);
        fs.writeFileSync(p, JSON.stringify({ version: 1, profiles: {
            'bench · Strata Flash-Next IQ3_XXS': { config: { engine: 'strata', strataBase: f.basePath, temp: 1, topK: 20, topP: 0.95, ...strataExtra } },
            'bench · raw': { config: { ...llama, ...llamaExtra } },
        } }));
        const q = createQueue({ dbPath: path.join(root, 'q.sqlite'), envFiles: [], profilesPath: p, configFile: path.join(root, 'none.json') });
        return Object.fromEntries(q.presets({ models: [] }).presets.filter((x) => x.source === 'profiles.json').map((x) => [x.id, x]));
    };
    const plain = presetsWith({}, {});
    assert.equal(plain['profile:bench · Strata Flash-Next IQ3_XXS'].launch_cmd, `${path.join(f.dir, 'queue-serve.sh')} ${f.basePath} --port 8080`);
    const off = presetsWith({ projection: false }, { projection: false });
    assert.deepEqual(Object.values(off).map((x) => x.launch_cmd), Object.values(plain).map((x) => x.launch_cmd));
    const on = presetsWith({ projection: true }, { projection: true, rawCommand: `${raw} ${flags}` });
    assert.equal(on['profile:bench · Strata Flash-Next IQ3_XXS'].launch_cmd, `${path.join(f.dir, 'queue-serve.sh')} ${derived} --port 8080`);
    assert.match(on['profile:bench · raw'].launch_cmd, /--control-vector-mode project/);
    const stale = presetsWith({}, { projection: true });
    assert.equal(stale['profile:bench · raw'].launch_cmd, '', 'a saved command without the flags is not queued as a stock run');
    assert.match(stale['profile:bench · raw'].note, /projection is on but the saved launch command has no/);
});

test('recipes.launchFor: a projection profile is never one of the scored stock recipes', () => {
    const c = { build: 'stock', specType: 'draft-mtp', specDraftNMax: 2, fa: true, jinja: true, ngl: 999, cacheK: 'q8_0', cacheV: 'q8_0', ctx: 131072,
        modelPath: '/m/x.gguf', devices: [{ id: 'ROCm0', share: 100 }], specDraftDevice: 'ROCm0' };
    const ctx = { stockBuild: 'stock' };
    assert.equal(recipes.launchFor(c, ctx).recipe, 'single-card');
    const withFlags = { ...c, projection: true, rawCommand: `/b/llama-server -m /m/x.gguf -c 131072 --port 8080 ${LLAMA_FLAGS('/v/x.gguf').join(' ')}` };
    assert.deepEqual(recipes.launchFor(withFlags, ctx), { recipe: 'raw', warning: null, launchCmd: `/b/llama-server -m /m/x.gguf -c 131072 ${LLAMA_FLAGS('/v/x.gguf').join(' ')}` });
    assert.equal(recipes.launchFor({ ...c, projection: true }, ctx).launchCmd, '');
});

// ---------------------------------------------------------------- the row and the page
test('launchprojection rowState: hidden, unavailable with the reason, on where it cannot be (clickable), on in the base, available', () => {
    assert.equal(LP.rowState(null).visible, false);
    const no = LP.rowState({ supported: false, available: false, reason: 'this build (x) has no --control-vector-mode' });
    assert.deepEqual([no.visible, no.enabled, no.checked, no.status, no.tone, no.detail], [true, false, false, 'unavailable', 'warn', 'this build (x) has no --control-vector-mode']);
    const stuck = LP.rowState({ supported: false, available: false, reason: 'r' }, { wanted: true });
    assert.deepEqual([stuck.enabled, stuck.checked, stuck.status], [true, true, 'on: this launch is refused'], 'still clickable, to turn it off');
    const baseOn = LP.rowState({ supported: true, available: true, baseOn: true, vector: '/v/a.gguf', scale: 1, first: 4, last: 44, row: 'projection on' });
    assert.deepEqual([baseOn.enabled, baseOn.checked, baseOn.status], [false, true, 'on in the base config']);
    const ok = LP.rowState({ supported: true, available: true, vector: '/v/a.gguf', scale: 1, first: 4, last: 44, row: 'projection on', note: 'GPU validation pending' }, { wanted: true });
    assert.deepEqual([ok.enabled, ok.checked, ok.status, ok.tone], [true, true, 'on', 'ok']);
    assert.equal(ok.detail, 'a.gguf · scale 1.0 · layers 4..44 · GPU validation pending');
    assert.match(ok.rowLine, /its own row \("projection on"\)/);
    assert.deepEqual([true, 'on', 1, 'yes', false, 'off', null, undefined].map((v) => LP.wantsProjection({ projection: v })), [true, true, true, true, false, false, false, false]);
});

test('the page: the Projection row in the Model section, its script before script.js; saved with a profile, restored on load', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const js = fs.readFileSync(path.join(__dirname, '..', 'script.js'), 'utf8');
    assert.equal((html.match(/id="projection-toggle"/g) || []).length, 1);
    assert.ok(html.indexOf('id="projection-row"') > html.indexOf('id="images-row"'));
    assert.ok(html.indexOf('ui/shared/launchprojection.js') < html.indexOf('src="./script.js"'));
    // sent only when on, for both engines; restored from both config loads; the Images save path keeps it
    assert.equal((js.match(/\.\.\.\(projectionAsk \? \{ projection: true \} : \{\}\)/g) || []).length, 2);
    assert.equal((js.match(/setProjectionAsk\(window\.LaunchProjection \? window\.LaunchProjection\.wantsProjection\(config\) : false\)/g) || []).length, 2);
    assert.match(js, /renderProjectionRow\(data\.projection \|\| null\)/);
    const LI = require('../ui/shared/launchimages');
    assert.equal(LI.forSave({ projection: true, images: true }).projection, true);
    // the two preview endpoints answer with it
    assert.match(server, /signature: topology\.signature, images, projection \}/);
    assert.match(server, /changed: r\.path !== body\.base, maxContext: r\.maxContext, images, projection \}/);
});
