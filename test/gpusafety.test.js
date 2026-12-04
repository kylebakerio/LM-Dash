'use strict';
// What a dashboard restart / "probe now" may do while the queue has work on this machine's cards (lib/gpusafety.js,
// lib/deviceprobe.js hardBusy; 2026-10-17). Nothing here runs a binary or kills a process.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const g = require('../lib/gpusafety');
const { createDeviceCache } = require('../lib/deviceprobe');

// The process table of 2026-10-17 01:30, trimmed: the local-gpu lane serving Strata 0.1.44.1 on 18080 behind the
// agent proxy on 127.0.0.1:8080, two idle local runners, the laptop lane, the dashboard and its monitor.py.
const P = (pid, ppid, cmd) => ({ pid, ppid, cmd });
const PROCS = [
    P(1468, 1, 'PM2 v7.0.3: God Daemon (/home/kyle/.pm2)'),
    P(227397, 1468, 'python3 /home/kyle/code/codebench/tools/queue_runner.py --lane local-rocm1'),
    P(227525, 1468, 'python3 /home/kyle/code/codebench/tools/queue_runner.py --lane local-xtx'),
    P(332738, 1468, 'python3 /home/kyle/code/codebench/tools/queue_runner.py --lane local-gpu'),
    P(3565284, 332738, '/home/kyle/AI/Strata/.venv/bin/python serve/server.py --engine strata --config /home/kyle/AI/Strata-0.1.44.1/x.json --port 18080'),
    P(3565398, 3565284, '/home/kyle/AI/Strata-0.1.44.1/engine/strata --serve --pack /p'),
    P(3567309, 332738, 'node /home/kyle/code/codebench/tools/record-proxy.js --listen 8080 --upstream 18080 --tap 18090'),
    P(3567335, 332738, 'flock /tmp/codebench-lldash.lock timeout 259200 python3 /home/kyle/code/codebench/harness/run.py --runner opencode'),
    P(476515, 1468, 'python3 /home/kyle/code/codebench/tools/queue_runner.py --lane laptop-4090'),
    P(2977351, 476515, 'node /home/kyle/code/codebench/tools/record-proxy.js --listen 18480 --upstream 18180'),
    P(2151007, 1468, 'node /home/kyle/AI/experiment-1/dashboard/server4.js'),
    P(2151039, 2151007, 'python3 monitor.py'),
];

// localQueueWork / hardBusyReason moved with their tests to plugins/bench (test/cardguard.test.js), 2026-11-26.

