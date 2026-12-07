'use strict';
// MODEL x BUILD (2026-12-07, lib/buildcompat.js). Kyle: the Avalon Flash-Next model was launched with the mainline b12973
// build (carried over from the Qwen4 launch) and died in check_tensor_dims; the two-card Avalon wrapper with one card ran
// out of memory. Synthetic builds and files only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const B = require('../lib/buildcompat');

function world() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'buildcompat-'));
    const repo = (dir, origin) => {
        fs.mkdirSync(path.join(dir, '.git'), { recursive: true });
        fs.writeFileSync(path.join(dir, '.git', 'config'), `[remote "origin"]\n\turl = ${origin}\n`);
        fs.mkdirSync(path.join(dir, 'build', 'bin'), { recursive: true });
        const bin = path.join(dir, 'build', 'bin', 'llama-server');
        fs.writeFileSync(bin, '\x7fELF', { mode: 0o755 });
        return bin;
    };
    const mainBin = repo(path.join(root, 'llama.cpp-b9'), 'https://github.com/ggml-org/llama.cpp.git');
    const forkBin = repo(path.join(root, 'fork-src'), 'https://github.com/someone/Avalon.git');
    const wrap = (name, body) => { const d = path.join(root, 'wrap', name); fs.mkdirSync(d, { recursive: true }); const f = path.join(d, 'llama-server'); fs.writeFileSync(f, `#!/bin/bash\n${body}\n`, { mode: 0o755 }); return f; };
    const main = wrap('main-b9', `export LLAMA_ARG_CTX_CHECKPOINTS=4\nexec ${mainBin} "$@"`);
    const two = wrap('fork-2xtx', `export HIP_VISIBLE_DEVICES=0,1\nexport LLAMA_STAGES=0\nexec ${forkBin} "$@"`);
    const one = wrap('fork-1xtx', `for a in "$@"; do case "$a" in --list-devices) exec ${forkBin} "$@";; esac; done\ncard_idx=0\nexport HIP_VISIBLE_DEVICES="$card_idx"\nexec ${forkBin} "\${args[@]}"`);
    const builds = [{ id: 'main-b9', label: 'mainline b9', path: main }, { id: 'fork-2xtx', label: 'fork, two cards', path: two }, { id: 'fork-1xtx', label: 'fork, one card', path: one }];
    const forkModel = path.join(root, 'Big-Fork-IQ3KS-00001-of-00002.gguf'); fs.writeFileSync(forkModel, 'x');
    const plainModel = path.join(root, 'Small-Q4_K_M.gguf'); fs.writeFileSync(plainModel, 'y');
    const headers = { [forkModel]: { kv: { 'general.architecture': 'qwen4exp', 'avalon.experts_packed.blk.0': [1, 2] } }, [plainModel]: { kv: { 'general.architecture': 'qwen35moe' } } };
    const readHeader = (f) => headers[f];
    const profiles = {
        'small one card': { config: { modelPath: plainModel, build: 'main-b9', specDraftModel: '/m/mtp-small.gguf', devices: [{ id: 'ROCm1' }] }, savedAt: 10, lastLoadedAt: 50 },
        'big one card': { config: { rawCommand: `${one} -m ${forkModel} -c 262144 -dev ROCm0`, specDraftModel: '/m/mtp-big.gguf', devices: [{ id: 'ROCm0' }] }, savedAt: 10, lastLoadedAt: null },
    };
    return { root, builds, main, two, one, forkModel, plainModel, readHeader, profiles };
}

test('wrapper scripts: the program their last exec runs, and a fixed card list (a list built from -dev is not one)', () => {
    const w = world();
    const two = B.wrapperInfo(w.two);
    assert.equal(two.cards, 2);
    assert.match(two.binary, /fork-src\/build\/bin\/llama-server$/);
    assert.equal(B.wrapperInfo(w.one).cards, null, 'HIP_VISIBLE_DEVICES="$card_idx" follows the launch');
    assert.deepEqual(B.describeBuilds(w.builds).map((b) => [b.id, b.fork, b.cards]), [['main-b9', null, null], ['fork-2xtx', 'Avalon', 2], ['fork-1xtx', 'Avalon', null]]);
});

