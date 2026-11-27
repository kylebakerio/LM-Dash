// Project Maya, the bench plugin's half (2026-11-21, Kyle: "Add configs to the launcher panel when we are ready to do so";
// split from test/maya.test.js 2026-11-26, which keeps the listing, the launch, the gate and the page):
//   - row identity: a Maya queue launch is GLM-5.3-Flash Maya-M on the Maya engine (never "pack/full"); the -ablate copy
//     is its own row; pre-launch, running and stored identities agree; Strata rows unchanged;
//   - the queue: a bench profile on a Maya config queues its own launch;
//   - bug (a)'s copies read as the base config's row.
// Every file is a temp fixture. Nothing starts.
'use strict';
const test = require('node:test');
const { need } = require('./dash');   // the LL-Dash checkout under test
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const gguf = need('lib/gguf');
const maya = need('lib/maya');
const strata = need('lib/strata');
const M = require('../lib/models');
const ID = require('../lib/configid');

const touch = (p, data = 'x') => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data); return p; };
function tmpRoot(t, tag) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), `maya-${tag}-`));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    return root;
}

// ---------------------------------------------------------------- fixtures
const T = gguf.TYPE;
function ggufBytes(kv, tensors) {
    const parts = [];
    const u32 = (n) => { const x = Buffer.alloc(4); x.writeUInt32LE(n); parts.push(x); };
    const u64 = (n) => { const x = Buffer.alloc(8); x.writeBigUInt64LE(BigInt(n)); parts.push(x); };
    const str = (s) => { const x = Buffer.from(s, 'utf8'); u64(x.length); parts.push(x); };
    u32(gguf.MAGIC); u32(3); u64(tensors.length); u64(kv.length);
    for (const [k, t, v] of kv) {
        str(k); u32(t);
        if (t === T.STR) str(v); else if (t === T.F32) { const x = Buffer.alloc(4); x.writeFloatLE(v); parts.push(x); } else u32(v);
    }
    let off = 0;
    for (const t of tensors) { str(t.name); u32(t.dims.length); for (const d of t.dims) u64(d); u32(0); u64(off); off += t.dims[0] * 4; }
    const head = Buffer.concat(parts);
    return Buffer.concat([head, Buffer.alloc(Math.ceil(head.length / 32) * 32 - head.length), Buffer.alloc(off)]);
}
// Maya's refusal-direction file (tools/ablate_fit.py's metadata, as the real GLM-5.3-Flash file carries it)
const directionGguf = (file, { model = 'GLM-5.3-Flash', arch = 'controlvector' } = {}) => touch(file, ggufBytes([
    ['general.architecture', T.STR, arch], ['controlvector.layer_count', T.U32, 1], ['maya.ablate.scale', T.F32, 1],
    ['maya.ablate.model', T.STR, model], ['maya.ablate.fitted_on', T.STR, 'Maya-S24'], ['maya.ablate.think', T.STR, 'off']],
[{ name: 'direction.1', dims: [4096] }]));

