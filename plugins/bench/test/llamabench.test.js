// plugins/bench/lib/llamabench.js (2026-11-26, moved from server4.js): the llama-bench runner -- its argument line, the
// matrix chaining run to run, the transcript (the `bench` event, bench-history.log), the sampler hold, the refusals.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { createLlamaBench } = require('../lib/llamabench');
const { need } = require('./dash');   // the LM-Dash checkout under test
const { tokenizeCommand } = need('lib/cmdline');

function fakeChild() {
    const c = new EventEmitter();
    c.stdout = new EventEmitter();
    c.stderr = new EventEmitter();
    c.killed = [];
    c.kill = (sig) => { c.killed.push(sig || 'SIGTERM'); };
    return c;
}

function harness(t, { ownServer = false } = {}) {
    const logsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'llamabench-'));
    t.after(() => fs.rmSync(logsDir, { recursive: true, force: true }));
    const h = { events: [], spawned: [], holds: 0, stopped: 0, own: ownServer, logsDir };
    h.bench = createLlamaBench({
        logsDir,
        serverBinary: (build) => (build === 'next' ? '/b/next/llama-server' : '/b/main/llama-server'),
        recordSamples: () => {
            h.holds++;
            const series = [{ t: 1 }, { t: 2 }];
            return { samples: () => series, stop: () => { h.stopped++; return series; } };
        },
        broadcast: (v) => h.events.push(v),
        ownServer: () => h.own,
        tokenize: tokenizeCommand,
        spawn: (bin, args) => { const c = fakeChild(); h.spawned.push({ bin, args, c }); return c; },
    });
    return h;
}

test('a run: llama-bench of the chosen build, its flags in order; output lines stream, the end is told', async (t) => {
    const h = harness(t);
    const out = h.bench.start({ build: 'next', modelPath: '/m/a.gguf', fa: true, cacheK: 'q8_0', cacheV: 'q8_0', nPrompt: 512, nGen: 0,
                                depths: '0,8192', reps: 5, devices: 'ROCm0', extraArgs: '--mmap 0 -t "4"' });
    assert.equal(out.status, 200);
    const { bin, args, c } = h.spawned[0];
    assert.equal(bin, '/b/next/llama-bench');
    assert.deepEqual(args, ['-m', '/m/a.gguf', '-fa', '1', '-ctk', 'q8_0', '-ctv', 'q8_0', '-p', '512', '-n', '0', '-d', '0,8192', '-r', '5', '-dev', 'ROCm0', '--mmap', '0', '-t', '4']);
    assert.equal(out.body.command, `${bin} ${args.join(' ')}`);
    assert.equal(h.bench.running(), true);
    assert.equal(h.holds, 1, 'the sampler is held while the run is in flight');
    assert.deepEqual(h.bench.status().samples, [{ t: 1 }, { t: 2 }]);

    c.stdout.emit('data', Buffer.from('| model | pp512 |\n| a | 100'));
    c.stderr.emit('data', Buffer.from('0 |\r\n'));
    c.emit('exit', 0, null);
    c.emit('error', new Error('late'));   // a second end is ignored
    assert.equal(h.bench.running(), false);
    assert.equal(h.stopped, 1);
    const lines = h.events.filter((e) => 'line' in e).map((e) => e.line);
    assert.ok(lines.includes('| model | pp512 |') && lines.includes('| a | 1000 |'), lines.join('\n'));
    assert.equal(lines.at(-1), '[bench] exited with code 0');
    assert.deepEqual(h.events.filter((e) => 'done' in e), [{ done: '0' }]);
    const st = h.bench.status();
    assert.equal(st.currentLabel, '');
    assert.deepEqual(st.samples, [{ t: 1 }, { t: 2 }], 'the finished run\'s series is kept');
    await h.bench.flushed();
    const hist = fs.readFileSync(path.join(h.logsDir, 'bench-history.log'), 'utf-8');
    assert.match(hist, /\$ \/b\/next\/llama-bench -m \/m\/a.gguf/);
    assert.match(hist, /\[bench\] exited with code 0\n$/);
});

test('a raw run line follows the resolved -m verbatim', (t) => {
    const h = harness(t);
    h.bench.start({ modelPath: '/m/a.gguf', rawArgs: ' -p 0 -n 128 --override-kv "a=str:b c" ', fa: true });
    assert.equal(h.spawned[0].bin, '/b/main/llama-bench');
    assert.deepEqual(h.spawned[0].args, ['-m', '/m/a.gguf', '-p', '0', '-n', '128', '--override-kv', 'a=str:b c']);
});

