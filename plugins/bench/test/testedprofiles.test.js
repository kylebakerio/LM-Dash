'use strict';
// "Tested" for the core's Simple launcher (2026-12-02, Kyle: in the lab a profile is tested when "its launch config matches
// a catalog row with at least 10 scored runs"): the launch.testedProfiles hook. The match is this plugin's own config
// identity (lib/configid.js identityOfSpec: the catalog row the launch command's runs are filed under) at the profile's
// context; the count is its scored results there (scoredIndex), every harness, each result once. Hooks answer at once, so
// the answer comes from a cache built in the background.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createTestedProfiles } = require('../lib/testedprofiles');

const key = (row, ctx, cap = 7200) => JSON.stringify([['row', row], ['harness', { runner: 'opencode', timeout_s: cap }], ['n_ctx', ctx], ['output', []]]);
function fakeIndex() {
    const cells = new Map();
    const put = (k, task, recs) => { if (!cells.has(k)) cells.set(k, new Map()); cells.get(k).set(task, recs); };
    // the 27B Q4 row at 131k: 8 tasks x 1 run under the 2 h cap; under the 3 h key t0's same result again (the 2 h copy of a
    // 3 h run: one result, two keys: counted once), t9 twice and t10: 8 + 2 + 1 = 11
    for (let i = 0; i < 8; i++) put(key('local:q4', 131072), `t${i}`, [{ status: 'PASS', dir: `d${i}`, ranAt: `a${i}` }]);
    put(key('local:q4', 131072, 10800), 't0', [{ status: 'PASS', dir: 'd0', ranAt: 'a0' }]);
    put(key('local:q4', 131072, 10800), 't9', [{ status: 'FAIL', dir: 'd9', ranAt: 'a9' }, { status: 'PASS', dir: 'd9b', ranAt: 'a9b' }]);
    put(key('local:q4', 131072, 10800), 't10', [{ status: 'PASS', dir: 'd10', ranAt: 'a10' }]);
    // the same row at 262k: 2 runs
    put(key('local:q4', 262144), 't1', [{ status: 'PASS', dir: 'e1', ranAt: 'b1' }, { status: 'PASS', dir: 'e2', ranAt: 'b2' }]);
    return { cells };
}

test('runs on the profile\'s catalog row at its context, each scored result once, every harness; nothing for an unknown model', () => {
    const queued = [];
    const T = createTestedProfiles({
        identityOf: (cmd) => (/Q4/.test(cmd) ? { rowKey: 'local:q4', key: key('local:q4', /-c 262144/.test(cmd) ? 262144 : 131072) } : null),
        index: () => fakeIndex(), defer: (fn) => queued.push(fn), now: () => 1000,
    });
    const profiles = [
        { name: 'daily', command: '/x/llama-server -m /m/Q4.gguf -c 131072' },
        { name: 'long', command: '/x/llama-server -m /m/Q4.gguf -c 262144' },
        { name: 'other', command: '/x/llama-server -m /m/Other.gguf -c 131072' },
        { name: 'no command', command: null },
    ];
    assert.deepEqual(T.answer(profiles), [], 'nothing until the background build has run');
    assert.equal(queued.length, 1);
    queued.shift()();
    assert.deepEqual(T.answer(profiles), [{ name: 'daily', runs: 11, row: 'local:q4' }, { name: 'long', runs: 2, row: 'local:q4' }]);
    assert.equal(queued.length, 0, 'fresh: no rebuild asked');
});

test('a stale cache answers at once and is rebuilt in the background; a failing index leaves the last answer', () => {
    let t = 0, fail = false;
    const queued = [];
    const T = createTestedProfiles({ identityOf: () => ({ rowKey: 'local:q4', key: key('local:q4', 131072) }), index: () => { if (fail) throw new Error('no db'); return fakeIndex(); },
        defer: (fn) => queued.push(fn), now: () => t, cacheMs: 100 });
    const p = [{ name: 'daily', command: 'c' }];
    T.answer(p); queued.shift()();
    t = 500; fail = true;
    assert.deepEqual(T.answer(p), [{ name: 'daily', runs: 11, row: 'local:q4' }]);
    assert.equal(queued.length, 1);
    queued.shift()();
    assert.deepEqual(T.answer(p), [{ name: 'daily', runs: 11, row: 'local:q4' }]);
});