// A Maya install the way ours looks (project-maya-<commit>: VERSION 1.1.70, maya.py, queue-serve.sh, maya-maya-m-hip.json)
function mayaFixture(t, root, { name = 'maya-maya-m-hip', exec = true, direction = true, loaded = true, ablateDefault = null, engineDefault = 'off',
    fileModel = 'GLM-5.3-Flash', ram = '60', headroom = '16', installDir = 'project-maya-test', configure = true } = {}) {
    const dir = path.join(root, installDir);
    touch(path.join(dir, 'VERSION'), '1.1.70\n');
    touch(path.join(dir, 'maya.py'), '# maya\n');
    const qs = touch(path.join(dir, 'queue-serve.sh'), '#!/bin/bash\ncfg=$1; shift\nexec /x/Strata/nothp ./maya.sh --backend hip --plain --config "$cfg" "$@"\n');
    fs.chmodSync(qs, exec ? 0o755 : 0o644);
    const exe = touch(path.join(dir, 'build-hip', 'maya'), 'maya --glm-pack --ablate --ablate-default');
    const pack = path.join(root, 'Maya', 'Maya-M', 'pack');
    fs.mkdirSync(path.join(pack, 'tokenizer'), { recursive: true });
    const dirFile = direction ? directionGguf(path.join(root, 'Maya', 'refusal-directions', 'GLM-5.3-Flash-refusal-direction.gguf'), { model: fileModel }) : null;
    const abl = dirFile && loaded ? ['--ablate', dirFile, ...(engineDefault === null ? [] : ['--ablate-default', engineDefault])] : [];
    const cfg = {
        exe, args: ['--glm-pack', pack, '--max-context', '262144', '--expert-cache', 'auto', '--kv-streaming', 'on', ...abl],
        cwd: dir, tokenizer: path.join(pack, 'tokenizer'), model_name: 'glm-5.3-flash', gpu: [0, 1], sampling: { temperature: 1.0, top_p: 0.95 },
        reasoning_effort: 'max', port: 8099, backend: 'hip', env: { MAYA_GLM_RAM_GB: ram, MAYA_GLM_RAM_HEADROOM_GB: headroom, MAYA_GLM_RESERVE_MB: '3072' },
        log: path.join(dir, `${name}.log`), installer: { models_dir: path.join(root, 'Maya'), quant: 'Maya-M' },
        ...(dirFile ? { ablate: { file: dirFile, model: 'GLM-5.3-Flash', fitted_on: 'Maya-S24', ...(ablateDefault === null ? {} : { default: ablateDefault }) } } : {}),
    };
    const basePath = path.join(dir, `${name}.json`);
    fs.writeFileSync(basePath, JSON.stringify(cfg, null, 1));
    if (configure) { maya.configure({ installs: [{ dir, label: 'Project Maya test' }] }); t.after(() => maya.configure(null)); }
    return { dir, qs, exe, pack, dirFile, basePath, cfg, out: path.join(root, 'derived') };
}

