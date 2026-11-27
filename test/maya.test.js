// Project Maya in the launcher (2026-11-21, Kyle: "Add configs to the launcher panel when we are ready to do so"; lib/maya.js):
//   - listing: dashboard.config.json `mayaInstalls` -> the install's maya-*.json configs, with the model, the refusal
//     direction, the free memory its RAM tier needs and a launcher that cannot run;
//   - the launch: lib/strata.js resolveLaunch hands a Maya base to lib/maya.js: the base itself when nothing differs, else a
//     content-named copy under the Maya copies' folder (the base never touched); Strata's own fields refused by name;
//     pictures refused; a launcher that is not executable refused;
//   - the Projection switch for Maya: the config's refusal-ablation DEFAULT in a <base>-ablate copy, its engine args
//     unchanged; offered only with a direction file that is here, loaded and made for this model; "on in the base" when
//     the config has it on already;
//   - the gate: a Maya launch's free-memory need (tier + headroom + margin) refuses below it; both cards' queue items;
//   - row identity and the queue are the bench plugin's (plugins/bench/test/maya.test.js);
//   - two Strata bugs the projection stage found: two installs of one version shared their copies' names (a), and the
//     version reader took a fork's ROCm "10.1" as its version (b);
//   - the page: the Strata-only fields hidden for Maya, the Maya line, the projection row's wording.
// Every file is a temp fixture. Nothing starts.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const gguf = require('../lib/gguf');
const maya = require('../lib/maya');
const strata = require('../lib/strata');
const topology = require('../lib/topology');
const launchGuard = require('../lib/launchguard');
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
const COPY = /^maya-maya-m-hip\.1\.1\.70\.(\d+)\.dash\.json$/;
const ABLATE_COPY = /^maya-maya-m-hip-ablate\.1\.1\.70\.(\d+)\.dash\.json$/;

// ---------------------------------------------------------------- listing
test('maya: mayaInstalls lists the install\'s maya-*.json configs, with model, direction, free-memory need and launcher', (t) => {
    const root = tmpRoot(t, 'list');
    const f = mayaFixture(t, root);
    touch(path.join(f.dir, 'strata-other.json'), '{"args": []}');
    const [ins] = maya.installs();
    assert.deepEqual([ins.kind, ins.dir, ins.version, ins.label, ins.launcherProblem, ins.thpOff], ['maya', f.dir, '1.1.70', 'Project Maya test', '', true]);
    const list = maya.listConfigs();
    assert.deepEqual(list.map((c) => c.name), ['maya-maya-m-hip.json'], 'maya-*.json only');
    const c = list[0];
    assert.deepEqual([c.kind, c.install, c.version, c.maxContext, c.model.display], ['maya', f.dir, '1.1.70', '262144', 'GLM-5.3-Flash Maya-M']);
    assert.deepEqual(c.ram, { ramGib: 60, headroomGib: 16, marginGib: 4, needGib: 80, needMib: 81920 }, 'tier 60 + headroom 16 + margin 4 GiB');
    assert.deepEqual([c.ablation.file, c.ablation.fittedOn, c.ablation.baseOn], [f.dirFile, 'Maya-S24', false]);
    assert.deepEqual(c.missing, []);
    assert.deepEqual(c.overrideKeys, ['maxContext', 'temperature', 'topK', 'topP', 'projection']);
    assert.equal(c.settings.projection, 'off');
    // a launcher the queue runner cannot exec either
    fs.chmodSync(f.qs, 0o644);
    assert.match(maya.listConfigs()[0].problems[0], /queue-serve\.sh is not executable \(chmod \+x\).*exit 126/);
    // no fixed tier: nothing to refuse on memory
    assert.equal(maya.ramNeed({ env: {} }), null);
    assert.deepEqual(maya.ramNeed({ env: { MAYA_GLM_RAM_GB: '40' } }, { ramMarginGib: 2 }), { ramGib: 40, headroomGib: 6, marginGib: 2, needGib: 48, needMib: 49152 }, 'Maya\'s default headroom is 6');
});

