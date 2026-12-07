'use strict';
// THE DASHBOARD'S OWN ENGINE ACROSS A RESTART (2026-12-07, lib/ownengine.js). Kyle: after a dashboard restart the
// dashboard-launched model died and was not brought back. Synthetic records and processes only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createOwnEngine } = require('../lib/ownengine');

const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ownengine-')), 'logs', 'own-engine.json');
const REC = { pid: 777, origin: null, model: 'Big-IQ3KS.gguf', cards: 'RX 7900 XTX #1 (ROCm0)',
    body: { rawCommand: '/w/fork-1xtx/llama-server -m /m/Big-IQ3KS-00001-of-00002.gguf -c 262144 --port 8097 -dev ROCm0', env: { GGML_X: '1' } } };

test('a record is written, read back and cleared; a record without a command is no record', () => {
    const file = tmp();
    const oe = createOwnEngine({ file });
    assert.equal(oe.read(), null);
    assert.ok(oe.write(REC));
    assert.equal(oe.read().body.rawCommand, REC.body.rawCommand);
    assert.ok(oe.read().at, 'stamped');
    assert.deepEqual(oe.pending().rec.cards, REC.cards);
    assert.equal(oe.clear('stopped'), true);
    assert.equal(oe.clear('again'), false);
    fs.writeFileSync(file, JSON.stringify({ pid: 1, body: {} }));
    assert.equal(oe.read(), null);
    // clearIf: only the engine that ended -- a newer start's record stays
    oe.write({ ...REC, pid: 900 });
    assert.equal(oe.clearIf(777, 'the engine ended'), false);
    assert.equal(oe.read().pid, 900);
    assert.equal(oe.clearIf(900, 'the engine ended'), true);
});

test('a lane-manager borrow is never brought back (its lane is given back at start)', () => {
    const file = tmp();
    const logs = [];
    const oe = createOwnEngine({ file, log: (m) => logs.push(m) });
    oe.write({ ...REC, origin: 'lane-manager' });
    assert.deepEqual(oe.pending(), { rec: null, why: 'lane-manager' });
    assert.equal(fs.existsSync(file), false);
    assert.match(logs.join('\n'), /lane-manager borrow is not brought back/);
});

test('an engine still running from before (its dashboard died without stopping it) is stopped by its own pid, only when its command line is the record\'s', async () => {
    const file = tmp();
    let alive = true;
    const kills = [];
    const argv = ['/opt/fork/build/bin/llama-server', '-m', '/m/Big-IQ3KS-00001-of-00002.gguf', '-c', '262144', '-dev', 'ROCm0'];   // the wrapper exec'd the real binary
    const oe = createOwnEngine({ file, pidAlive: () => alive, readCmdline: () => argv, kill: (pid, sig) => { kills.push([pid, sig]); if (sig === 'SIGTERM') alive = false; }, sleep: async () => {} });
    assert.equal(await oe.stopOrphan(REC), 'stopped');
    assert.deepEqual(kills, [[777, 'SIGTERM']]);
    // another program on that pid now: left alone
    alive = true; kills.length = 0;
    const other = createOwnEngine({ file, pidAlive: () => true, readCmdline: () => ['/usr/bin/vim', 'notes.txt'], kill: (p, s) => kills.push([p, s]), sleep: async () => {} });
    assert.equal(await other.stopOrphan(REC), 'foreign');
    assert.deepEqual(kills, []);
    // dead: nothing to do
    const dead = createOwnEngine({ file, pidAlive: () => false, kill: (p, s) => kills.push([p, s]) });
    assert.equal(await dead.stopOrphan(REC), 'none');
    assert.deepEqual(kills, []);
});

test('server4.js: the record is written at the spawn and kept only through a shutdown; any other end clears it; a start brings it back through /api/start', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'server4.js'), 'utf8');
    const start = src.indexOf("req.url === '/api/start' && req.method === 'POST'");
    const seg = src.slice(start, src.indexOf('--- STOP SERVER ---', start));
    assert.ok(seg.indexOf('ownEngine.write(') > seg.indexOf('spawnLlamaProcess('), 'written once the engine is spawned');
    assert.match(seg, /rawCommand: formatCommand\(command, args\)/, 'the final command line: the card it picked, its port');
    // the shutdown handler marks the engine as dying with the dashboard before it kills it
    const sh = src.slice(src.indexOf('const shutdownHandler = async () => {'));
    assert.ok(sh.indexOf('shuttingDown = true') < sh.indexOf('llamaProcess.kill()'));
    // the close handler clears it unless shutting down; Stop clears it
    const close = src.slice(src.indexOf('const deadPid = proc.pid;'), src.indexOf('const deadPid = proc.pid;') + 700);
    assert.match(close, /setTimeout\(\(\) => \{\s*\n\s*if \(shuttingDown\) return;\s*\n\s*ownEngine\.clearIf\(deadPid, 'the engine ended'\)/, 'deferred: pm2 signals the engine and us together');
    const stop = src.slice(src.indexOf('function stopOwnEngine() {'), src.indexOf('function stopOwnEngine() {') + 600);
    assert.match(stop, /ownEngine\.clear\('stopped'\)/);
    // at start: pending BEFORE the plugins start (their onStart keeps the Chat hold), then replayed through /api/start
    const lst = src.slice(src.indexOf('const toRelaunch = ownEngine.pending().rec;'));
    assert.ok(lst.indexOf("ownEngine.setStatus({ state: 'pending'") < lst.indexOf('plugins.startTimers()'));
    assert.ok(lst.indexOf('plugins.startTimers()') < lst.indexOf('relaunchOwnEngine(toRelaunch)'));
    const rl = src.slice(src.indexOf('async function relaunchOwnEngine('), src.indexOf('function stopOwnEngine() {'));
    assert.match(rl, /fetch\(`http:\/\/127\.0\.0\.1:\$\{PORT\}\/api\/start`/, 'every guard a start has');
    assert.doesNotMatch(rl, /force:\s*true|allowUnavailable:\s*true|allowBuildMismatch:\s*true/, 'never forced');
    assert.match(src, /launchState: \(\) => \(\{[^}]*relaunch: ownEngine\.status\(\)\.state === 'pending'/);
});