// ---------------------------------------------------------------- row identity
test('row identity: a Maya queue launch is GLM-5.3-Flash Maya-M on the Maya engine, never "pack/full"; -ablate is its own row', (t) => {
    const root = tmpRoot(t, 'rows');
    const f = mayaFixture(t, root);
    const q = (p) => `${f.qs} ${p} --port 18080`;
    const on = strata.resolveLaunch(f.basePath, { projection: true }, { outDir: f.out });
    const tweak = strata.resolveLaunch(f.basePath, { maxContext: 131072 }, { outDir: f.out });
    // what a stored result carries: Maya's /props (model_path "pack/full", build_info "Strata <engine>")
    const run = (dir) => ({ dir, config: { runner: 'opencode', model: 'llama-local/local-262k', timeout_s: 7200, harness_mode: 'agentic', prompt_level: 'L3' },
        server: { model_path: 'pack/full', build_info: 'Strata 1.1.70', n_ctx: 262144 } });
    M.configure({ queueLaunch: new Map(), weightsRegistry: { paths: {} } });
    try {
        const plain = M.batteryIdentity(run('b1'), [], q(f.basePath));
        assert.deepEqual([plain.key, plain.display, plain.provider, plain.unresolved], ['local:glm-5.3-flash:maya-m~maya', 'GLM-5.3-Flash Maya-M (Maya engine)', 'local', false]);
        assert.equal(M.batteryIdentity(run('b2'), [], q(tweak.path)).key, plain.key, 'a context copy: the same row (its numbers are dropped)');
        const abl = M.batteryIdentity(run('b3'), [], q(on.path));
        assert.deepEqual([abl.key, abl.display], ['local:glm-5.3-flash:maya-m~maya~ablate', 'GLM-5.3-Flash Maya-M (Maya engine, refusal ablation on)']);
        // a copy that is gone is read through its base config
        fs.rmSync(on.path);
        assert.equal(M.batteryIdentity(run('b4'), [], q(on.path)).key, abl.key);
        // the NAME moves nothing (2026-11-22, Kyle: "The config name should only include quality elements"; lib/models.js
        // mayaClassify reads the content): a file named -nothink-yarn2 with the base's content is the base's row ...
        const odd = path.join(f.dir, 'maya-maya-m-hip-nothink-yarn2.json');
        fs.writeFileSync(odd, JSON.stringify(f.cfg));
        assert.equal(M.batteryIdentity(run('b5'), [], q(odd)).key, 'local:glm-5.3-flash:maya-m~maya');
        // ... and a config whose CONTENT turns thinking off is the nothink row, whatever it is called
        const off = path.join(f.dir, 'maya-maya-m-hip-plain.json');
        fs.writeFileSync(off, JSON.stringify({ ...f.cfg, reasoning_effort: 'none' }));
        assert.equal(M.batteryIdentity(run('b5'), [], q(off)).key, 'local:glm-5.3-flash:maya-m~maya~nothink');
        // never a Strata variant (its server calls itself Strata), and no file split on "pack/full"
        assert.equal(M.strataVariant(run('b6'), q(f.basePath)), null);
        assert.equal(plain.weightsId, undefined);
        // the queue's pre-launch identity, a result's and a running item's are the same row
        const spec = (l, server) => ({ dir: 'b7', config: run('b7').config, launch: l, env: {}, ...(server ? { server, queueCmd: l } : {}) });
        const pre = ID.identityOfSpec(spec(q(f.basePath)));
        const post = ID.identityOfSpec(spec(q(f.basePath), run('b7').server));
        assert.equal(pre.rowKey, 'local:glm-5.3-flash:maya-m~maya');
        assert.equal(pre.key, post.key);
        assert.match(pre.key, /"n_ctx",262144/);
        const live = M.describeRunning({ dir: 'b8', battery: { runner: 'opencode', model: 'llama-local/local-262k', config: { prompt_level: 'L3', harness_mode: 'agentic', timeout_s: 7200 } } },
            { model_path: null, n_ctx: 262144, launch_command: q(f.basePath), launch_command_source: 'queue-item', engine: 'strata' });
        assert.deepEqual([live.modelKey, live.display], [plain.key, plain.display]);
        // its proxy-recorded requests (model_path "pack/full" + the queue's command): the model's own key, as a Strata run's
        // requests sit at its file's key; another engine's request is filed as before
        const req = M.requestModel({ modelPath: 'pack/full', launchCommand: q(f.basePath) });
        assert.deepEqual([req.key, req.display], ['local:glm-5.3-flash:maya-m', 'GLM-5.3-Flash Maya-M']);
        assert.equal(M.requestModel({ modelPath: '/m/Qwen3.8-27B-UD-Q4_K_XL.gguf', launchCommand: '/b/llama-server -m /m/Qwen3.8-27B-UD-Q4_K_XL.gguf' }).key, 'local:qwen3.8-27b:q4-k-xl');
        // how it ran, for display: its config, its engine named as Maya's
        const how = M.strataLaunchInfo(q(f.basePath), run('b9').server, 0);
        assert.deepEqual([how.engine, how.config, how.file, how.facts.ctx], ['Maya engine 1.1.70', 'maya-maya-m-hip.json', 'read', 262144]);
    } finally { M.configure({}); }
});

