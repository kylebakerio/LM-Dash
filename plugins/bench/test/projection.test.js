// The launcher's Projection switch, the bench plugin's half (2026-11-21, Kyle: "Make sure our launcher allows selecting
// this projection mode for Avalon, strata, etc."; split from test/projection.test.js 2026-11-26, which keeps the launch
// itself: lib/projection.js, lib/strata.js, buildLlamaArgs, the refusals and the page row):
//   - row identity: a run with it is its own row (`esp`, "projection on") on both engines, the row the Strata -esp configs
//     have; a stock run keeps its row; the copies' content number and 0.2.16's install version are not row parts;
//   - the queue: a bench profile with it on queues the -esp copy / its own saved command, never a stock recipe.
// Every file is a temp fixture (GGUF headers written here). Nothing starts.
'use strict';
const test = require('node:test');
const { need } = require('./dash');   // the LL-Dash checkout under test
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const gguf = need('lib/gguf');
const projection = need('lib/projection');
const strata = need('lib/strata');
const M = require('../lib/models');
const ID = require('../lib/configid');
const touch = (p, data = 'x') => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data); return p; };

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

// ---------------------------------------------------------------- Strata: the merge
const ESP_COPY = /^strata-iq3_xxs-262k-int8-2xtx-pw2-kcopy-rb16-esp\.9\.9\.9\.(\d+)\.dash\.json$/;
const LLAMA_FLAGS = (vector) => ['--control-vector-scaled', `${vector}:1.0`, '--control-vector-layer-range', '4', '44', '--control-vector-mode', 'project'];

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

// The row names of test/projection.test.js's Strata copies (split from its "Strata projection on" and "Strata 0.2.16
// layout" tests, 2026-11-26): the core writes the copies, this plugin reads their rows.
test('row identity, Strata: a projection copy, alone or with other settings, is one -esp row (the content number is dropped with the version)', (t) => {
    const root = tmpRoot(t, 'strata');
    withVector(t, root);
    const f = strataFixture(t, root);
    const on = strata.resolveLaunch(f.basePath, { projection: true }, { outDir: f.out });
    const both = strata.resolveLaunch(f.basePath, { projection: true, maxContext: 131072, temperature: 0.6 }, { outDir: f.out });
    assert.equal(M.strataLaunchName(both.command), 'strata-iq3_xxs-262k-int8-2xtx-pw2-kcopy-rb16-esp');
    assert.equal(M.strataLaunchName(on.command), M.strataLaunchName(both.command), 'one row');
});

test('row identity, Strata 0.2.16 layout (cwd <install>/terminal): the row reader keeps the name and drops only the version', (t) => {
    const root = tmpRoot(t, 'strata-0216');
    withVector(t, root);
    const f = strataFixture(t, root, { terminal: true });
    const tweak = strata.resolveLaunch(f.basePath, { maxContext: 131072 }, { outDir: f.out });
    const on = strata.resolveLaunch(f.basePath, { projection: true }, { outDir: f.out });
    assert.equal(M.strataLaunchName(tweak.command), 'strata-iq3_xxs-262k-int8-2xtx-pw2-kcopy-rb16');
    assert.equal(M.strataLaunchName(on.command), 'strata-iq3_xxs-262k-int8-2xtx-pw2-kcopy-rb16-esp');
});

// ---------------------------------------------------------------- the queue
test('queue presets: a bench profile with projection queues the -esp copy / its own saved command; off is unchanged', (t) => {
    const { createQueue } = require('../lib/queue');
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