// ---------------------------------------------------------------- the launch
test('maya: strata.resolveLaunch hands a Maya base to lib/maya.js; nothing differing = the base file through its own launcher', (t) => {
    const root = tmpRoot(t, 'base');
    const f = mayaFixture(t, root);
    const bytes = fs.readFileSync(f.basePath);
    for (const o of [{}, { temperature: 1, topP: 0.95 }, { projection: false }, { projection: 'off' }, { maxContext: null, kv: '' }]) {
        const r = strata.resolveLaunch(f.basePath, o, { outDir: f.out });
        assert.equal(r.kind, 'maya', JSON.stringify(o));
        assert.equal(r.path, f.basePath, JSON.stringify(o));
        assert.equal(r.command, `${f.qs} ${f.basePath} --port 8099`);
    }
    assert.ok(!fs.existsSync(f.out), 'no copy written');
    assert.ok(bytes.equals(fs.readFileSync(f.basePath)), 'the base file is not touched');
});

test('maya: a setting that differs writes a content-named copy (same settings, same file; other settings, another file)', (t) => {
    const root = tmpRoot(t, 'copy');
    const f = mayaFixture(t, root);
    const bytes = fs.readFileSync(f.basePath);
    const a = strata.resolveLaunch(f.basePath, { maxContext: 131072 }, { outDir: f.out });
    assert.match(path.basename(a.path), COPY);
    assert.equal(path.dirname(a.path), f.out);
    assert.equal(a.command, `${f.qs} ${a.path} --port 8099`);
    const w = JSON.parse(fs.readFileSync(a.path, 'utf8'));
    assert.equal(w.args[w.args.indexOf('--max-context') + 1], '131072');
    assert.equal(w.log, a.path.replace(/\.dash\.json$/, '.dash.log'));
    assert.deepEqual({ ...w, args: f.cfg.args, log: f.cfg.log }, f.cfg, 'everything else as the base has it');
    assert.equal(strata.resolveLaunch(f.basePath, { maxContext: '131072' }, { outDir: f.out }).path, a.path, 'the same settings: the same file');
    const b = strata.resolveLaunch(f.basePath, { temperature: 0.6, topK: 40 }, { outDir: f.out });
    assert.notEqual(b.path, a.path);
    assert.deepEqual(JSON.parse(fs.readFileSync(b.path, 'utf8')).sampling, { temperature: 0.6, top_p: 0.95, top_k: 40 });
    assert.ok(bytes.equals(fs.readFileSync(f.basePath)), 'the base file is not touched');
    // without an outDir the copy goes to the Maya copies' folder, never Strata's
    assert.equal(path.basename(maya.DERIVED_DIR), 'maya-dashboard');
    assert.notEqual(maya.DERIVED_DIR, strata.DERIVED_DIR);
});

test('maya: Strata\'s own fields are refused by name; pictures refused; a launcher that cannot run refused', (t) => {
    const root = tmpRoot(t, 'refuse');
    const f = mayaFixture(t, root);
    assert.throws(() => strata.resolveLaunch(f.basePath, { kv: 'int8', spec: 3, stageTrim: 'on' }, { outDir: f.out }),
        /not settings of a Maya config: kv, spec, stageTrim/);
    assert.throws(() => strata.resolveLaunch(f.basePath, { gpu: '0' }, { outDir: f.out }), /not settings of a Maya config: gpu/);
    assert.throws(() => strata.resolveLaunch(f.basePath, { maxContext: 'big' }, { outDir: f.out }), /max context is a whole number/);
    assert.throws(() => strata.resolveLaunch(f.basePath, {}, { outDir: f.out, images: true }), /no pictures for Maya configs/);
    fs.chmodSync(f.qs, 0o644);
    assert.throws(() => strata.resolveLaunch(f.basePath, {}, { outDir: f.out }), /Maya launcher for maya-maya-m-hip\.json: .*not executable/);
    assert.ok(!fs.existsSync(f.out), 'nothing written for a refused launch');
});