test('a matrix chains run to run; dequeue drops a waiting run; a model launched mid-matrix aborts the rest', (t) => {
    const h = harness(t);
    const out = h.bench.start({ queue: [{ modelPath: '/m/a', label: 'one' }, { modelPath: '/m/a', label: 'two' }, { modelPath: '/m/a', label: 'three' }, { modelPath: '/m/a', label: 'four' }] });
    assert.deepEqual([out.status, out.body.queued], [200, 3]);
    assert.equal(h.bench.status().currentLabel, 'one');
    assert.deepEqual(h.bench.dequeue('three'), { removed: 1, queueRemaining: 2 });
    h.spawned[0].c.emit('exit', 0, null);
    assert.equal(h.spawned.length, 2);
    assert.equal(h.bench.status().currentLabel, 'two');
    const st = h.bench.status();
    assert.deepEqual([st.queueRemaining, st.queueTotal], [1, 4]);
    // numbered total - remaining, as server4.js did: the dequeued run counts as taken
    assert.ok(h.events.some((e) => e.line === '===== llama-bench 3/4: two ====='));
    h.own = true;
    h.spawned[1].c.emit('exit', 1, null);
    assert.equal(h.spawned.length, 2, 'no third run');
    assert.ok(h.events.some((e) => e.line === '[matrix] a model was launched mid-matrix -- aborting remaining runs'));
    assert.deepEqual(h.events.filter((e) => 'done' in e), [{ done: '0' }, { done: '1' }]);
    assert.equal(h.bench.status().queueRemaining, 0);
});

test('a queued config that throws (an unknown build) aborts the matrix without throwing out of the exit handler', (t) => {
    const logsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'llamabench-'));
    t.after(() => fs.rmSync(logsDir, { recursive: true, force: true }));
    const events = [], children = [];
    let calls = 0;
    const bench = createLlamaBench({ logsDir, serverBinary: () => { if (calls++) throw new Error('No valid llama-server builds configured'); return '/b/llama-server'; },
                                     recordSamples: () => ({ samples: () => [], stop: () => [] }), broadcast: (v) => events.push(v),
                                     ownServer: () => false, tokenize: tokenizeCommand,
                                     spawn: () => { const c = fakeChild(); children.push(c); return c; } });
    bench.start({ queue: [{ modelPath: '/m/a', label: 'x' }, { modelPath: '/m/a', label: 'y' }] });
    assert.doesNotThrow(() => children[0].emit('exit', 0, null));
    assert.ok(events.some((e) => e.line === '[matrix] aborted: No valid llama-server builds configured'));
    assert.equal(children.length, 1);
    assert.equal(bench.status().queueRemaining, 0);
});

test('refusals: a run in flight, a model loaded, a bad matrix, no model', (t) => {
    const h = harness(t);
    assert.deepEqual(h.bench.start({}).status, 400);
    assert.deepEqual(h.bench.start({ queue: [] }).status, 400);
    assert.deepEqual(h.bench.start({ queue: [{ label: 'no model' }] }).status, 400);
    assert.equal(h.bench.start({ modelPath: '/m/a' }).status, 200);
    assert.equal(h.bench.start({ modelPath: '/m/a' }).status, 409);
    const busy = harness(t, { ownServer: true });
    assert.match(busy.bench.start({ modelPath: '/m/a' }).body.error, /Stop the running model first/);
    assert.equal(busy.spawned.length, 0);
});

test('stop cancels the queue and SIGTERMs the run; kill (shutdown) ends it; clear / restore / reload / note', async (t) => {
    const h = harness(t);
    h.bench.start({ queue: [{ modelPath: '/m/a', label: 'one' }, { modelPath: '/m/a', label: 'two' }] });
    h.bench.stop();
    assert.deepEqual(h.spawned[0].c.killed, ['SIGTERM']);
    h.spawned[0].c.emit('exit', null, 'SIGTERM');
    assert.equal(h.spawned.length, 1);
    assert.deepEqual(h.events.filter((e) => 'done' in e), [{ done: 'signal' }]);
    h.bench.note(['| sweep | table |', 42]);
    await h.bench.flushed();
    const before = h.bench.status().output.length;
    assert.ok(before > 3);
    h.bench.clear();
    assert.equal(h.bench.status().output.length, 0);
    const restored = await h.bench.restore();
    assert.equal(restored.length, before);
    assert.equal(restored.at(-1), '42');
    h.bench.clear();
    await h.bench.reload();
    assert.equal(h.bench.status().output.length, before);
    h.bench.start({ modelPath: '/m/a' });
    h.bench.kill();
    assert.equal(h.spawned[1].c.killed.length, 1);
});
