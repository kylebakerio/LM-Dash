'use strict';
// Whether the running engine reads images (lib/vision.js, 2026-11-27): the Chat tab's attach button follows it.
const test = require('node:test');
const assert = require('node:assert');
const { fromArgs, fromProps } = require('../lib/vision.js');

test('vision from the launch: llama-server with a projector flag reads images, without one it does not', () => {
    assert.strictEqual(fromArgs('/b/llama-server', ['-m', 'a.gguf', '--mmproj', 'p.gguf']), true);
    assert.strictEqual(fromArgs('/b/llama-server', ['-m', 'a.gguf', '-mm', 'p.gguf']), true);
    assert.strictEqual(fromArgs('/b/llama-server', ['-m', 'a.gguf', '--mmproj=p.gguf']), true);
    assert.strictEqual(fromArgs('/b/llama-server', ['-hf', 'x/y', '--mmproj-auto']), true);
    assert.strictEqual(fromArgs('/b/llama-server', ['-m', 'a.gguf']), false);
    assert.strictEqual(fromArgs('/b/llama-server', ['-hf', 'x/y', '--mmproj-auto', '--no-mmproj']), false);
    assert.strictEqual(fromArgs('/s/queue-serve.sh', ['cfg.json'], { engine: 'strata', images: true }), true);
    assert.strictEqual(fromArgs('/s/queue-serve.sh', ['cfg.json'], { engine: 'strata' }), null, 'Strata without the images flag: unknown');
    assert.strictEqual(fromArgs('/x/hipfire_shim.py', []), null);
});

test('vision from the engine: /props modalities.vision wins when it is there', () => {
    assert.strictEqual(fromProps({ modalities: { vision: false, audio: false } }), false);
    assert.strictEqual(fromProps({ modalities: { vision: true } }), true);
    assert.strictEqual(fromProps({}), null);
    assert.strictEqual(fromProps(null), null);
});
