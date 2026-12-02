'use strict';
// server4.js becomeReady (2026-11-27, the hipfire launcher engine): the launch's "model loaded" line, or /health 200 for an
// engine without one, makes the dashboard's server 'ready'. It refused unless the state was still 'starting' -- but a
// llama-server launch logs `load_model: loading model` first, which moves the state to 'loading', so since 11-27 a real
// llama-server launch never became ready (found 2026-12-02 with the Simple launcher's stub engine). Ready from 'starting'
// or 'loading'; never from 'stopped' / 'stopping' (a late line from a launch that is going away).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'server4.js'), 'utf8');
function sliceFn(name) {
    const start = SRC.indexOf(`\nfunction ${name}(`);
    assert.ok(start >= 0, `server4.js has function ${name}`);
    let depth = 0, i = SRC.indexOf('{', start);
    for (; i < SRC.length; i++) { if (SRC[i] === '{') depth++; else if (SRC[i] === '}' && --depth === 0) break; }
    return SRC.slice(start + 1, i + 1);
}

function withState(state) {
    const S = { serverState: state, loadStartTime: 0, finalLoadTime: 0, broadcasts: 0, broadcastState() { S.broadcasts++; }, refreshVisionFromProps() {} };
    const becomeReady = new Function('S', `with (S) { return (function () { ${sliceFn('becomeReady')}; return becomeReady; })(); }`)(S);
    return { S, becomeReady };
}

test('becomeReady: a launch that logged "loading model" first becomes ready on its "model loaded" line', () => {
    const { S, becomeReady } = withState('loading');
    becomeReady();
    assert.equal(S.serverState, 'ready');
    assert.equal(S.broadcasts, 1);
});

test('becomeReady: from starting too (hipfire\'s /health, a build without the loading line); never from stopped or stopping', () => {
    for (const [from, to] of [['starting', 'ready'], ['stopped', 'stopped'], ['stopping', 'stopping'], ['ready', 'ready']]) {
        const { S, becomeReady } = withState(from);
        becomeReady();
        assert.equal(S.serverState, to, from);
    }
});

test('the /health watcher keeps asking while the launch is starting or loading', () => {
    const fn = sliceFn('watchHealthUntilReady');
    assert.match(fn, /serverState !== 'starting' && serverState !== 'loading'/);
});
