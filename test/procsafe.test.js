'use strict';
// lib/procsafe.js (2026-12-09): reading another process's /proc/<pid>/cmdline waits for its memory-map lock, which a busy
// 26 GB llama-server held for over an hour; read in the dashboard's own thread (laneprocs' scan of every process, every 15 s)
// that froze the whole server (Kyle's passphrase got no answer). Big processes are read in a child under a deadline.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const P = require('../lib/procsafe.js');

test.beforeEach(() => P._reset());

test('a small process is read directly (no child): our own command line', () => {
    let spawned = 0;
    const raw = P.readCmdline(process.pid, { spawn: () => { spawned++; return { status: 1 }; } });
    assert.ok(raw && raw.includes('\0') && /node/.test(raw), 'our own argv');
    assert.strictEqual(spawned, 0);
    assert.strictEqual(P.readCmdline(2 ** 30, {}), null, 'no such process: null');
});

test('a big process is read through a child under a deadline; one that does not answer is skipped for a while, then tried again', () => {
    let t = 1000;
    const calls = [];
    const timedOut = (cmd, args, o) => { calls.push([cmd, args[0], o.timeout, o.killSignal]); return { error: Object.assign(new Error('spawnSync cat ETIMEDOUT'), { code: 'ETIMEDOUT' }), signal: 'SIGKILL', status: null }; };
    const opts = { rss: 26e9, now: () => t, spawn: timedOut, timeoutMs: 600, skipMs: 300000 };
    assert.strictEqual(P.readCmdline(4242, opts), null, 'it never answered');
    assert.deepStrictEqual(calls[0].slice(0, 1), ['cat']);
    assert.match(calls[0][1], /4242\/cmdline$/);
    assert.strictEqual(calls[0][2], 600);
    assert.strictEqual(calls[0][3], 'SIGKILL', 'the wait is killable');
    t += 10000;
    assert.strictEqual(P.readCmdline(4242, opts), null);
    assert.strictEqual(calls.length, 1, 'not read again while it is skipped (one stuck read, not one per scan)');
    t += 300000;
    P.readCmdline(4242, { ...opts, spawn: (c, a, o) => { calls.push('again'); return { status: 0, stdout: 'llama-server\0-m\0x.gguf\0' }; } });
    assert.strictEqual(calls.length, 2, 'after the skip, tried again');
    const ok = P.readCmdline(4243, { ...opts, spawn: () => ({ status: 0, stdout: 'llama-server\0-m\0x.gguf\0' }) });
    assert.strictEqual(ok, 'llama-server\0-m\0x.gguf\0', 'a big process that answers is read');
});

test('the real thing: a command line that never answers (a FIFO nobody writes) is given up on at the deadline, the loop is not held', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'procsafe-'));
    const dir = path.join(root, '777');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'stat'), '777 (llama-server) R 1 777 777 0 -1 4194304 1 0 0 0 1 1 0 0 20 0 46 0 1 100000000000 6000000 1');
    execFileSync('mkfifo', [path.join(dir, 'cmdline')]);
    const t0 = Date.now();
    const raw = P.readCmdline(777, { procRoot: root, timeoutMs: 300 });   // 6,000,000 pages resident: a big one
    const took = Date.now() - t0;
    assert.strictEqual(raw, null);
    assert.ok(took >= 250 && took < 3000, `returned at the deadline (${took} ms)`);
    assert.ok(P._stuck.has(777), 'and remembered as stuck');
    fs.rmSync(root, { recursive: true, force: true });
});

test('the readers that scan or poll processes go through it (laneprocs, own engine, hipfire, the bench plugin\'s scans)', () => {
    const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
    assert.match(read('lib/laneprocs.js'), /procSafe\.readCmdline\(/);
    assert.doesNotMatch(read('lib/laneprocs.js'), /readFileSync\(`\/proc\/\$\{d\}\/cmdline`/);
    assert.match(read('lib/ownengine.js'), /procsafe'\)\.readCmdline/);
    assert.match(read('lib/hipfire.js'), /procsafe'\)\.readCmdline/);
    assert.match(read('plugins/bench/lib/codebench.js'), /lib\/procsafe'\)\.readCmdline/);
    assert.match(read('plugins/bench/lib/sweep.js'), /lib\/procsafe'\)\.readCmdline/);
});
