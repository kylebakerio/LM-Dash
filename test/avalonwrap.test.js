'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const topo = require('../lib/topology');

const WRAPPER = '/home/kyle/AI/experiment-1/sweeps/avalon/wrap/avalon-3f0b124e1-rocm10.2-1xtx/llama-server';

test('Avalon 1-XTX wrapper maps -dev ROCm0 / ROCm1 -> HIP_VISIBLE_DEVICES=0|1 + -dev ROCm0, and leaves --list-devices unpinned', { skip: !fs.existsSync(WRAPPER) && 'Avalon wrapper not present' }, (t) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'avalon-wrap-'));
    t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
    const stub = path.join(tmp, 'stub-llama-server');
    fs.writeFileSync(stub, '#!/bin/bash\nprintf "HIP=%s|MOE=%s|CKPT=%s|ARGS=%s\\n" "${HIP_VISIBLE_DEVICES-UNSET}" "${GGML_CUDA_MOE_ARENA_MARGIN_MB-UNSET}" "${LLAMA_ARG_CTX_CHECKPOINTS-UNSET}" "$*"\n', { mode: 0o755 });
    const copy = path.join(tmp, 'llama-server');
    const src = fs.readFileSync(WRAPPER, 'utf8').replaceAll('/home/kyle/AI/avalon-3f0b124e1-rocm10.2/build/bin/llama-server', stub);
    fs.writeFileSync(copy, src, { mode: 0o755 });

    const run = (args) => execFileSync(copy, args, { encoding: 'utf8', env: { PATH: process.env.PATH } }).trim();

    assert.strictEqual(run(['--list-devices']), 'HIP=UNSET|MOE=UNSET|CKPT=UNSET|ARGS=--list-devices');
    assert.strictEqual(
        run(['-m', 'a.gguf', '-dev', 'ROCm0', '--port', '8097']),
        'HIP=0|MOE=20480|CKPT=4|ARGS=-m a.gguf -dev ROCm0 --port 8097'
    );
    assert.strictEqual(
        run(['-m', 'a.gguf', '-dev', 'ROCm1', '--port', '8097']),
        'HIP=1|MOE=20480|CKPT=4|ARGS=-m a.gguf -dev ROCm0 --port 8097'
    );
    assert.strictEqual(
        run(['-m', 'a.gguf', '--device=ROCm1', '--port', '8097']),
        'HIP=1|MOE=20480|CKPT=4|ARGS=-m a.gguf --device=ROCm0 --port 8097'
    );
});

test('Avalon 1-XTX RAM gate: launchGate refuses when MemAvailable is below ~56 GiB and allows when sufficient', () => {
    const t = topo.build({
        detected: [
            { id: 'ROCm0', description: 'AMD Radeon RX 7900 XTX', totalMib: 24560, freeMib: 24000 },
            { id: 'ROCm1', description: 'AMD Radeon RX 7900 XTX', totalMib: 24560, freeMib: 24000 },
        ],
        hostRamMib: 128 * 1024,
    });
    const needs = { memAvailableMib: 57344, memWhy: 'Avalon Flash-Next IQ3_KS needs ~56 GiB system RAM' };
    const low = topo.launchGate({ rawCommand: '/w/llama-server -m a.gguf -dev ROCm1 --port 8097', needs }, t, { memAvailableMib: 30000 });
    assert.ok(low && low.status === 'unavailable');
    assert.match(low.reason, /56\.0 GiB/);
    const ok = topo.launchGate({ rawCommand: '/w/llama-server -m a.gguf -dev ROCm1 --port 8097', needs }, t, { memAvailableMib: 80000 });
    assert.strictEqual(ok, null);
});