test('row identity: Strata launches keep their rows (stock, -esp, a copy) beside a Maya launch', (t) => {
    const strataCmd = '/opt/Strata-0.2.16-rocm10.1/queue-serve.sh /opt/Strata-0.2.16-rocm10.1/strata-iq3_xxs-262k-int8-2xtx-pw2-kcopy-rb16-esp.json --port 18080';
    const run = { config: { runner: 'opencode' }, server: { model_path: '/m/Qwen3.8-Flash-Next-GSQ-RCO-IQ3_XXS-00001-of-00002.gguf', build_info: 'Strata 0.1.62' } };
    assert.deepEqual(M.strataVariant(run, strataCmd), { keys: ['esp'], bits: ['projection on'] });
    assert.equal(M.mayaVariant(strataCmd), null);
    assert.equal(M.mayaLaunch(strataCmd), null);
    assert.equal(M.mayaLaunch('/b/llama-server -m /m/x.gguf -c 4096'), null);
});

// ---------------------------------------------------------------- the queue
test('queue presets: a bench profile on a Maya config queues its own launch, with no file-name predicate', (t) => {
    const { createQueue } = require('../lib/queue');
    const root = tmpRoot(t, 'queue');
    const f = mayaFixture(t, root);
    const p = path.join(root, 'profiles.json');
    fs.writeFileSync(p, JSON.stringify({ version: 1, profiles: { 'bench · GLM-5.3-Flash Maya-M': { config: { engine: 'strata', strataBase: f.basePath, temp: 1, topP: 0.95 } } } }));
    const q = createQueue({ dbPath: path.join(root, 'q.sqlite'), envFiles: [], profilesPath: p, configFile: path.join(root, 'none.json') });
    const pr = q.presets({ models: [] }).presets.find((x) => x.source === 'profiles.json');
    assert.equal(pr.launch_cmd, `${f.qs} ${f.basePath} --port 8099`);
    assert.equal(pr.dbLike, null, 'not its refusal-direction .gguf (the first .gguf in the file), not "pack/full"');
    assert.equal(pr.weightsOk, true);
});

// The rows of test/maya.test.js's "bug (a)" copies (split from it 2026-11-26): the core names the copies, this plugin
// reads their rows. Every tag stays digits, so a copy reads as the base config's own row.
test('bug (a), the rows: both installs\' copies and a fork\'s copy read as the base config\'s row; the copies already on disk read as they did', (t) => {
    const root = tmpRoot(t, 'tags');
    const mk = (dirName) => {
        const dir = path.join(root, dirName);
        const exe = touch(path.join(dir, 'engine', 'strata'), 'strata --pipeline-windows');
        touch(path.join(dir, 'queue-serve.sh'), '#!/bin/sh\n');
        const basePath = path.join(dir, 'strata-iq3_xxs.json');
        fs.writeFileSync(basePath, JSON.stringify({ exe, args: ['--native', '/m/Qwen3.8-Flash-Next-GSQ-RCO-IQ3_XXS-00001-of-00002.gguf', '--max-context', '131072'], cwd: dir, gpu: 0, sampling: { temperature: 1 } }));
        return basePath;
    };
    const out = path.join(root, 'derived');
    const a = strata.resolveLaunch(mk('Strata-0.2.13.1'), { maxContext: 65536 }, { outDir: out });
    const b = strata.resolveLaunch(mk('Strata-0.2.13.1-rocm10.1'), { maxContext: 65536 }, { outDir: out });
    for (const r of [a, b]) assert.equal(M.strataLaunchName(r.command), 'strata-iq3_xxs');
    // forks: a number of their own, never letters (a letter would be a row part)
    const c = strata.resolveLaunch(mk('Strata-rdna3-fa5c621d7a-rocm10.1'), { maxContext: 65536 }, { outDir: out });
    assert.equal(M.strataLaunchName(c.command), 'strata-iq3_xxs');
    for (const n of ['strata-exl3-4.05bpw-262k-int8-2xtx-esp.10.1.2805796520.dash.json', 'strata-iq3_xxs.0.2.13.1.dash.json', 'strata-iq3_xxs-esp.0.2.16.440592000.dash.json'])
        assert.equal(M.strataLaunchName(`/x/Strata-y/queue-serve.sh /l/${n}`), n.split('.dash.json')[0].replace(/(?:\.\d+)+$/, ''));
});
