'use strict';
// handoff C (12-10): the engine Chat attached to can die under it (the runner stopped it, or it crashed) -- then
// attachedEngine stays set, Chat routes to a dead port, the lane's cards stay held and /api/start refuses with
// "another engine is running". The liveness decision lives in lib/attachliveness.js so it is testable here; server4.js
// reaps on an interval (asserted below against the source, the convention for server4.js internals).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { attachedEngineIsDead } = require('../lib/attachliveness');

const esrch = () => { const e = new Error('no such process'); e.code = 'ESRCH'; throw e; };

test('the attached engine is dead when its pid probe says ESRCH', () => {
    assert.strictEqual(attachedEngineIsDead({ pid: 4242, port: 8097 }, esrch), true);
});

test('a live pid, no pid, or nothing attached: not dead', () => {
    assert.strictEqual(attachedEngineIsDead({ pid: 4242 }, () => {}), false, 'the probe returns: alive');
    assert.strictEqual(attachedEngineIsDead({ port: 8097 }, esrch), false, 'no pid to probe: nothing to reap');
    assert.strictEqual(attachedEngineIsDead(null, esrch), false);
});

test('an error other than ESRCH (EPERM: the pid exists, owned by someone else) is NOT death', () => {
    const eperm = () => { const e = new Error('operation not permitted'); e.code = 'EPERM'; throw e; };
    assert.strictEqual(attachedEngineIsDead({ pid: 1 }, eperm), false);
});

test('server4.js reaps a dead attached engine on an unref-ed interval', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'server4.js'), 'utf8');
    assert.match(src, /require\('\.\/lib\/attachliveness'\)/, 'the helper is required');
    const i = src.indexOf('attachedEngineIsDead(attachedEngine');
    assert.ok(i > 0, 'the reap calls attachedEngineIsDead(attachedEngine, ...)');
    const win = src.slice(Math.max(0, i - 400), i + 400);
    assert.match(win, /setInterval\(/, 'it runs on an interval');
    assert.match(win, /\.unref\(\)/, 'the interval does not hold the process open');
    assert.match(win, /detachEngine\(\)/, 'a dead engine is let go of');
});