// ---------------------------------------------------------------- the Projection switch = Maya's ablation default
test('maya projection on: the ablation default in a <base>-ablate copy, its engine args unchanged; off is the plain launch', (t) => {
    const root = tmpRoot(t, 'ablate');
    const f = mayaFixture(t, root);
    const on = strata.resolveLaunch(f.basePath, { projection: true }, { outDir: f.out });
    assert.match(path.basename(on.path), ABLATE_COPY);
    const w = JSON.parse(fs.readFileSync(on.path, 'utf8'));
    assert.deepEqual(w.ablate, { ...f.cfg.ablate, default: true }, 'Maya\'s own switch: the config\'s ablate.default');
    assert.deepEqual(w.args, f.cfg.args, 'the engine args as the base has them (--ablate FILE --ablate-default off)');
    assert.equal(w.args[w.args.indexOf('--ablate-default') + 1], 'off');
    assert.equal(maya.ablationState(w).baseOn, true);
    assert.equal(on.projection.available, true);
    assert.equal(strata.resolveLaunch(f.basePath, { projection: 'on' }, { outDir: f.out }).path, on.path, 'the same settings: the same file');
    const both = strata.resolveLaunch(f.basePath, { projection: true, maxContext: 131072 }, { outDir: f.out });
    assert.match(path.basename(both.path), ABLATE_COPY);
    assert.notEqual(both.path, on.path);
    // what the preview answers
    const info = strata.projectionSupport(f.basePath, { wanted: true });
    assert.deepEqual([info.engine, info.supported, info.available, info.baseOn, info.wanted, info.vector, info.scale, info.span, info.row],
        ['maya', true, true, false, true, f.dirFile, 1, 'every main layer', 'refusal ablation on']);
    assert.match(info.note, /fitted on Maya-S24 \(this config serves Maya-M\), thinking off/);
    assert.match(info.note, /stronger --ablate-scale/);
    assert.match(info.note, /reasoning_effort "max"/);
});

test('maya projection: offered only with a direction here, loaded and made for this model; on in the base launches as it is', (t) => {
    const why = (opts, tag) => { const root = tmpRoot(t, tag); const f = mayaFixture(t, root, opts); return { f, info: strata.projectionSupport(f.basePath, { wanted: true }) }; };
    assert.match(why({ direction: false }, 'nofile').info.reason, /names no refusal-direction file/);
    const gone = why({}, 'gone'); fs.rmSync(gone.f.dirFile);
    assert.match(strata.projectionSupport(gone.f.basePath).reason, /is not on this machine/);
    assert.match(why({ loaded: false }, 'notloaded').info.reason, /no --ablate FILE among its engine args/);
    assert.match(why({ fileModel: 'MiniMax-M3.1-Flash' }, 'other').info.reason, /the direction is for MiniMax-M3.1-Flash; this config serves GLM-5.3-Flash/);
    for (const [opts, tag] of [[{}, 'refuse-a']]) {
        const r = why({ ...opts, loaded: false }, tag);
        assert.throws(() => strata.resolveLaunch(r.f.basePath, { projection: true }, { outDir: r.f.out }), /Refusal ablation for maya-maya-m-hip\.json: .*--ablate/);
    }
    // on in the base: the config's own default, or the engine started with it on (--ablate-default on, or no --ablate-default)
    for (const [opts, tag] of [[{ ablateDefault: true }, 'base-server'], [{ engineDefault: 'on' }, 'base-engine'], [{ engineDefault: null }, 'base-engine-implicit']]) {
        const r = why(opts, tag);
        assert.deepEqual([r.info.available, r.info.baseOn], [true, true], tag);
        const go = strata.resolveLaunch(r.f.basePath, { projection: true }, { outDir: r.f.out });
        assert.equal(go.path, r.f.basePath, `${tag}: the base launches as it is`);
        assert.equal(maya.describe(r.f.cfg).projection, 'on');
    }
});

