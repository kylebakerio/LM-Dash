// A saved profile whose files are gone (2026-11-11). Weights get deleted to free disk a family at a time, and the
// profiles and Strata configs that named them kept reading "ready": the picker offered them and the launch failed at load.
// lib/strata.js missingFiles (a Strata config's files), lib/profilefiles.js (a profile's), server4.js profileAvailability
// (the wiring: GET /api/profiles `availability`), lib/launchenv.js (a dashboard launch's environment defaults).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const strata = require('../lib/strata');
const pf = require('../lib/profilefiles');
const topo = require('../lib/topology');
const { launchEnv } = require('../lib/launchenv');

const touch = (p) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, 'x'); return p; };

test('strata missingFiles: exe, tokenizer, every absolute arg (path:weight as its path), every part of a split gguf', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'strata-missing-'));
    try {
        const exe = touch(path.join(root, 'engine', 'strata'));
        const tok = path.join(root, 'packs', 'p', 'tokenizer'); fs.mkdirSync(tok, { recursive: true });
        const p1 = touch(path.join(root, 'm', 'X-00001-of-00003.gguf'));
        touch(path.join(root, 'm', 'X-00002-of-00003.gguf'));            // part 3 is gone
        const esp = touch(path.join(root, 'esp.gguf'));
        const cfg = { exe, tokenizer: tok, args: ['--pack', path.join(root, 'packs', 'p'), '--native', p1, '--esp', `${esp}:1.0`, '--max-context', '131072', '--mtp', path.join(root, 'mtp', 'rt')] };
        assert.deepEqual(strata.missingFiles(cfg), [path.join(root, 'm', 'X-00003-of-00003.gguf'), path.join(root, 'mtp', 'rt')]);
        fs.mkdirSync(path.join(root, 'mtp', 'rt'), { recursive: true });
        touch(path.join(root, 'm', 'X-00003-of-00003.gguf'));
        assert.deepEqual(strata.missingFiles(cfg), [], 'complete');
        assert.deepEqual(strata.missingFiles({ ...cfg, exe: path.join(root, 'old-engine') }), [path.join(root, 'old-engine')]);
        assert.deepEqual(strata.missingFiles(null), []);
        assert.deepEqual(strata.missingFiles({ args: ['--kv', 'int8'] }), [], 'relative values are not paths');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('strata listConfigs: each config carries `missing` ([] when everything is there)', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'strata-list-missing-'));
    const dir = path.join(root, 'Strata-9.1');
    try {
        const exe = touch(path.join(dir, 'engine', 'strata'));
        const have = touch(path.join(root, 'w', 'have.gguf'));
        fs.writeFileSync(path.join(dir, 'strata-a.json'), JSON.stringify({ exe, args: ['--native', have, '--max-context', '131072'] }));
        fs.writeFileSync(path.join(dir, 'strata-b.json'), JSON.stringify({ exe, args: ['--native', path.join(root, 'w', 'gone.gguf')] }));
        fs.writeFileSync(path.join(dir, 'queue-serve.sh'), '#!/bin/sh\n');
        strata.configure({ installs: [dir] });
        const list = strata.listConfigs();
        assert.deepEqual(list.map((c) => [c.name, c.missing]), [['strata-a.json', []], ['strata-b.json', [path.join(root, 'w', 'gone.gguf')]]]);
    } finally { strata.configure(null); fs.rmSync(root, { recursive: true, force: true }); }
});

