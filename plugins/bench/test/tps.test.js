'use strict';
// The live chat relay (lib/livechat.js): every `end` reaches onEnd with its timings, which the per-task token rates
// read (the core's lib/tps.js: test/tps.test.js; split 2026-11-26).
// Per-task token rates (lib/tps.js): token-weighted prefill/gen averages for Bench -> Live.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createRelay } = require('../lib/livechat');

test('relay: every `end` reaches onEnd with its timings (main and side responses)', () => {
    const got = [];
    const relay = createRelay({ onEnd: (ev) => got.push(ev), httpGet: () => { throw new Error('no dial in this test'); } });
    relay._onEvent({ type: 'request', id: 1, thread: 't', prefix: 0, delta: [{ role: 'user', content: 'hi' }], n_messages: 1, tools: [{}] });
    relay._onEvent({ type: 'delta', id: 1, content: 'x' });
    relay._onEvent({ type: 'end', id: 1, finish: 'stop', timings: { prompt_n: 10, prompt_ms: 100, predicted_n: 1, predicted_ms: 50 } });
    relay._onEvent({ type: 'end', id: 99, timings: null });
    assert.equal(got.length, 2);
    assert.equal(got[0].timings.prompt_n, 10);
    assert.equal(relay.connected(), false);
});