// ---------------------------------------------------------------- the gate
test('launch gate: a Maya config\'s free-memory need refuses below it (with the numbers); a profile\'s availability is not judged on it', () => {
    const topo = { cards: [{ key: 'pci:a', preferredId: 'ROCm0', vramMib: 24560, vendor: 'amd' }, { key: 'pci:b', preferredId: 'ROCm1', vramMib: 24560, vendor: 'amd' }], hostRamMib: 96477 };
    const needs = { minCards: 2, memAvailableMib: 81920, memWhy: 'Maya\'s RAM tier' };
    const low = topology.launchGate({ rawCommand: '/x/project-maya/queue-serve.sh /x/maya.json --port 8099', needs }, topo, { memAvailableMib: 77056 });
    assert.ok(low, 'refused');
    assert.match(low.reason, /Needs 80\.0 GiB of free memory \(Maya's RAM tier\), and 75\.3 GiB is free now \(MemAvailable\)/);
    assert.equal(topology.launchGate({ rawCommand: '/x/q.sh /x/maya.json', needs }, topo, { memAvailableMib: 90000 }), null, 'enough free: goes ahead');
    assert.equal(topology.launchGate({ rawCommand: '/x/q.sh /x/maya.json', needs }, topo, {}), null, 'no live reading: not judged');
    assert.equal(topology.availability({ launchMode: 'raw', rawCommand: '/x/q.sh /x/maya.json', needs }, topo).status, 'ready', 'a profile\'s availability is not judged on what is free now');
});

test('server4.js: withMayaNeeds adds a Maya config\'s need to the gate; memAvailableMib reads /proc/meminfo; the gate gets both', (t) => {
    const root = tmpRoot(t, 'needs');
    const f = mayaFixture(t, root);
    const code = ['mayaLaunchOf', 'withMayaNeeds', 'memAvailableMib'].map((n) => sliceFn(server, n)).join('\n') + '\nreturn { mayaLaunchOf, withMayaNeeds, memAvailableMib };';
    const fns = new Function('S', `with (S) { return (function () { ${code} })(); }`)({ mayaModel: maya, fsSync: fs });
    const n = fns.withMayaNeeds({ minCards: 2 }, [f.basePath, '--port', '8099']);
    assert.deepEqual([n.minCards, n.memAvailableMib], [2, 81920]);
    assert.match(n.memWhy, /MAYA_GLM_RAM_GB 60 \+ headroom MAYA_GLM_RAM_HEADROOM_GB 16 \+ margin 4 GiB/);
    assert.equal(fns.withMayaNeeds({ minCards: 2 }, ['/x/strata-iq3_xxs.json']).memAvailableMib, undefined, 'any other launch: untouched');
    assert.equal(fns.withMayaNeeds(undefined, ['--port', '1']), undefined);
    assert.equal(fns.memAvailableMib(() => 'MemTotal:  98794472 kB\nMemAvailable:   78907584 kB\n'), 78907584 / 1024);
    assert.equal(fns.memAvailableMib(() => { throw new Error('no'); }), null);
    // /api/start: the gate's needs and its live reading; a Maya launcher that cannot run is refused before the spawn
    assert.match(server, /withMayaNeeds\(withStrataNeeds\(\{ engine: 'strata', needs: body\.needs \}, args\)\.needs, args\)/);
    assert.match(server, /\{ reference: currentTopology\(\), memAvailableMib: memAvailableMib\(\) \}/);
    assert.match(server, /error: `Maya launcher: \$\{lp\}`/);
    // /api/strata/configs lists Maya's installs and configs; the preview says what the gate will judge
    assert.match(server, /configs: \[\.\.\.strataModel\.listConfigs\(\), \.\.\.mayaModel\.listConfigs\(\)\]/);
    assert.match(server, /ram: need \? \{ \.\.\.need, availableMib: free, enough:/);
});

test('card gate (guard): a Maya launch needs both cards its config names -- a queue item on local-rocm1 alone is CARD_BUSY, naming it', (t) => {
    const root = tmpRoot(t, 'cards');
    const f = mayaFixture(t, root);
    const xtx = (id) => ({ id, description: 'AMD Radeon RX 7900 XTX', totalMib: 24560, freeMib: 24000 });
    const topo = topology.build({ detected: [xtx('ROCm0'), xtx('ROCm1')], hostRamMib: 96477 });
    const code = ['toFiniteNumber', 'extractLastFlagValue', 'strataPlanDevices', 'withStrataNeeds'].map((n) => sliceFn(server, n)).join('\n') + '\nreturn { strataPlanDevices, withStrataNeeds };';
    const fns = new Function('S', `with (S) { return (function () { ${code} })(); }`)({ currentTopology: () => topo, fsSync: fs, strataModel: strata });
    const args = [f.basePath, '--port', '8099'];
    const devices = fns.strataPlanDevices(args);
    assert.deepEqual(devices.map((d) => d.id), ['ROCm0', 'ROCm1'], 'the config\'s "gpu": [0, 1]');
    assert.equal(fns.withStrataNeeds({ engine: 'strata' }, args).needs.minCards, 2);
    const busy = launchGuard.busyCards([{ id: 2133, lane: 'local-rocm1', label: 'hipfire-round2-pair', env_json: '{}', launch_cmd: '/x/hipfire --port 1' }], { 'local-rocm1': { devices: ['ROCm1'] } }, topo);
    const hit = launchGuard.conflicts(launchGuard.neededCards({ command: f.qs, args, devices, topology: topo }), busy);
    assert.equal(hit.length, 1);
    assert.match(launchGuard.describe(hit), /RX 7900 XTX #2 is running queue item 2133 \(hipfire-round2-pair\)/);
});

// ---------------------------------------------------------------- bug fixes (Strata)
test('bug (a): two installs of one version (Strata-0.2.13.1, Strata-0.2.13.1-rocm10.1) no longer share their copies\' names', (t) => {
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
    assert.notEqual(a.path, b.path, 'one file each');
    assert.equal(path.basename(a.path), 'strata-iq3_xxs.0.2.13.1.dash.json', 'an install named Strata-<version> keeps the name it had');
    assert.match(path.basename(b.path), /^strata-iq3_xxs\.0\.2\.13\.1\.\d+\.dash\.json$/);
    assert.equal(JSON.parse(fs.readFileSync(a.path, 'utf8')).cwd, path.join(root, 'Strata-0.2.13.1'), 'each copy keeps its own engine');
    assert.equal(JSON.parse(fs.readFileSync(b.path, 'utf8')).cwd, path.join(root, 'Strata-0.2.13.1-rocm10.1'));
    // forks: a number of their own, never letters (a letter would be a row part)
    const c = strata.resolveLaunch(mk('Strata-rdna3-fa5c621d7a-rocm10.1'), { maxContext: 65536 }, { outDir: out });
    assert.match(path.basename(c.path), /^strata-iq3_xxs\.\d+\.dash\.json$/);
});

test('bug (b): the version reader takes no ROCm runtime as a version (rdna3 / EXL3 forks -> none; rebuilt installs -> theirs)', () => {
    const cases = { 'Strata-rdna3-fa5c621d7a-rocm10.1': null, 'Strata-EXL3-fork-5df35309ed-rocm10.1': null, 'Strata-rdna3-fa5c621d7a': null,
        'Strata-pr5036-fae74042f7-rocm10.1': null, 'Strata-0.2.16-rocm10.1': '0.2.16', 'Strata-0.2.13.1-rocm10.1': '0.2.13.1', 'Strata-0.2.13.1': '0.2.13.1',
        'Strata-0.1.44.1': '0.1.44.1', 'Strata-0.2.2-thp': '0.2.2', 'Strata-v0.2.7': '0.2.7' };
    for (const [name, want] of Object.entries(cases)) assert.equal(strata.versionOf(path.join('/nonexistent-maya-test', name)), want, name);
});

// ---------------------------------------------------------------- the page
test('launchprojection rowState for Maya: "every main layer", the fitted note, and Maya\'s own wording when on in the base', () => {
    const info = { engine: 'maya', supported: true, available: true, vector: '/d/GLM-5.3-Flash-refusal-direction.gguf', scale: 1, first: null, last: null, span: 'every main layer',
        row: 'refusal ablation on', note: 'fitted on Maya-S24 (this config serves Maya-M), thinking off' };
    const ok = LP.rowState(info, { wanted: true });
    assert.equal(ok.detail, 'GLM-5.3-Flash-refusal-direction.gguf · scale 1.0 · every main layer · fitted on Maya-S24 (this config serves Maya-M), thinking off');
    assert.match(ok.rowLine, /its own row \("refusal ablation on"\)/);
    const base = LP.rowState({ ...info, baseOn: true });
    assert.match(base.detail, /pick a config whose ablation default is off/);
    // Strata's answers read as before
    assert.equal(LP.rowState({ supported: true, available: true, vector: '/v/a.gguf', scale: 1, first: 4, last: 44 }).detail, 'a.gguf · scale 1.0 · layers 4..44');
});

test('the page: Maya configs in the Strata picker, the Strata-only fields hidden for them, only Maya\'s fields sent, the Maya line', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const js = fs.readFileSync(path.join(__dirname, '..', 'script.js'), 'utf8');
    assert.match(html, /<option value="strata">Strata · Maya \(config-file engines\)<\/option>/);
    assert.equal((html.match(/class="strata-only"/g) || []).length + (html.match(/gap-3 strata-only"/g) || []).length, 7, 'KV type, KV resident, spec n, spec min-p, RoPE scaling, RoPE scale, the grid');
    for (const id of ['strata-max-context', 'strata-kv', 'strata-pipeline-windows', 'strata-kernel-copy']) assert.equal((html.match(new RegExp(`id="${id}"`, 'g')) || []).length, 1, id);
    assert.ok(html.indexOf('id="maya-info"') > html.indexOf('id="strata-install-info"'));
    assert.match(js, /const MAYA_FORM_KEYS = \['maxContext', 'temperature', 'topK', 'topP', 'projection'\];/);
    assert.deepEqual(require('../lib/maya').OVERRIDE_KEYS, ['maxContext', 'temperature', 'topK', 'topP', 'projection'], 'the page sends what lib/maya.js takes');
    assert.match(js, /return mayaBaseSelected\(\) \? Object\.fromEntries\(Object\.entries\(o\)\.filter\(\(\[k\]\) => MAYA_FORM_KEYS\.includes\(k\)\)\) : o;/);
    assert.match(js, /document\.querySelectorAll\('#group-strata \.strata-only'\)\.forEach\(\(el\) => el\.classList\.toggle\('hidden', maya\)\)/);
    assert.match(js, /renderMayaInfo\(currentEngine\(\) === 'strata' \? \(data\.maya \|\| null\) : null\);/);
    assert.match(js, /c\.name\.replace\(\/\^\(\?:strata\|maya\)-\/, ''\)/);
    // a refused preview empties the command box (it kept the previous launch's command, which Load Model sends as written)
    assert.match(js, /box\.value = '';\n                statusEl\.textContent = data\.error \|\| 'preview failed';/);
    // "launch anyway" past the memory gate says what it does for Maya (it pins the whole tier), not llama-server's line
    assert.match(js, /const risk = currentEngine\(\) === 'strata' && mayaBaseSelected\(\) \? 'Maya pins its whole RAM tier whatever is free/);
});
