'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const topo = require('../lib/topology');
const guard = require('../lib/launchguard');

const XTX = 'AMD Radeon RX 7900 XTX';
const R3060 = 'NVIDIA GeForce RTX 3060';

const twoXtx = topo.build({
    detected: [
        { id: 'ROCm0', description: XTX, totalMib: 24560, freeMib: 24000 },
        { id: 'ROCm1', description: XTX, totalMib: 24560, freeMib: 24000 },
    ],
    hostRamMib: 128 * 1024,
});

const mixed = topo.build({
    detected: [
        { id: 'ROCm0', description: XTX, totalMib: 24560, freeMib: 24000 },
        { id: 'CUDA0', description: R3060, totalMib: 12288, freeMib: 12000 },
    ],
    hostRamMib: 64 * 1024,
});

test('pickIdleCards: moves a 1-XTX launch from busy ROCm0 to idle ROCm1 (rewriting -dev, draft device, and devices)', () => {
    const busy = guard.busyCards(
        [{ id: 7608, lane: 'local-gpu', label: 'qwen4', launch_cmd: '/b/llama-server -dev ROCm0' }],
        { 'local-gpu': { devices: ['ROCm0'] } },
        twoXtx
    );
    const r = guard.pickIdleCards({
        command: '/b/llama-server',
        args: ['-m', '/m/q.gguf', '-dev', 'ROCm0', '--spec-draft-device', 'ROCm0', '-ot', 'per_layer_token_embd=CPU'],
        devices: [{ id: 'ROCm0', name: XTX, share: 100 }],
        topology: twoXtx,
        busy,
        hints: { takenOverKeys: ['amd radeon rx 7900 xtx#2'], pausedKeys: [], activeKeys: ['amd radeon rx 7900 xtx#1'] },
    });
    assert.ok(r && r.moved);
    assert.deepStrictEqual(r.idMap, { ROCm0: 'ROCm1' });
    assert.deepStrictEqual(r.args, ['-m', '/m/q.gguf', '-dev', 'ROCm1', '--spec-draft-device', 'ROCm1', '-ot', 'per_layer_token_embd=CPU']);
    assert.deepStrictEqual(r.devices, [{ id: 'ROCm1', name: XTX, share: 100 }]);
    assert.match(r.note, /RX 7900 XTX #1 \(ROCm0\) is busy; running on idle RX 7900 XTX #2 \(ROCm1\)/);
});

test('pickIdleCards: moves a 1-XTX launch from busy ROCm1 to idle ROCm0 as well', () => {
    const busy = guard.busyCards(
        [{ id: 7606, lane: 'local-rocm1', label: 'avalon', launch_cmd: '/b/llama-server -dev ROCm1' }],
        { 'local-rocm1': { devices: ['ROCm1'] } },
        twoXtx
    );
    const r = guard.pickIdleCards({
        command: '/b/llama-server',
        args: ['-m', '/m/q.gguf', '-dev', 'ROCm1'],
        devices: [{ id: 'ROCm1', name: XTX, share: 100 }],
        topology: twoXtx,
        busy,
        hints: { takenOverKeys: [], pausedKeys: ['amd radeon rx 7900 xtx#1'], activeKeys: ['amd radeon rx 7900 xtx#2'] },
    });
    assert.ok(r && r.moved);
    assert.deepStrictEqual(r.idMap, { ROCm1: 'ROCm0' });
    assert.deepStrictEqual(r.args, ['-m', '/m/q.gguf', '-dev', 'ROCm0']);
});

test('pickIdleCards: between benchmark items (active unpaused lane on ROCm0, taken-over ROCm1), still picks taken-over ROCm1', () => {
    const r = guard.pickIdleCards({
        command: '/b/llama-server',
        args: ['-m', '/m/avalon.gguf', '-dev', 'ROCm0'],
        devices: [{ id: 'ROCm0', name: XTX, share: 100 }],
        topology: twoXtx,
        busy: [],
        hints: { takenOverKeys: ['amd radeon rx 7900 xtx#2'], pausedKeys: [], activeKeys: ['amd radeon rx 7900 xtx#1'] },
    });
    assert.ok(r && r.moved);
    assert.deepStrictEqual(r.idMap, { ROCm0: 'ROCm1' });
    assert.match(r.note, /active lane.*ROCm1/);
});

test('pickIdleCards: refuses (noFreeIdentical) when BOTH XTX cards are busy or one has a kept engine', () => {
    const busy = guard.busyCards(
        [{ id: 7608, lane: 'local-gpu', label: 'qwen4', launch_cmd: '/b/llama-server -dev ROCm0' }],
        {},
        twoXtx
    ).concat(guard.keptCards(
        [{ lane: 'local-rocm1', devices: ['ROCm1'], pid: 1234, port: 18082, model: 'Qwen4' }],
        twoXtx
    ));
    const r = guard.pickIdleCards({
        command: '/b/llama-server',
        args: ['-m', '/m/q.gguf', '-dev', 'ROCm0'],
        devices: [{ id: 'ROCm0', name: XTX, share: 100 }],
        topology: twoXtx,
        busy,
        hints: { takenOverKeys: ['amd radeon rx 7900 xtx#2'], pausedKeys: [], activeKeys: ['amd radeon rx 7900 xtx#1'] },
    });
    assert.deepStrictEqual(r, { moved: false, noFreeIdentical: true });
});

test('pickIdleCards: never moves onto a different GPU model or touches a 2-XTX launch', () => {
    const busyMixed = guard.busyCards(
        [{ id: 1, lane: 'local-gpu', label: 'x', launch_cmd: '/b/llama-server -dev ROCm0' }],
        {},
        mixed
    );
    const r1 = guard.pickIdleCards({
        command: '/b/llama-server',
        args: ['-m', '/m/q.gguf', '-dev', 'ROCm0'],
        devices: [{ id: 'ROCm0', name: XTX, share: 100 }],
        topology: mixed,
        busy: busyMixed,
    });
    assert.deepStrictEqual(r1, { moved: false, noFreeIdentical: true });

    const busyOne = guard.busyCards(
        [{ id: 2, lane: 'local-gpu', label: 'x', launch_cmd: '/b/llama-server -dev ROCm0' }],
        {},
        twoXtx
    );
    const r2 = guard.pickIdleCards({
        command: '/b/llama-server',
        args: ['-m', '/m/q.gguf', '-dev', 'ROCm0,ROCm1'],
        devices: [{ id: 'ROCm0', name: XTX, share: 50 }, { id: 'ROCm1', name: XTX, share: 50 }],
        topology: twoXtx,
        busy: busyOne,
    });
    assert.deepStrictEqual(r2, { moved: false, noFreeIdentical: true });
});

test('pickIdleCards: moves off busy ROCm1 onto empty ROCm0 even when ROCm0 belongs to an active unpaused lane', () => {
    const busy = guard.busyCards(
        [{ id: 7100, lane: 'local-rocm1', label: 'avalon', launch_cmd: '/b/llama-server -dev ROCm1' }],
        { 'local-rocm1': { devices: ['ROCm1'] } },
        twoXtx
    );
    const r = guard.pickIdleCards({
        command: '/b/llama-server',
        args: ['-m', '/m/qwen4.gguf', '-dev', 'ROCm1'],
        devices: [{ id: 'ROCm1', name: XTX, share: 100 }],
        topology: twoXtx,
        busy,
        hints: { takenOverKeys: [], pausedKeys: [], activeKeys: ['amd radeon rx 7900 xtx#1', 'amd radeon rx 7900 xtx#2'] },
    });
    assert.ok(r && r.moved, 'empty ROCm0 is chosen over busy ROCm1');
    assert.deepStrictEqual(r.idMap, { ROCm1: 'ROCm0' });
    assert.deepStrictEqual(r.args, ['-m', '/m/qwen4.gguf', '-dev', 'ROCm0']);
});

test('pickIdleCards: leaves launch untouched when requested card is already free and no lane conflict', () => {
    const r = guard.pickIdleCards({
        command: '/b/llama-server',
        args: ['-m', '/m/q.gguf', '-dev', 'ROCm0'],
        devices: [{ id: 'ROCm0', name: XTX, share: 100 }],
        topology: twoXtx,
        busy: [],
        hints: { takenOverKeys: [], pausedKeys: [], activeKeys: [] },
    });
    assert.strictEqual(r, null);
});
