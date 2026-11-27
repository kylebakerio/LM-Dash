'use strict';
// hipfire as a Chat engine (lib/hipfire.js, 2026-11-27): an install's models (models.toml), whether it already serves,
// and the shim command the launcher sends. Temp files only; nothing is started.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const H = require('../lib/hipfire.js');

const TOML = `schema_version = 1

[models."qwen3.8:27b-mq4-xts"]
path = "WEIGHTS"
registry_tag = "qwen3.8:27b-mq4-xts"

[models."qwen3.8:27b-mq4-xts".overrides.generation]
max_tokens = 393216

[models."qwen3.8:flash-next-mq2-xts"]
registry_tag = "qwen3.8:flash-next-mq2-xts"
`;
function home() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hipfire-home-'));
    fs.mkdirSync(path.join(dir, 'bin'));
    fs.writeFileSync(path.join(dir, 'bin', 'hipfire'), '');
    const weights = path.join(dir, 'qwen.mq4');
    fs.writeFileSync(weights, '');
    fs.writeFileSync(path.join(dir, 'models.toml'), TOML.replace('WEIGHTS', weights));
    fs.writeFileSync(path.join(dir, 'install.json'), JSON.stringify({ ref: 'v0.4.6', commit: '165cf0e962a82efaae' }));
    const shim = path.join(dir, 'hipfire_shim.py');
    fs.writeFileSync(shim, '');
    return { dir, weights, shim };
}

test('hipfire: models.toml tags with their weights; sub-tables are not models', () => {
    const m = H.parseModels(TOML);
    assert.deepStrictEqual(m.map((x) => x.tag), ['qwen3.8:27b-mq4-xts', 'qwen3.8:flash-next-mq2-xts']);
    assert.strictEqual(m[0].path, 'WEIGHTS');
    assert.strictEqual(m[1].path, null);
});

test('hipfire: an install lists its models, version and problems; the command is the shim\'s, as the queue runs it', () => {
    const h = home();
    const [inst] = H.installs({ hipfireInstalls: [{ home: h.dir, shim: h.shim }] }, (p) => p, { servingPid: () => null });
    assert.strictEqual(inst.ok, true, inst.problems.join('; '));
    assert.strictEqual(inst.version, 'v0.4.6 165cf0e962');
    assert.deepStrictEqual(inst.models.map((x) => [x.tag, x.ok]), [['qwen3.8:27b-mq4-xts', true], ['qwen3.8:flash-next-mq2-xts', false]]);
    const c = H.command(inst, { tag: 'qwen3.8:27b-mq4-xts', ctx: 131072, device: 'ROCm1', spec: 'mtp', kv: 'q8' });
    assert.deepStrictEqual(c.argv, [h.shim, '-m', h.weights, '-c', '131072', '--tag', 'qwen3.8:27b-mq4-xts', '--spec', 'mtp', '--kv-mode', 'q8', '-dev', 'ROCm1', '--bin', path.join(h.dir, 'bin', 'hipfire')]);
    assert.strictEqual(H.homeOf(c.argv), h.dir, '/api/start knows a hipfire launch, and its home, by the shim and --bin');
    assert.strictEqual(H.homeOf(['/b/llama-server', '-m', 'x']), null);
    assert.match(H.command(inst, { tag: 'qwen3.8:flash-next-mq2-xts', ctx: 131072, device: 'ROCm1' }).error, /no weights path/);
    assert.match(H.command(inst, { tag: 'qwen3.8:27b-mq4-xts', ctx: 131072, device: '' }).error, /pick the card/);
    assert.match(H.command(inst, { tag: 'qwen3.8:27b-mq4-xts', ctx: 100, device: 'ROCm0' }).error, /context/);
    // a home already serving (a queue lane's hipfire) is refused
    const [busy] = H.installs({ hipfireInstalls: [{ home: h.dir, shim: h.shim }] }, (p) => p, { servingPid: () => 25991 });
    assert.match(H.command(busy, { tag: 'qwen3.8:27b-mq4-xts', ctx: 131072, device: 'ROCm0' }).error, /already serving \(pid 25991/);
    // no shim configured
    const [noShim] = H.installs({ hipfireInstalls: [{ home: h.dir }] }, (p) => p, { servingPid: () => null });
    assert.strictEqual(noShim.ok, false);
    assert.match(H.command(noShim, { tag: 'qwen3.8:27b-mq4-xts', ctx: 131072, device: 'ROCm0' }).error, /no "shim"/);
});

test('hipfire: serve.pid counts only while it is a live hipfire process', () => {
    const h = home();
    const proc = fs.mkdtempSync(path.join(os.tmpdir(), 'proc-'));
    fs.mkdirSync(path.join(proc, '4321'));
    fs.writeFileSync(path.join(proc, '4321', 'cmdline'), '/h/bin/hipfire\0serve\0qwen\0');
    fs.mkdirSync(path.join(proc, '4322'));
    fs.writeFileSync(path.join(proc, '4322', 'cmdline'), '/usr/bin/vim\0');
    fs.writeFileSync(path.join(h.dir, 'serve.pid'), '4321\n');
    assert.strictEqual(H.servingPid(h.dir, { procRoot: proc }), 4321);
    fs.writeFileSync(path.join(h.dir, 'serve.pid'), '4322');
    assert.strictEqual(H.servingPid(h.dir, { procRoot: proc }), null, 'a reused pid is not hipfire');
    fs.writeFileSync(path.join(h.dir, 'serve.pid'), '99999');
    assert.strictEqual(H.servingPid(h.dir, { procRoot: proc }), null, 'stale');
});