test('portCleanupTargets: the queue\'s proxy on 8080 is never killed; an orphaned model server is; monitor.py only on 8081', () => {
    // today: 8080 is the local-gpu lane's record proxy
    assert.deepStrictEqual(g.portCleanupTargets({ listenerPids: [3567309], procs: PROCS, allow: g.MODEL_SERVER, selfPid: 1 }).kill, []);
    // a llama-server the queue started (under the runner) on 8080: spared, with its runner named
    const queued = [...PROCS, P(4000, 332738, '/home/kyle/AI/llama-official/llama.cpp-moecache/build-all/bin/llama-server -m /m.gguf --port 8080')];
    const r = g.portCleanupTargets({ listenerPids: [4000], procs: queued, allow: g.MODEL_SERVER, selfPid: 1 });
    assert.deepStrictEqual(r.kill, []);
    assert.match(r.spare[0].why, /^under python3 \/home\/kyle\/code\/codebench\/tools\/queue_runner\.py \(pid 332738\)$/);
    // a battery's own server (under run.py, outside the queue): spared
    const battery = [P(5000, 1, 'flock /tmp/codebench-lldash.lock python3 /home/kyle/code/codebench/harness/run.py'), P(5001, 5000, '/x/build-all/bin/llama-server --port 8080')];
    assert.deepStrictEqual(g.portCleanupTargets({ listenerPids: [5001], procs: battery, allow: g.MODEL_SERVER, selfPid: 1 }).kill, []);
    // what an old dashboard left behind: killed
    const orphans = [P(6000, 1, '/x/build-all/bin/llama-server -m /m.gguf --port 8080'), P(6001, 1, '/home/kyle/AI/Strata-0.1.44.1/queue-serve.sh /c.json --port 8080'),
        P(6002, 1, '/venv/bin/python serve/server.py --engine strata --config /c.json --port 8080')];
    assert.deepStrictEqual(g.portCleanupTargets({ listenerPids: [6000, 6001, 6002], procs: orphans, allow: g.MODEL_SERVER, selfPid: 1 }).kill, [6000, 6001, 6002]);
    // something else on the port (a user's tool): left alone
    assert.deepStrictEqual(g.portCleanupTargets({ listenerPids: [7000], procs: [P(7000, 1, 'python3 -m http.server 8080')], allow: g.MODEL_SERVER, selfPid: 1 }).spare.map((x) => x.why), ['not a process this dashboard starts']);
    // 8081: a monitor.py whose dashboard is still alive is that dashboard's (2026-12-03: a second install's startup killed the lab's), never killed;
    // an orphaned one (its dashboard gone: re-parented to init) is; a model server, no; itself, never
    assert.deepStrictEqual(g.portCleanupTargets({ listenerPids: [2151039], procs: PROCS, allow: g.MONITOR, selfPid: 1 }).kill, []);
    assert.deepStrictEqual(g.portCleanupTargets({ listenerPids: [2151039], procs: PROCS.map((p) => (p.pid === 2151039 ? P(2151039, 1, p.cmd) : p)), allow: g.MONITOR, selfPid: 1 }).kill, [2151039]);
    assert.deepStrictEqual(g.portCleanupTargets({ listenerPids: [6000], procs: orphans, allow: g.MONITOR, selfPid: 1 }).kill, []);
    assert.deepStrictEqual(g.portCleanupTargets({ listenerPids: [42], procs: [P(42, 1, 'python3 monitor.py')], allow: g.MONITOR, selfPid: 42 }).kill, []);
});

test('portCleanupTargets: never another live dashboard\'s process; a stale monitor only when it is this install\'s (its working directory is ours)', () => {
    // 2026-12-03: a test copy of the dashboard started from another directory and its startup killed the lab dashboard's monitor.py on 8081
    const lab = '/home/kyle/AI/experiment-1/dashboard', copy = '/tmp/scratch/home/lldash';
    const procs = [P(1468, 1, 'PM2 v7.0.3: God Daemon (/home/kyle/.pm2)'), P(100, 1468, `node ${lab}/server4.js`), P(101, 100, 'python3 monitor.py'),
        P(200, 1, `node ${copy}/server4.js`), P(300, 1, 'python3 monitor.py'), P(301, 1, 'python3 monitor.py'), P(302, 1, 'python3 monitor.py'),
        P(400, 100, '/x/build-all/bin/llama-server -m /m.gguf --port 8080')];
    const cwd = { 101: lab, 300: copy, 301: lab, 302: null };
    const cwdOf = (pid) => { if (cwd[pid] == null) throw new Error('EACCES'); return cwd[pid]; };
    // the copy (pid 200, its own dir) starting while the lab's dashboard runs
    const mine = g.portCleanupTargets({ listenerPids: [101, 300, 301, 302], procs, allow: g.MONITOR, selfPid: 200, ownDir: copy, cwdOf });
    assert.deepStrictEqual(mine.kill, [300], 'only its own stale monitor');
    assert.deepStrictEqual(mine.spare.map((x) => [x.pid, x.why]), [
        [101, 'belongs to the live dashboard pid 100 (node /home/kyle/AI/experiment-1/dashboard/server4.js)'],
        [301, `another install's (${lab})`], [302, 'another install\'s (working directory unreadable)']]);
    // the lab restarting: its old monitor (orphaned, its dir) goes; the copy's monitor stays
    assert.deepStrictEqual(g.portCleanupTargets({ listenerPids: [300, 301], procs, allow: g.MONITOR, selfPid: 999, ownDir: lab, cwdOf }).kill, [301]);
    // 8080: a model server under a live dashboard (another install's, or this one's still running) is never touched
    assert.deepStrictEqual(g.portCleanupTargets({ listenerPids: [400], procs, allow: g.MODEL_SERVER, selfPid: 200 }).spare.map((x) => x.why), ['belongs to the live dashboard pid 100 (node /home/kyle/AI/experiment-1/dashboard/server4.js)']);
});

