// lib/listen.js (2026-11-24): the dashboard's port / bind address for installs on other machines, and the
// llama-server "model loaded" line of newer builds.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { listenSettings, isModelLoadedLine } = require('../lib/listen');

test('no env, no config: port 3000 on every interface (this machine, unchanged)', () => {
    assert.deepEqual(listenSettings({}, {}), { port: 3000, host: undefined });
    assert.deepEqual(listenSettings({}, null), { port: 3000, host: undefined });
});

test('config keys port / listenHost', () => {
    assert.deepEqual(listenSettings({}, { port: 3100, listenHost: '127.0.0.1' }), { port: 3100, host: '127.0.0.1' });
    assert.deepEqual(listenSettings({}, { port: '3101' }), { port: 3101, host: undefined });
});

test('env LMDASH_PORT / LMDASH_HOST win over the config', () => {
    assert.deepEqual(listenSettings({ LMDASH_PORT: '3200', LMDASH_HOST: '0.0.0.0' }, { port: 3100, listenHost: '127.0.0.1' }),
        { port: 3200, host: '0.0.0.0' });
});

test('the names before LM-Dash (LLDASH_PORT / LLDASH_HOST) still work; the new ones win', () => {
    assert.deepEqual(listenSettings({ LLDASH_PORT: '3201', LLDASH_HOST: '127.0.0.1' }, { port: 3100 }), { port: 3201, host: '127.0.0.1' });
    assert.deepEqual(listenSettings({ LMDASH_PORT: '3202', LLDASH_PORT: '3201', LMDASH_HOST: '0.0.0.0', LLDASH_HOST: '127.0.0.1' }, {}), { port: 3202, host: '0.0.0.0' });
});

test('a bad port falls back to 3000, never NaN', () => {
    assert.equal(listenSettings({ LMDASH_PORT: 'x' }, { port: 'y' }).port, 3000);
    assert.equal(listenSettings({}, { port: 70000 }).port, 3000);
    assert.equal(listenSettings({}, { port: 0 }).port, 3000);
});

test('model loaded: the classic line, the newer server_run_i line, and nothing else', () => {
    assert.equal(isModelLoadedLine('main: llama_server: model loaded'), true);
    assert.equal(isModelLoadedLine('0.03.001.700 I srv  llama_server: model loaded'), true);
    assert.equal(isModelLoadedLine('0.03.001.754 I srv  server_run_i: model loaded'), true);
    assert.equal(isModelLoadedLine('srv    load_model: loading model /m.gguf'), false);
    assert.equal(isModelLoadedLine('E srv  load_model: failed to load model'), false);
    assert.equal(isModelLoadedLine(''), false);
});
