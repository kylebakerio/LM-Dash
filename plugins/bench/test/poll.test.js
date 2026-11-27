'use strict';
// The core's ui/shared/poll.js in the bench plugin's page modules: ui/benchmarks/util.js re-exports the one the classic
// script sets as globalThis.Poll (split from test/poll.test.js 2026-11-26, which keeps the poll itself).
const test = require('node:test');
const assert = require('node:assert/strict');
const { need } = require('./dash');   // the LL-Dash checkout under test
need('ui/shared/poll.js');

test('ui/benchmarks/util.js re-exports the core\'s globalThis.Poll for the modules', async () => {
    const U = await import('../ui/benchmarks/util.js');
    assert.equal(typeof globalThis.Poll.every, 'function');
    assert.equal(U.pollEvery, globalThis.Poll.every);
});