test('the 12-07 bug: the Avalon-packed file on the mainline build is refused, naming the build (and profile) that loads it', () => {
    const w = world();
    const r = B.check({ modelPath: w.forkModel, build: 'main-b9', cards: 1, builds: w.builds, profiles: w.profiles, readHeader: w.readHeader });
    assert.equal(r.verdict, 'bad');
    assert.match(r.reason, /Big-Fork-IQ3KS does not load in main-b9: its experts are packed the Avalon way/);
    assert.equal(r.suggest.build, 'fork-1xtx', 'the one-card build of the fork its profile uses');
    assert.equal(r.profile, 'big one card');
    assert.deepEqual(r.drafts, ['/m/mtp-big.gguf']);
    // the same by the binary a raw command runs
    assert.equal(B.check({ modelPath: w.forkModel, binary: w.main, cards: 1, builds: w.builds, profiles: w.profiles, readHeader: w.readHeader }).verdict, 'bad');
});

test('a two-card wrapper given one card is refused; the one-card build is offered', () => {
    const w = world();
    const r = B.check({ modelPath: w.forkModel, build: 'fork-2xtx', cards: 1, builds: w.builds, profiles: w.profiles, readHeader: w.readHeader });
    assert.equal(r.verdict, 'bad');
    assert.match(r.reason, /fork-2xtx is a 2-card wrapper .* this launch names 1/);
    assert.equal(r.suggest.build, 'fork-1xtx');
    assert.equal(B.check({ modelPath: w.forkModel, build: 'fork-2xtx', cards: 2, builds: w.builds, profiles: w.profiles, readHeader: w.readHeader }).verdict, 'unknown', 'two cards: fine (not known to load yet)');
});

test('the right pairs: ok when a profile pairs them; the plain model keeps its own build; never "bad" without a reason', () => {
    const w = world();
    const big = B.check({ modelPath: w.forkModel, build: 'fork-1xtx', cards: 1, builds: w.builds, profiles: w.profiles, readHeader: w.readHeader });
    assert.equal(big.verdict, 'ok'); assert.equal(big.suggest, null);
    const small = B.check({ modelPath: w.plainModel, build: 'main-b9', cards: 1, builds: w.builds, profiles: w.profiles, readHeader: w.readHeader });
    assert.equal(small.verdict, 'ok'); assert.equal(small.profile, 'small one card');
    // a plain file on the fork's build: not known, not refused (forks load mainline files); its own build is offered
    const odd = B.check({ modelPath: w.plainModel, build: 'fork-1xtx', cards: 1, builds: w.builds, profiles: w.profiles, readHeader: w.readHeader });
    assert.equal(odd.verdict, 'unknown'); assert.equal(odd.suggest.build, 'main-b9');
});

