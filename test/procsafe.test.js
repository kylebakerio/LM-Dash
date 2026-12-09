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

function fakeProc() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'procsafe-'));
    const mk = (pid, state, rssPages, cmd) => {
        const dir = path.join(root, String(pid));
        fs.mkdirSync(path.join(dir, 'fdinfo'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'stat'), `${pid} (x) ${state} 1 ${pid} ${pid} 0 -1 4194304 1 0 0 0 1 1 0 0 20 0 1 0 1 100000000 ${rssPages} 1`);
        if (cmd == null) { execFileSync('mkfifo', [path.join(dir, 'cmdline')]); execFileSync('mkfifo', [path.join(dir, 'environ')]); execFileSync('mkfifo', [path.join(dir, 'status')]); execFileSync('mkfifo', [path.join(dir, 'fdinfo', '5')]); }
        else { fs.writeFileSync(path.join(dir, 'cmdline'), cmd); fs.writeFileSync(path.join(dir, 'status'), 'VmRSS:\t 1234 kB\n'); fs.writeFileSync(path.join(dir, 'fdinfo', '5'), 'drm-pdev:\t0000:0b:00.0\ndrm-memory-vram:\t1048576 KiB\n'); }
    };
    mk(100, 'S', 500, 'python3\0queue_runner.py\0--lane\0local-gpu\0');
    mk(200, 'R', 6000000, null);   // 24 GB resident, never answers: a model server holding its memory-map lock
    mk(300, 'D', 100, null);       // under the size line, but uninterruptible: a server the GPU driver is tearing down
    mk(400, 'Z', 0, 'gone\0');
    return root;
}

test('every reader that could wait on a stuck process is bounded and then skips it: the scan, the fdinfo, ps and pgrep stand-ins, the status/environ reads', () => {
    P._reset();
    const root = fakeProc();
    const t0 = Date.now();
    const procs = P.scanProcs({ procRoot: root, timeoutMs: 250 });
    const first = Date.now() - t0;
    assert.ok(first < 3000, `the first scan waits at most a deadline per stuck process (${first} ms)`);
    assert.deepStrictEqual(procs.map((p) => [p.pid, p.cmd === '' ? 'no-cmd' : 'cmd']).sort((a, b) => a[0] - b[0]), [[100, 'cmd'], [200, 'no-cmd'], [300, 'no-cmd'], [400, 'no-cmd']], 'a stuck process stays in the table with no command; a zombie has none');
    assert.ok(P._stuck.has(200) && P._stuck.has(300), 'both remembered');
    // from now on nothing waits on them: every reader answers at once
    const t1 = Date.now();
    P.scanProcs({ procRoot: root, timeoutMs: 250 });
    assert.deepStrictEqual(P.readFdinfos(200, { procRoot: root }), []);
    assert.strictEqual(P.readProcFile(300, 'environ', { procRoot: root }), null);
    assert.strictEqual(P.readProcFile(200, 'status', { procRoot: root }), null);
    assert.deepStrictEqual(P.processArgs({ procRoot: root }), ['python3 queue_runner.py --lane local-gpu']);
    assert.deepStrictEqual(P.pgrepLines('queue_runner', { procRoot: root }), ['100 python3 queue_runner.py --lane local-gpu']);
    assert.ok(Date.now() - t1 < 300, `skipped, not waited on (${Date.now() - t1} ms)`);
    // a quiet process is read directly: its GPU memory and status are there
    assert.strictEqual(P.readFdinfos(100, { procRoot: root }).length, 1);
    assert.match(P.readProcFile(100, 'status', { procRoot: root }), /VmRSS/);
    fs.rmSync(root, { recursive: true, force: true });
});

test('a stuck process\'s fdinfo and environ alone (no scan before) are bounded too', () => {
    P._reset();
    const root = fakeProc();
    const t0 = Date.now();
    assert.deepStrictEqual(P.readFdinfos(200, { procRoot: root, timeoutMs: 250 }), []);
    assert.ok(Date.now() - t0 < 3000);
    P._reset();
    const t1 = Date.now();
    assert.strictEqual(P.readProcFile(300, 'environ', { procRoot: root, timeoutMs: 250 }), null);
    assert.ok(Date.now() - t1 < 3000);
    fs.rmSync(root, { recursive: true, force: true });
});

test('an API route that reads the process table answers at once while a model server will not answer (the first request pays one deadline at most)', async () => {
    P._reset();
    const root = fakeProc();
    const http = require('http');
    const srv = http.createServer((req, res) => { const n = P.scanProcs({ procRoot: root, timeoutMs: 250 }).length; res.end(String(n)); });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const get = () => new Promise((resolve, reject) => { const t = Date.now(); http.get(`http://127.0.0.1:${srv.address().port}/`, (res) => { let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ ms: Date.now() - t, body: b })); }).on('error', reject); });
    const a = await get(), b = await get(), c = await get();
    srv.close();
    assert.strictEqual(a.body, '4');
    assert.ok(a.ms < 3000, `first ${a.ms} ms`);
    assert.ok(b.ms < 250 && c.ms < 250, `then at once (${b.ms}, ${c.ms} ms)`);
    fs.rmSync(root, { recursive: true, force: true });
});

test('no code reads another process\'s command line, environment, maps or status, or runs ps / pgrep -f, outside procsafe', () => {
    const root = path.join(__dirname, '..');
    const files = [];
    const walk = (dir) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { if (e.name === 'node_modules' || e.name === 'test' || e.name.startsWith('.') || /\.bak/.test(e.name)) continue; const f = path.join(dir, e.name); if (e.isDirectory()) { if (['lib', 'plugins', 'ui'].includes(path.relative(root, dir).split(path.sep)[0] || e.name) || dir === root) walk(f); } else if (/\.js$/.test(e.name)) files.push(f); } };
    walk(root);
    const bad = [];
    for (const f of files) {
        if (/lib\/procsafe\.js$/.test(f)) continue;
        const src = fs.readFileSync(f, 'utf8').split('\n');
        src.forEach((line, i) => {
            if (/^\s*(\/\/|\*)/.test(line)) return;
            if (/readFileSync\([^)]*['"`/]proc['"`/][^)]*\b(cmdline|environ|maps|smaps|status|mem)\b/.test(line) || /\/proc\/\$\{[^}]+\}\/(cmdline|environ|maps|smaps|status|mem)/.test(line)) bad.push(`${path.relative(root, f)}:${i + 1}: ${line.trim().slice(0, 100)}`);
            if (/(execFileSync|spawnSync|execFile|spawn)\(\s*['"]ps['"]|(spawnSync|execFileSync|execFile|spawn)\(\s*['"]pgrep['"][^)]*-[a-z]*f/.test(line)) bad.push(`${path.relative(root, f)}:${i + 1}: ${line.trim().slice(0, 100)}`);
        });
    }
    assert.deepStrictEqual(bad, [], 'route these through lib/procsafe.js');
});
