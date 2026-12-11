'use strict';
// Every lane in the Chat tab (2026-12-09, Kyle: "all lanes should always be visible there"): lib/lanelist.js adds a record for
// each lane the take-over does not list, with its state in words and the action that gives it back or holds it.
const test = require('node:test');
const assert = require('node:assert');
const { laneRecords, plainName } = require('../lib/lanelist');

test('every lane is listed with a plain name, its state and its action; lanes the take-over lists are not repeated', () => {
    const lanes = [
        { lane: 'local-gpu', paused: 0, runtime_json: JSON.stringify({ devices: ['ROCm0'], gpu: 'RX 7900 XTX #1' }) },
        { lane: 'local-rocm1', paused: 1, paused_by: 'lab-manager', paused_at: '2026-12-09T09:07:57Z', held: ['ROCm1'] },
        { lane: 'local-3060', paused: 1, paused_by: 'dashboard', note: 'no RTX 3060 in this desktop', paused_at: '2026-10-12T20:08:03Z' },
        { lane: 'laptop-4090', paused: 0 },
        { lane: 'cloud', paused: 0 },
        { lane: 'chat', paused: 1, paused_by: 'chat', held: ['ROCm1'], paused_at: '2026-12-09T09:27:00Z' },
        { lane: 'local-xtx', paused: 0 },
    ];
    const q = { running: { 'local-rocm1': { id: 8046, label: 'avalon-x', started_at: '2026-12-09T09:07:44Z' }, 'laptop-4090': { id: 7957, label: 'quantpair-x', started_at: new Date(Date.now() - 37 * 60000).toISOString() } }, runtimes: {} };
    const recs = laneRecords({ shown: [{ lane: 'local-gpu' }], lanes, q, lab: { phase: 'waiting', lane: 'local-rocm1', sticky: false }, launch: { ownServer: true }, pending: { 'local-xtx': 0, cloud: 3 } });
    const by = Object.fromEntries(recs.map((r) => [r.lane, r]));
    assert.ok(!by['local-gpu'], 'the take-over\'s record stands');
    assert.strictEqual(by['local-rocm1'].title, 'RX 7900 XTX #2 (local-rocm1)');
    assert.match(by['local-rocm1'].status, /held for the Lab manager's check-in: waiting for avalon-x to end/);
    assert.deepStrictEqual(by['local-rocm1'].actions.map((a) => [a.label, a.post]), [['Return to the tests', '/api/lab-manager/return']]);
    assert.ok(!by['local-3060'], 'a retired lane with no work is not listed');
    const withWork = laneRecords({ lanes, q, pending: { 'local-3060': 1 } }).find((r) => r.lane === 'local-3060');
    assert.match(withWork.status, /^retired lane \(the 3060 now runs as laptop-3060\) · paused by dashboard: no RTX 3060.* · 1 waiting$/);
    assert.deepStrictEqual(withWork.actions.map((a) => [a.label, a.body.paused]), [['Resume', false]]);
    assert.ok(withWork.actions[0].confirm, 'asked first, in the card');
    assert.strictEqual(by['laptop-4090'].status, 'running quantpair-x · 37 min in (item 7957)', 'how far in, and which item (Kyle picks the lane to interrupt by it)');
    assert.strictEqual(by['laptop-4090'].actions[0].label, 'Pause after this item');
    assert.ok(!by.cloud, 'cloud lane is excluded from local Chat lane takeover list');
    assert.match(by.chat.status, /the dashboard's own engine \(the Lab manager's local model\) holds ROCm1/);
    assert.strictEqual(by.chat.actions[0].post, '/api/lab-manager/return');
    assert.strictEqual(by['local-xtx'].state, 'idle');
    assert.strictEqual(by['local-xtx'].title, 'Both XTXs (two-card runs: #1 + #2) (local-xtx)');
    assert.strictEqual(by['local-xtx'].status, 'idle (uses both cards) · blocked by local-rocm1', 'local-rocm1 is held here; local-gpu runs nothing in q');
    assert.strictEqual(plainName({ lane: 'laptop-3060' }), 'RTX 3060 (laptop eGPU) (laptop-3060)');
    // no engine of the dashboard's own and no hold: the chat row is not shown
    assert.ok(!laneRecords({ lanes: [{ lane: 'chat', paused: 0 }], q: {}, launch: { ownServer: false } }).length);
});

test('a running lane names the experiment of its item (experimentOf), an idle one has none', () => {
    const lanes = [{ lane: 'laptop-4090', paused: 0 }, { lane: 'cloud', paused: 0 }];
    const q = { running: { 'laptop-4090': { id: 7957, label: 'radiance-qwen4-x-1', started_at: '2026-12-09T09:07:44Z' } } };
    const experimentOf = (it) => ({ id: 'radiance-qwen4', title: 'Radiance 2.7.0', kind: 'experiment', label: it.label });
    const by = Object.fromEntries(laneRecords({ lanes, q, experimentOf }).map((r) => [r.lane, r]));
    assert.strictEqual(by['laptop-4090'].experiment.title, 'Radiance 2.7.0');
    assert.strictEqual(by['laptop-4090'].experiment.label, 'radiance-qwen4-x-1', 'asked with the running item');
    assert.ok(!by.cloud, 'cloud lane is omitted even when present in queue lanes');
    assert.strictEqual(laneRecords({ lanes, q })[0].experiment, null, 'no resolver given: none');
});