test('missingProfileFiles: a llama profile\'s model (all parts), draft model, mmproj only when enabled; unexpanded paths not judged', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'profile-missing-'));
    try {
        const one = touch(path.join(root, 'A.gguf'));
        const split1 = touch(path.join(root, 'B-00001-of-00002.gguf'));
        assert.deepEqual(pf.missingProfileFiles({ modelPath: one, ctx: 1, ngl: 1 }), []);
        assert.deepEqual(pf.missingProfileFiles({ modelPath: split1 }), [path.join(root, 'B-00002-of-00002.gguf')]);
        assert.deepEqual(pf.missingProfileFiles({ modelPath: one, specDraftModel: path.join(root, 'mtp.gguf') }), [path.join(root, 'mtp.gguf')]);
        assert.deepEqual(pf.missingProfileFiles({ modelPath: one, mmprojEnabled: false, mmprojPath: path.join(root, 'mm.gguf') }), []);
        assert.deepEqual(pf.missingProfileFiles({ modelPath: one, mmprojEnabled: true, mmprojPath: path.join(root, 'mm.gguf') }), [path.join(root, 'mm.gguf')]);
        assert.deepEqual(pf.missingProfileFiles({ modelPath: '${MODELS}/C.gguf' }), [], 'a root this machine does not define: not judged here');
        assert.deepEqual(pf.missingProfileFiles({}), []);
        assert.deepEqual(pf.missingProfileFiles(null), []);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('missingProfileFiles: a Strata profile -- its base file, then what the base names', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'profile-strata-missing-'));
    try {
        const exe = touch(path.join(root, 'engine', 'strata'));
        const base = path.join(root, 'strata-x.json');
        assert.deepEqual(pf.missingProfileFiles({ engine: 'strata', strataBase: base }), [base], 'no base file');
        fs.writeFileSync(base, JSON.stringify({ exe, args: ['--native', path.join(root, 'gone-00001-of-00002.gguf')] }));
        assert.deepEqual(pf.missingProfileFiles({ engine: 'strata', strataBase: base }), [path.join(root, 'gone-00001-of-00002.gguf'), path.join(root, 'gone-00002-of-00002.gguf')]);
        fs.writeFileSync(base, 'not json');
        assert.deepEqual(pf.missingProfileFiles({ engine: 'strata', strataBase: base }), [base], 'an unreadable base cannot start either');
        assert.deepEqual(pf.missingProfileFiles({ engine: 'strata' }), []);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('unavailableFor: the files named (basenames, at most three), an earlier reason kept', () => {
    assert.deepEqual(pf.unavailableFor({ status: 'ready', reason: '', placement: 'RX 7900 XTX #1 alone' }, ['/m/Q6.gguf']),
        { status: 'unavailable', reason: 'Needs its file Q6.gguf (not on this machine: deleted or moved).', placement: null, missing: ['/m/Q6.gguf'] });
    const many = pf.unavailableFor({ status: 'unavailable', reason: 'Needs RTX 3060.' }, ['/a/1.gguf', '/a/2.gguf', '/a/3.gguf', '/a/4.gguf', '/b/1.gguf']);
    assert.equal(many.reason, 'Needs RTX 3060. Needs files 1.gguf, 2.gguf, 3.gguf and 1 more (not on this machine: deleted or moved).');
    const same = { status: 'ready', reason: '', placement: null };
    assert.equal(pf.unavailableFor(same, []), same, 'nothing missing: unchanged');
});

// ---- server4.js profileAvailability, the real function, in a sandbox ----
function sliceFn(src, name) {
    const start = src.indexOf(`\nfunction ${name}(`);
    assert.ok(start >= 0, `server4.js has function ${name}`);
    let i = src.indexOf('{', src.indexOf(')', start)), depth = 0;
    for (; i < src.length; i++) { if (src[i] === '{') depth++; else if (src[i] === '}' && --depth === 0) break; }
    return src.slice(start + 1, i + 1);
}

test('server4.js profileAvailability: a profile whose model is gone reads unavailable, with the file named', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server4.js'), 'utf8');
    assert.match(server, /require\('\.\/lib\/profilefiles'\)/);
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'avail-files-'));
    try {
        const have = touch(path.join(root, 'have.gguf'));
        const XTX = 'AMD Radeon RX 7900 XTX';
        const t = topo.build({ detected: [{ id: 'ROCm0', description: XTX, totalMib: 24560, freeMib: 24000 }, { id: 'ROCm1', description: XTX, totalMib: 24560, freeMib: 24000 }], hostRamMib: 64000 });
        const code = [sliceFn(server, 'withStrataNeeds'), sliceFn(server, 'profileAvailability'), 'return profileAvailability;'].join('\n');
        const S = { topologyModel: topo, strataModel: strata, profileFiles: pf, launchBinaryOf: () => '/x/llama-server', currentTopology: () => t, strataPlanDevices: () => [] };
        const profileAvailability = new Function('S', `with (S) { return (function () { ${code} })(); }`)(S);
        const dev = [{ id: 'ROCm0', name: XTX, share: 100 }];
        const out = profileAvailability({ profiles: {
            here: { config: { modelPath: have, ctx: 131072, ngl: 999, devices: dev } },
            gone: { config: { modelPath: path.join(root, 'Q6_K_XL.gguf'), ctx: 131072, ngl: 999, devices: dev } },
            strataGone: { config: { engine: 'strata', strataBase: path.join(root, 'strata-old.json') } },
        } });
        assert.equal(out.here.status, 'ready');
        assert.equal(out.here.placement, 'RX 7900 XTX #1 alone');
        assert.equal(out.gone.status, 'unavailable');
        assert.match(out.gone.reason, /Q6_K_XL\.gguf \(not on this machine/);
        assert.deepEqual(out.gone.missing, [path.join(root, 'Q6_K_XL.gguf')]);
        assert.equal(out.strataGone.status, 'unavailable');
        assert.match(out.strataGone.reason, /strata-old\.json/);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('launchEnv: the queue\'s 4 context checkpoints unless the environment says otherwise; spawnLlamaProcess uses it', () => {
    const base = { PATH: '/bin' };
    assert.deepEqual(launchEnv(base), { PATH: '/bin', LLAMA_ARG_CTX_CHECKPOINTS: '4' });
    assert.deepEqual(base, { PATH: '/bin' }, 'the input is not changed');
    assert.equal(launchEnv({ LLAMA_ARG_CTX_CHECKPOINTS: '8' }).LLAMA_ARG_CTX_CHECKPOINTS, '8', 'a set value is kept');
    assert.equal(launchEnv({ LLAMA_ARG_CTX_CHECKPOINTS: '' }).LLAMA_ARG_CTX_CHECKPOINTS, '4', 'an empty one is not a value');
    assert.equal(launchEnv(null).LLAMA_ARG_CTX_CHECKPOINTS, '4');
    const server = fs.readFileSync(path.join(__dirname, '..', 'server4.js'), 'utf8');
    // (2026-11-27) with the launch's own engine variables after the defaults (lib/launchenv.js launchExtra)
    assert.match(sliceFn(server, 'spawnLlamaProcess'), /spawn\(command, args, \{[^}]*env: launchEnvModel\.launchEnv\(process\.env, env\)/);
});