test('the record: "model loaded" makes a pair known-good; a FORMAT failure makes it bad (memory never does); a later load clears it', () => {
    const w = world();
    const file = path.join(w.root, 'logs', 'model-builds.json');
    assert.equal(B.recordOutcome(file, { modelPath: w.plainModel, build: 'fork-1xtx', ok: false, error: 'cudaMalloc failed: out of memory' }), false, 'an OOM says nothing about the pair');
    assert.equal(B.check({ modelPath: w.plainModel, build: 'fork-1xtx', cards: 1, builds: w.builds, profiles: {}, history: B.readHistory(file), readHeader: w.readHeader }).verdict, 'unknown');
    assert.ok(B.recordOutcome(file, { modelPath: w.plainModel, build: 'fork-1xtx', ok: false, error: "llama_model_load: error loading model: check_tensor_dims: tensor 'blk.0.ffn_down_exps.weight' not found", now: 100 }));
    const bad = B.check({ modelPath: w.plainModel, build: 'fork-1xtx', cards: 1, builds: w.builds, profiles: {}, history: B.readHistory(file), readHeader: w.readHeader });
    assert.equal(bad.verdict, 'bad'); assert.match(bad.reason, /failed to load in fork-1xtx before \(.*check_tensor_dims/);
    assert.ok(B.recordOutcome(file, { modelPath: w.plainModel, build: 'main-b9', ok: true, now: 200 }));
    const good = B.check({ modelPath: w.plainModel, build: 'fork-1xtx', cards: 1, builds: w.builds, profiles: {}, history: B.readHistory(file), readHeader: w.readHeader });
    assert.equal(good.suggest.build, 'main-b9', 'its last good launch'); assert.equal(good.suggest.why, 'it loaded there last');
    B.recordOutcome(file, { modelPath: w.plainModel, build: 'fork-1xtx', ok: true, now: 300 });
    assert.equal(B.check({ modelPath: w.plainModel, build: 'fork-1xtx', cards: 1, builds: w.builds, profiles: {}, history: B.readHistory(file), readHeader: w.readHeader }).verdict, 'ok', 'a later load wins');
    assert.equal(B.modelKey('/x/Big-Fork-IQ3KS-00002-of-00002.gguf'), 'big-fork-iq3ks', 'every shard is one model');
});

test('a draft head carried over from another model is spotted (the Qwen4 MTP head on the Avalon file)', () => {
    const w = world();
    assert.equal(B.foreignDraft(w.profiles, w.forkModel, '/m/mtp-small.gguf'), true);
    assert.equal(B.foreignDraft(w.profiles, w.forkModel, '/m/mtp-big.gguf'), false);
    assert.equal(B.foreignDraft(w.profiles, w.forkModel, '/m/never-seen.gguf'), false, 'unknown heads are not judged');
});

test('server4.js /api/start: the pair is checked after the allowlist and before the card guards and the spawn; a dry run never spawns', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'server4.js'), 'utf8');
    const start = src.indexOf("req.url === '/api/start' && req.method === 'POST'");
    const seg = src.slice(start, src.indexOf('--- STOP SERVER ---', start));
    const iAllow = seg.indexOf('launchAllow.check(command, args)');
    const iCompat = seg.indexOf('launchCompat(command, args, config');
    assert.ok(iAllow > 0 && iCompat > iAllow, 'after the allowlist');
    assert.ok(iCompat < seg.indexOf('if (!body.allowUnavailable)') && iCompat < seg.indexOf('if (!body.force)'), 'before the memory and card guards');
    assert.match(seg.slice(iCompat, iCompat + 900), /MODEL_BUILD_MISMATCH/);
    assert.match(seg, /if \(!dryRun && \(llamaProcess \|\| launchPending \|\| attachedEngine\)\)/, 'a dry run is answered while an engine runs');
    const iDry = seg.indexOf('if (dryRun) {');
    assert.ok(iDry > seg.indexOf('if (!body.force)') && iDry < seg.indexOf('spawnLlamaProcess('), 'the dry run answers after every guard, before anything starts');
    assert.ok(iDry < seg.indexOf('ensureRpcWorker('), 'and before any RPC worker is started');
});

test('script.js: a model the user picks (the select, or the model picker\'s dispatched change) runs the build check; a config being applied does not', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'script.js'), 'utf8');
    assert.match(src, /getElementById\('model-select'\)\.addEventListener\('change', \(\) => \{ if \(configApplyDepth === 0\) checkModelBuild\(\{ fromModel: true \}\)/);
    assert.doesNotMatch(src, /ev\.isTrusted\) checkModelBuild/, 'the picker\'s pick is a dispatched change: isTrusted would skip it');
    assert.match(src, /configApplyDepth\+\+;\s*\n\s*try \{ modelSelect\.dispatchEvent\(new Event\('change'\)\); \} finally \{ configApplyDepth--; \}/, 'a profile load restores its own build');
    // the start's refusal is asked about like the others: "launch anyway" is its own flag
    assert.match(src, /j\.code === 'MODEL_BUILD_MISMATCH' && !flags\.allowBuildMismatch/);
});
