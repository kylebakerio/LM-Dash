'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const P = require('../lib/ownport');
const C = require('../lib/occonfig');
const S = require('../lib/ocsessions');

const freeSet = (busy = []) => {
    const taken = new Set(busy);
    return async (port) => !taken.has(port);
};

test('resolveServerPort (llama): moves --port 8080, --port=8080, and omitted port off 8080 to 8097 with loopback:false', async () => {
    // Even when 8080 is momentarily free (between local-gpu benchmark items), dashboard launches never claim 8080.
    const r1 = await P.resolveServerPort({ engine: 'llama', args: ['-m', 'q.gguf', '--port', '8080', '-dev', 'ROCm1'], config: { port: 8080 }, isFree: freeSet([]) });
    assert.strictEqual(r1.ok, true);
    assert.strictEqual(r1.port, 8097);
    assert.strictEqual(r1.moved, true);
    assert.strictEqual(r1.config.port, 8097);
    assert.strictEqual(r1.config.loopback, false);
    assert.strictEqual(P.extractPortFlag(r1.args), 8097);
    assert.ok(!r1.args.includes('8080'));

    const r2 = await P.resolveServerPort({ engine: 'llama', args: ['-m', 'q.gguf', '--port=8080'], config: {}, isFree: freeSet([8080]) });
    assert.strictEqual(r2.ok, true);
    assert.strictEqual(r2.port, 8097);
    assert.strictEqual(P.extractPortFlag(r2.args), 8097);

    const r3 = await P.resolveServerPort({ engine: 'llama', args: ['-m', 'q.gguf', '-dev', 'ROCm1'], config: {}, isFree: freeSet([8080]) });
    assert.strictEqual(r3.ok, true);
    assert.strictEqual(r3.port, 8097);
    assert.strictEqual(P.extractPortFlag(r3.args), 8097);
});

test('resolveServerPort (llama): falls back to 8180-8199 when 8097 is taken; preserves free custom non-8080 port', async () => {
    const r1 = await P.resolveServerPort({ engine: 'llama', args: ['-m', 'q.gguf', '--port', '8097'], config: { port: 8097 }, isFree: freeSet([8080, 8097, 8180]) });
    assert.strictEqual(r1.ok, true);
    assert.strictEqual(r1.port, 8181);
    assert.strictEqual(r1.moved, true);
    assert.strictEqual(P.extractPortFlag(r1.args), 8181);

    const r2 = await P.resolveServerPort({ engine: 'llama', args: ['-m', 'q.gguf', '--port', '8123'], config: { port: 8123 }, isFree: freeSet([8080]) });
    assert.strictEqual(r2.ok, true);
    assert.strictEqual(r2.port, 8123);
    assert.strictEqual(r2.moved, false);
    assert.strictEqual(r2.config.loopback, false);
});

test('resolveServerPort (strata / hipfire / kit): never binds 8080 and always disables :8080 loopback', async () => {
    const st1 = await P.resolveServerPort({ engine: 'strata', args: ['/s/cfg.json', '--port', '8080'], config: { engine: 'strata', port: 8080 }, isFree: freeSet([8080]) });
    assert.strictEqual(st1.ok, true);
    assert.strictEqual(st1.port, 8097);
    assert.strictEqual(st1.config.loopback, false);
    assert.strictEqual(P.extractPortFlag(st1.args), 8097);

    const st2 = await P.resolveServerPort({ engine: 'strata', args: ['/s/cfg.json'], config: { engine: 'strata', port: 8095 }, isFree: freeSet([8080]) });
    assert.strictEqual(st2.ok, true);
    assert.strictEqual(st2.port, 8095);
    assert.strictEqual(st2.config.loopback, false);

    const hf = await P.resolveServerPort({ engine: 'hipfire', args: ['--tag', 'm', '--port', '8080'], config: { engine: 'hipfire' }, isFree: freeSet([8080, 9180]) });
    assert.strictEqual(hf.ok, true);
    assert.strictEqual(hf.port, 8181, 'skips 8180 because 8180+1000=9180 is busy');
    assert.strictEqual(hf.config.loopback, false);

    const kt = await P.resolveServerPort({ engine: 'kit', config: { engine: 'kit', port: 8080 }, isFree: freeSet([8080]) });
    assert.strictEqual(kt.ok, true);
    assert.strictEqual(kt.port, 8097);
    assert.strictEqual(kt.config.loopback, false);
});

test('opencode target + config point directly at the dashboard model port (8097), never 8080', async () => {
    const target = await S.ownTarget(
        { state: 'ready', model: 'Qwen4-35B-A3B-UD-IQ4_XS.gguf', launchConfig: { port: 8097, ctx: 131072 }, launchCommand: '/b/llama-server -m /m/q.gguf --port 8097 -c 131072' },
        async () => ({ ok: false })
    );
    assert.strictEqual(target.port, 8097);
    assert.strictEqual(target.baseURL, 'http://127.0.0.1:8097/v1');
    const cfg = C.buildConfig({ target, settings: { driver: false, prompt: false, sidebar: false }, paths: {}, mode: 'serve' });
    assert.strictEqual(cfg.provider.lldash.options.baseURL, 'http://127.0.0.1:8097/v1');
});

test('server4.js: buildLlamaArgs defaults to 8097 and ensureLoopbackBridge does not listen on 8080', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'server4.js'), 'utf8');
    const fnBody = (name) => {
        const i = src.indexOf(`function ${name}(`);
        assert.ok(i >= 0, `${name} exists`);
        let depth = 0, start = src.indexOf(') {', i) + 2, j = start;
        for (; j < src.length; j++) {
            if (src[j] === '{') depth++;
            else if (src[j] === '}' && --depth === 0) break;
        }
        return src.slice(i, j + 1);
    };
    assert.match(fnBody('buildLlamaArgs'), /'8097'/);
    assert.doesNotMatch(fnBody('ensureLoopbackBridge'), /\.listen\(\s*8080\b/);
});