test('cleanupPortSafely: the monitor\'s port compares working directories (read from /proc unless given)', async () => {
    const killed = [];
    const plan = await g.cleanupPortSafely(8081, g.MONITOR, {
        listeners: async () => [10, 11], procs: () => [P(10, 1, 'python3 monitor.py'), P(11, 1, 'python3 monitor.py')], kill: (pid) => killed.push(pid), selfPid: 1,
        ownDir: '/a/dash', cwdOf: (pid) => (pid === 10 ? '/a/dash' : '/b/dash'),
    });
    assert.deepStrictEqual([killed, plan.spare.map((s) => s.pid)], [[10], [11]]);
});

test('cleanupPortSafely: kills only the planned pids', async () => {
    const killed = [];
    const plan = await g.cleanupPortSafely(8080, g.MODEL_SERVER, {
        listeners: async () => [3567309, 6000], procs: () => [...PROCS, P(6000, 1, '/x/llama-server --port 8080')], kill: (pid) => killed.push(pid), selfPid: 1,
    });
    assert.deepStrictEqual([killed, plan.spare.map((s) => s.pid)], [[6000], [3567309]]);
    const none = await g.cleanupPortSafely(8080, g.MODEL_SERVER, { listeners: async () => [], procs: () => { throw new Error('not read'); }, kill: () => killed.push('x') });
    assert.deepStrictEqual([none, killed.length], [{ kill: [], spare: [] }, 1]);
});

test('device cache: while the queue has work on the cards nothing probes -- not "probe now", not boot, not a reader', async () => {
    const st = { calls: 0, hard: 'queue item 1076 is running on lane local-gpu', soft: null };
    const cache = createDeviceCache({ probe: async () => { st.calls++; return [{ id: 'ROCm0', description: 'AMD Radeon RX 7900 XTX' }]; }, busy: () => st.soft, hardBusy: () => st.hard, now: () => 1e6 });
    const r = await cache.request('/all', { refresh: true });
    assert.deepStrictEqual([r.probed, r.refused, st.calls], [false, true, 0]);
    assert.match(r.error, /not probed: queue item 1076/);
    assert.strictEqual((await cache.request('/all', { boot: true })).refused, true);
    assert.strictEqual((await cache.request('/all')).refused, false, 'a plain read is served from the cache, not "refused"');
    assert.strictEqual(cache.touch('/all'), false);
    assert.strictEqual(st.calls, 0);
    // the queue lets go: "probe now" probes even with the soft rule saying busy; a plain read follows the soft rule
    st.hard = null; st.soft = 'a model launched from this dashboard is loaded';
    assert.strictEqual((await cache.request('/all')).probed, false);
    assert.strictEqual((await cache.request('/all', { refresh: true })).probed, true);
    assert.strictEqual(st.calls, 1);
});

test('server4.js: startup runs no device probe, no --help, and no fuser -k (source check)', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'server4.js'), 'utf-8');
    // the code of initServer, comments taken out (they say what used to be here)
    const init = src.slice(src.indexOf('async function initServer()'), src.indexOf('initServer().catch')).split('\n').map((l) => l.replace(/^\s*\/\/.*$/, '')).join('\n');
    assert.ok(init.length > 1000, 'found initServer');
    assert.doesNotMatch(init, /deviceCache\.request\(|deviceCache\.touch\(|--help|--list-devices|probeDevices\(/);
    assert.doesNotMatch(src.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n'), /fuser/, 'no fuser call anywhere (comments aside)');
    assert.match(init, /gpuSafety\.cleanupPortSafely\(port, allow, port === 8081 \? \{ ownDir: __dirname \} : \{\}\)/);
    // every other probe goes through the cache, which asks hardBusy first; /api/flags asks it too
    assert.match(src, /createDeviceCache\(\{[^}]*hardBusy: \(\) => queueHardBusy\(\)/);
    assert.match(src, /const flagsBusy = queueHardBusy\(\) \|\|/);
    assert.strictEqual((src.match(/\['--list-devices'\]/g) || []).length, 1, 'one --list-devices call site: probeDevices, run only by the cache');
    assert.strictEqual((src.match(/\['--help'\]/g) || []).length, 1, 'one --help call site: /api/flags, behind queueHardBusy');
});
