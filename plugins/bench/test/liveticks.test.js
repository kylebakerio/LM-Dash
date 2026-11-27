'use strict';
// The core's state stream sends its live ticks as named events, only to ?ticks=1 streams; this plugin's sweep runner
// reads every data: line as a state envelope, so it never asks for them (split from test/liveticks.test.js 2026-11-26).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

test('the sweep runner never asks for ticks (it reads every data: line as state)', () => {
    const sweep = fs.readFileSync(path.join(__dirname, '..', 'lib', 'sweep.js'), 'utf8');
    assert.ok(sweep.includes("path: '/api/status'") && !/ticks=1/.test(sweep));
});

test('the public site serves the core\'s ui/shared/poll.js (util.js imports it)', () => {
    const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'public', f), 'utf8');
    assert.match(read('server.js'), /'ui\/shared\/poll\.js'/);
    assert.match(read('staticsite.js'), /'ui\/shared\/poll\.js'/);
});
