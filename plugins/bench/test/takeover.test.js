'use strict';
// Taking a lane's card for Chat (lib/takeover.js, 2026-11-27): what a lane's engine is, the relaunch command (its card
// named physically, its own port, its engine variables), and the take-over itself over a temp bench.sqlite -- hold the
// lane before stopping, queue what codebench's tool says was left ahead of the lane's first pending item, give back
// only a lane still held. codebench's tool and /proc are stubs; nothing here starts a process or opens a port.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { need } = require('./dash');
const { createQueue } = require('../lib/queue.js');
const T = require('../lib/takeover.js');
const { tokenizeCommand } = need('lib/cmdline.js');

// what ran (/proc cmdline: the runner added --port); the item's launch_cmd is the same without it
const AVALON = ['/home/u/AI/avalon-762a3dae8-rocm10.1/build/bin/llama-server', '-m', '/data/models/Q/Qwen3.8-Flash-Next-Avalon-IQ3KS-00001-of-00033.gguf',
    '-c', '262144', '-fa', 'on', '-ctk', 'q8_0', '-ctv', 'q8_0', '-dev', 'ROCm0', '--metrics', '--port', '18082'];
const LAUNCH_CMD = AVALON.slice(0, -2).join(' ');

test('relaunch: -dev ROCm0 under HIP_VISIBLE_DEVICES=1 is ROCm1; its own port; only the engine variables go along', () => {
    const r = T.relaunchCommand(AVALON, { HIP_VISIBLE_DEVICES: '1', GGML_CUDA_MOE_ARENA_MARGIN_MB: '8192', LLAMA_ARG_CTX_CHECKPOINTS: '4', LLAMA_ARG_PORT: '9' }, { port: 8180 });
    assert.strictEqual(r.ok, true);
    const argv = tokenizeCommand(r.rawCommand);
    assert.strictEqual(argv[argv.indexOf('-dev') + 1], 'ROCm1');
    assert.deepStrictEqual(argv.slice(-2), ['--port', '8180']);
    assert.strictEqual(argv.filter((a) => a === '--port').length, 1, 'the lane\'s port is gone');
    assert.deepStrictEqual(r.env, { GGML_CUDA_MOE_ARENA_MARGIN_MB: '8192', LLAMA_ARG_CTX_CHECKPOINTS: '4' });
});

test('relaunch: no -dev but a visibility variable names the cards; numbers out of range, ids and two kinds are refused', () => {
    const base = ['/b/llama-server', '-m', '/m/x.gguf'];
    assert.deepStrictEqual(T.physicalArgs(base, { HIP_VISIBLE_DEVICES: '0,1' }).argv.slice(-2), ['-dev', 'ROCm0,ROCm1']);
    assert.deepStrictEqual(T.physicalArgs(base, {}).argv, base, 'nothing to translate');
    assert.match(T.physicalArgs([...base, '-dev', 'ROCm1'], { HIP_VISIBLE_DEVICES: '1' }).error, /not one of the cards/);
    assert.match(T.physicalArgs(base, { CUDA_VISIBLE_DEVICES: 'GPU-1234' }).error, /other than their number/);
    assert.match(T.physicalArgs(base, { CUDA_VISIBLE_DEVICES: '0', HIP_VISIBLE_DEVICES: '1' }).error, /both ROCm and CUDA/);
    assert.deepStrictEqual(T.physicalArgs([...base, '-dev', 'Vulkan0'], { HIP_VISIBLE_DEVICES: '1' }).argv.slice(-1), ['Vulkan0'], 'a Vulkan id is not remapped');
});

test('relaunch: what Chat can and cannot start; quoting round-trips through the server\'s tokenizer', () => {
    assert.strictEqual(T.engineOf('/x/tools/hipfire_shim.py').launchable, false);
    assert.strictEqual(T.engineOf('/x/tools/laptop-3060-llama-server.py').where, 'remote');
    assert.strictEqual(T.relaunchCommand(['/x/tools/hipfire_shim.py', '-m', 'a'], {}, { port: 8180 }).ok, false);
    assert.strictEqual(T.engineOf(AVALON[0]).build, 'avalon-762a3dae8-rocm10.1');
    const r = T.relaunchCommand(['/b/llama-server', '-m', '/my models/x.gguf', '--chat-template', "it's"], {}, { port: 8181 });
    assert.deepStrictEqual(tokenizeCommand(r.rawCommand).slice(0, 5), ['/b/llama-server', '-m', '/my models/x.gguf', '--chat-template', "it's"]);
    assert.strictEqual(T.relaunchCommand(AVALON, {}, { port: null }).ok, false, 'no free port: nothing to send');
    assert.strictEqual(T.modelName(AVALON[2]), 'Qwen3.8-Flash-Next-Avalon-IQ3KS');
});

// ---------------------------------------------------------------- the take-over over a temp database
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'takeover-test-'));
test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));
let n = 0;
function world({ tool = {}, plan = null, extra = {} } = {}) {
    const dir = path.join(TMP, `w${++n}`); fs.mkdirSync(dir);
    const q = createQueue({ dbPath: path.join(dir, 'bench.sqlite'), envFiles: [] });
    q.pauseLane('local-rocm1', false);   // the lane exists, unpaused
    const item = q.insert({ lane: 'local-rocm1', label: 'v42-avalon-multi', runner: 'opencode', model: 'qwen', launch_cmd: LAUNCH_CMD, tasks: ['t1', 't2', 't3'],
        env: { CODEBENCH_DEVICES: 'ROCm1', HIP_VISIBLE_DEVICES: '1' } });
    const next = q.insert({ lane: 'local-rocm1', label: 'next-up', runner: 'opencode', model: 'qwen', launch_cmd: LAUNCH_CMD, tasks: ['x'] });
    q.open().prepare("UPDATE queue_items SET status='running', started_at=?, server_pid=4242 WHERE id=?").run(new Date().toISOString(), item.id);
    const runtimes = { 'local-rocm1': { server_port: 18082, devices: ['ROCm1'], gpu: 'AMD Radeon RX 7900 XTX' } };
    const readQueue = () => {
        const r = q.open().prepare("SELECT id, lane, label FROM queue_items WHERE status='running'").all();
        return { running: Object.fromEntries(r.map((x) => [x.lane, x])), runtimes };
    };
    const calls = [];
    const runTool = async (args) => {
        calls.push(args);
        if (args.includes('--plan')) return plan || { ok: true, refused: null, task: { name: 't2', elapsed_s: 1500, cap_s: 7200, left_s: 5700 }, done: ['t1'], untouched: ['t3'], session_saved: true };
        if (args.includes('--continuation')) return tool.continuation || { ok: true, items: [
            { kind: 'cont', label: 'v42-avalon-multi-cont', tasks: ['t2'], timeout_s: 5700, env: { CODEBENCH_CONTINUE_FROM: 'v42-avalon-multi' }, notes: 'cont' },
            { kind: 'rest', label: 'v42-avalon-multi-rest', tasks: ['t3'], timeout_s: 7200, env: {}, notes: 'rest' }] };
        throw new Error('unexpected tool call ' + args.join(' '));
    };
    const tk = T.createTakeover({ queue: q, readQueue, laneRecords: () => [{ lane: 'local-rocm1', gpu: 'AMD Radeon RX 7900 XTX', task: 't2', index: 1, total: 3 }],
        runTool, tokenize: tokenizeCommand, stateFile: path.join(dir, 'takeover.json'),
        procRead: (pid) => (pid === 4242 ? { argv: AVALON, env: { HIP_VISIBLE_DEVICES: '1', GGML_CUDA_MOE_ARENA_MARGIN_MB: '8192' } } : null),
        freePort: async () => 8180, pollMs: 5, waitMs: 2000, idleCheckMs: 3600000, ...extra });
    return { q, tk, item, next, calls, dir };
}
const until = async (fn, ms = 2000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return true; await new Promise((r) => setTimeout(r, 10)); } return false; };

test('takeover: the Chat list names the experiment of the running item (deps.experimentOf)', () => {
    const { tk } = world({ extra: { experimentOf: (r) => ({ id: 'e1', title: 'An experiment', kind: 'experiment', label: r.label }) } });
    const [r] = tk.records();
    assert.strictEqual(r.experiment.title, 'An experiment');
    assert.ok(r.experiment.label, 'asked with the queue item\'s row');
});

test('takeover: the Chat list says what the lane runs -- card, engine, build, model, context, KV, its card, its task', () => {
    const { tk, item } = world();
    const [r] = tk.records();
    assert.strictEqual(r.lane, 'local-rocm1');
    assert.strictEqual(r.state, 'running');
    assert.strictEqual(r.engine, 'llama.cpp');
    assert.strictEqual(r.build, 'avalon-762a3dae8-rocm10.1');
    assert.strictEqual(r.model, 'Qwen3.8-Flash-Next-Avalon-IQ3KS');
    assert.strictEqual(r.ctx, 262144);
    assert.strictEqual(r.kv, 'q8_0');
    assert.deepStrictEqual(r.devices, ['ROCm1']);
    assert.deepStrictEqual(r.task, { name: 't2', index: 1, total: 3, startedAt: null, capS: null });
    assert.strictEqual(r.item.id, item.id);
    assert.deepStrictEqual(r.actions.map((a) => a.id), ['takeover']);
});

test('takeover: hold the lane before stopping, queue the continuation ahead of the next item, relaunch on ROCm1, give back', async () => {
    const { q, tk, item, next, calls } = world();
    const p = await tk.plan('local-rocm1');
    assert.strictEqual(p.ok, true);
    assert.ok(p.lines.some((l) => /t2 has run 25 min of its 120 min/.test(l)), p.lines.join(' | '));
    assert.ok(p.lines.some((l) => /1 task not started/.test(l)));
    const s = await tk.start('local-rocm1');
    assert.strictEqual(s.ok, true);
    const lane = q.lanes().find((l) => l.lane === 'local-rocm1');
    assert.strictEqual(lane.paused, 1);
    assert.strictEqual(lane.paused_by, 'takeover');
    assert.deepStrictEqual(lane.held, ['ROCm1']);
    assert.strictEqual(q.open().prepare('SELECT control FROM queue_items WHERE id=?').get(item.id).control, 'stop-now');
    assert.strictEqual(tk.records()[0].state, 'stopping');
    // the runner ends the item
    q.open().prepare("UPDATE queue_items SET status='cancelled' WHERE id=?").run(item.id);
    assert.ok(await until(() => tk.state().lanes['local-rocm1'].phase === 'free'), JSON.stringify(tk.state()));
    assert.ok(calls.some((c) => c.includes('--continuation') && c.includes(String(item.id))));
    const pend = q.open().prepare("SELECT label, position, tasks_json, kind, launch_cmd FROM queue_items WHERE lane='local-rocm1' AND status='pending' ORDER BY position").all();
    assert.deepStrictEqual(pend.map((r) => r.label), ['v42-avalon-multi-cont', 'v42-avalon-multi-rest', 'next-up'], 'cont, rest, then what was next');
    assert.strictEqual(pend[0].kind, 'run');
    assert.strictEqual(pend[0].launch_cmd, LAUNCH_CMD, 'copied from the stopped item');
    const rec = tk.records()[0];
    assert.strictEqual(rec.state, 'yours');
    assert.deepStrictEqual(rec.actions.map((a) => a.id), ['load', 'giveback']);
    const l = await tk.launch('local-rocm1');
    assert.strictEqual(l.ok, true);
    assert.match(l.rawCommand, /-dev ROCm1 .*--port 8180$/);
    assert.deepStrictEqual(l.env, { GGML_CUDA_MOE_ARENA_MARGIN_MB: '8192' });
    const g = tk.giveBack('local-rocm1');
    assert.strictEqual(g.ok, true);
    const after = q.lanes().find((x) => x.lane === 'local-rocm1');
    assert.strictEqual(after.paused, 0);
    assert.deepStrictEqual(after.held, []);
    assert.deepStrictEqual(tk.records(), [], 'nothing running, nothing taken over');
    assert.ok(next);
});

test('takeover: a task near its cap is refused unless forced; a lane resumed by hand is not "given back" over its owner', async () => {
    const near = world({ plan: { ok: true, refused: 'REFUSED: ~6 min from its cap -- let it finish (or --force)', task: { name: 't2', elapsed_s: 6840, cap_s: 7200 }, untouched: [] } });
    const p = await near.tk.plan('local-rocm1');
    assert.strictEqual(p.ok, false);
    assert.strictEqual(p.canForce, true);
    const s = await near.tk.start('local-rocm1');
    assert.strictEqual(s.ok, false);
    assert.strictEqual(near.q.lanes().find((l) => l.lane === 'local-rocm1').paused, 0, 'nothing was paused');
    // held, then someone resumes it from the Queue view: resuming clears the hold, and give back leaves it alone
    const { q, tk, item } = world();
    await tk.start('local-rocm1');
    q.open().prepare("UPDATE queue_items SET status='cancelled' WHERE id=?").run(item.id);
    await until(() => tk.state().lanes['local-rocm1'] && tk.state().lanes['local-rocm1'].phase === 'free');
    q.pauseLane('local-rocm1', true, { actor: 'kyle' });
    const g = tk.giveBack('local-rocm1');
    assert.strictEqual(g.ok, true);
    assert.match(g.note, /paused by kyle/);
    const lane = q.lanes().find((l) => l.lane === 'local-rocm1');
    assert.strictEqual(lane.paused, 1, 'kyle\'s pause stands');
    q.pauseLane('local-rocm1', false, { actor: 'kyle' });
    assert.deepStrictEqual(q.lanes().find((l) => l.lane === 'local-rocm1').held, [], 'resuming lets the cards go');
});

test('takeover: a failed continuation leaves the lane held and says why; the stop is followed again after a restart', async () => {
    const { q, tk, item, dir } = world({ tool: { continuation: { ok: false, error: 'no result dir' } } });
    await tk.start('local-rocm1');
    q.open().prepare("UPDATE queue_items SET status='cancelled' WHERE id=?").run(item.id);
    assert.ok(await until(() => tk.state().lanes['local-rocm1'].phase === 'error'));
    assert.match(tk.records()[0].error, /no result dir/);
    assert.strictEqual(q.lanes().find((l) => l.lane === 'local-rocm1').paused_by, 'takeover', 'still held: nothing starts on the card');
    // a state file left "stopping" is picked up again by a new instance
    const st = JSON.parse(fs.readFileSync(path.join(dir, 'takeover.json'), 'utf8'));
    st.lanes['local-rocm1'].phase = 'stopping';
    fs.writeFileSync(path.join(dir, 'takeover.json'), JSON.stringify(st));
    const again = T.createTakeover({ queue: q, readQueue: () => ({ running: {}, runtimes: {} }), runTool: async () => ({ ok: true, items: [] }),
        tokenize: tokenizeCommand, stateFile: path.join(dir, 'takeover.json'), pollMs: 5, freePort: async () => 8180 });
    assert.ok(await until(() => again.state().lanes['local-rocm1'].phase === 'free'));
});

test('takeover: an item that names no card (local-gpu without CODEBENCH_DEVICES) holds the tool\'s devices; notes go in verbatim', async () => {
    const dir = path.join(TMP, `w${++n}`); fs.mkdirSync(dir);
    const q = createQueue({ dbPath: path.join(dir, 'bench.sqlite'), envFiles: [] });
    const item = q.insert({ lane: 'local-gpu', label: 'bat-a', runner: 'opencode', model: 'qwen', launch_cmd: LAUNCH_CMD, tasks: ['t1', 't2', 't3'] });
    q.open().prepare("UPDATE queue_items SET status='running', started_at=? WHERE id=?").run(new Date().toISOString(), item.id);
    const readQueue = () => {
        const r = q.open().prepare("SELECT id, lane, label FROM queue_items WHERE status='running'").all();
        return { running: Object.fromEntries(r.map((x) => [x.lane, x])), runtimes: { 'local-gpu': { server_port: 18080, proxy_port: 8080, tap_port: 18090 } } };
    };
    const NOTE = ' | Claude 11-27 03:10: pause-for-continuance of #' + item.id + ': t2 stopped at 1200 of its 7200 s row cap';
    // codebench's own fixture output (ai-31, 11-27), verbatim in shape
    const runTool = async (args) => args.includes('--plan')
        ? { ok: true, refused: null, error: null, item: { id: item.id, label: 'bat-a', lane: 'local-gpu' }, task: { name: 't2', elapsed_s: 1200, cap_s: 7200, left_s: 6000 }, done: ['t1'], untouched: ['t3'], skipped: [], session_saved: true, session_basis: 'expected', devices: ['ROCm0'] }
        : { ok: true, items: [{ kind: 'cont', label: 'bat-a-cont', tasks: ['t2'], timeout_s: 6000, env: { CODEBENCH_CONTINUE_FROM: 'bat-a', CODEBENCH_CONTINUE_ALLOWANCE_S: '150' }, notes: NOTE }] };
    const tk = T.createTakeover({ queue: q, readQueue, runTool, tokenize: tokenizeCommand, stateFile: null, procRead: () => null, freePort: async () => 8180, pollMs: 5 });
    const p = await tk.plan('local-gpu');
    assert.strictEqual(p.ok, true, p.refused);
    assert.deepStrictEqual(p.devices, ['ROCm0']);
    assert.ok(p.lines.some((l) => /continues later from where it was/.test(l)));
    await tk.start('local-gpu');
    assert.deepStrictEqual(q.lanes().find((l) => l.lane === 'local-gpu').held, ['ROCm0']);
    q.open().prepare("UPDATE queue_items SET status='cancelled' WHERE id=?").run(item.id);
    assert.ok(await until(() => tk.state().lanes['local-gpu'].phase === 'free'));
    const cont = q.open().prepare("SELECT notes, env_json, timeout_s FROM queue_items WHERE label='bat-a-cont'").get();
    assert.strictEqual(cont.notes, NOTE, 'card-handoff reads "pause-for-continuance of #N" in it');
    assert.strictEqual(JSON.parse(cont.env_json).CODEBENCH_CONTINUE_FROM, 'bat-a');
    assert.strictEqual(cont.timeout_s, 6000);
    // the tool's own error (not a cap refusal): no force offered
    const bad = T.createTakeover({ queue: createQueue({ dbPath: path.join(dir, 'b2.sqlite'), envFiles: [] }), readQueue: () => ({ running: {}, runtimes: {} }), runTool, tokenize: tokenizeCommand, stateFile: null });
    assert.strictEqual((await bad.plan('local-gpu')).ok, false);
});

test('takeover: a plan the tool could not make is refused with its error, and no force is offered', async () => {
    const w = world({ plan: { ok: false, refused: null, error: 'results dir unreadable' } });
    const p = await w.tk.plan('local-rocm1');
    assert.strictEqual(p.ok, false);
    assert.strictEqual(p.refused, 'results dir unreadable');
    assert.strictEqual(p.canForce, false);
});

test('takeover: after 30 minutes without Chat using it the card goes back -- our engine on it is stopped first, one elsewhere is left alone', async () => {
    let clock = Date.parse('2026-11-27T10:00:00Z');
    const ls = { ownServer: false, lastChatAt: null, startedAt: null, command: null };
    const stops = [];
    const w = world({ extra: { now: () => clock, launchState: () => ls, stopEngine: () => stops.push(clock), idleMs: () => 30 * 60 * 1000 } });
    await w.tk.start('local-rocm1');
    w.q.open().prepare("UPDATE queue_items SET status='cancelled' WHERE id=?").run(w.item.id);
    assert.ok(await until(() => w.tk.state().lanes['local-rocm1'].phase === 'free'));
    const rec = w.tk.records()[0];
    assert.strictEqual(rec.giveBackAt, '2026-11-27T10:30:00.000Z');
    // Kyle loads the lane's model on ROCm1 at 10:20 and chats until 10:40
    ls.ownServer = true; ls.startedAt = clock + 20 * 60000; ls.command = '/b/llama-server -m /m/x.gguf -dev ROCm1 --port 8180'; ls.lastChatAt = clock + 40 * 60000;
    clock += 60 * 60000;   // 11:00: 20 min after his last request
    w.tk.checkIdle();
    assert.ok(w.tk.state().lanes['local-rocm1'], 'still his: 20 of 30 minutes');
    clock += 11 * 60000;   // 11:11
    w.tk.checkIdle();
    assert.deepStrictEqual(stops.length, 1, 'his engine on ROCm1 is stopped first');
    assert.strictEqual(w.tk.state().lanes['local-rocm1'], undefined);
    const lane = w.q.lanes().find((l) => l.lane === 'local-rocm1');
    assert.strictEqual(lane.paused, 0);
    assert.deepStrictEqual(lane.held, []);
    const ev = w.q.open().prepare("SELECT detail_json FROM queue_events WHERE event='release-lane' ORDER BY id DESC LIMIT 1").get();
    assert.match(ev.detail_json, /after 30 min without Chat/);
    // an engine on another card is not stopped
    const ls2 = { ownServer: true, lastChatAt: null, startedAt: null, command: '/b/llama-server -m /m/y.gguf -dev ROCm0' };
    const stops2 = [];
    let c2 = Date.parse('2026-11-27T10:00:00Z');
    const w2 = world({ extra: { now: () => c2, launchState: () => ls2, stopEngine: () => stops2.push(1) } });
    await w2.tk.start('local-rocm1');
    w2.q.open().prepare("UPDATE queue_items SET status='cancelled' WHERE id=?").run(w2.item.id);
    assert.ok(await until(() => w2.tk.state().lanes['local-rocm1'].phase === 'free'));
    c2 += 31 * 60000;
    w2.tk.checkIdle();
    assert.strictEqual(stops2.length, 0, 'ROCm0 is not the held card');
    assert.strictEqual(w2.tk.state().lanes['local-rocm1'], undefined, 'given back all the same');
});

// ---------------------------------------------------------------- the engine the lane left running (2026-11-27)
function keptWorld(more = {}) {
    const alive = new Set([5150]);
    const attached = { v: null };
    const calls = { attach: [], detach: [], kill: [] };
    const ls = { ownServer: false, lastChatAt: null, startedAt: null, command: null, get attached() { return attached.v; } };
    const w = world({ extra: {
        launchState: () => ls,
        attachEngine: (info) => { if (attached.v) throw new Error('busy'); calls.attach.push(info); attached.v = { owner: info.owner, port: info.port }; },
        detachEngine: (o) => { calls.detach.push(o); if (attached.v && attached.v.owner === o) { attached.v = null; return true; } return false; },
        kill: (pid, sig) => { calls.kill.push([pid, sig]); if (!alive.has(pid)) { const e = new Error('no such process'); e.code = 'ESRCH'; throw e; } if (sig === 'SIGTERM' || sig === 'SIGKILL') alive.delete(pid); },
        procRead: (pid) => (pid === 4242 ? { argv: AVALON, env: { HIP_VISIBLE_DEVICES: '1' } } : pid === 5150 ? { argv: [...LAUNCH_CMD.split(' '), '--port', '18082'], env: {} } : null),
        freePollMs: 1, ...more,
    } });
    return { ...w, alive, attached, calls };
}
async function takenOver(w) {
    await w.tk.start('local-rocm1');
    w.q.open().prepare("UPDATE queue_items SET status='cancelled' WHERE id=?").run(w.item.id);
    // the runner kept the engine and says where it is
    w.q.open().prepare("UPDATE queue_lanes SET handover_json=? WHERE lane='local-rocm1'").run(JSON.stringify({ pid: 5150, port: 18082, item_id: w.item.id, model: 'Qwen3.8-Flash-Next-Avalon-IQ3KS', ctx: 262144, engine: 'llama.cpp', launch_cmd: LAUNCH_CMD }));
    assert.ok(await until(() => w.tk.state().lanes['local-rocm1'].phase === 'free'));
}

test('reuse: the engine the lane left running is used in Chat as it is -- no reload; give back lets go of it first', async () => {
    const w = keptWorld();
    await takenOver(w);
    let r = w.tk.records()[0];
    assert.deepStrictEqual(r.kept, { port: 18082, engine: 'llama.cpp', pair: false });
    assert.deepStrictEqual(r.actions.map((a) => a.id), ['use', 'free', 'giveback']);
    const a = w.tk.attach('local-rocm1');
    assert.strictEqual(a.ok, true);
    assert.strictEqual(w.calls.attach[0].port, 18082);
    assert.strictEqual(w.calls.attach[0].owner, 'takeover:local-rocm1');
    assert.strictEqual(w.calls.attach[0].ctx, 262144);
    r = w.tk.records()[0];
    assert.strictEqual(r.inChat, true);
    assert.deepStrictEqual(r.actions.map((x) => x.id), ['giveback']);
    assert.strictEqual(r.actions[0].stopOwn, false, 'nothing of ours to stop: Chat only lets go');
    assert.strictEqual(w.tk.giveBack('local-rocm1').ok, true);
    assert.deepStrictEqual(w.calls.detach, ['takeover:local-rocm1']);
    assert.strictEqual(w.attached.v, null);
    assert.deepStrictEqual(w.calls.kill.filter(([, s]) => s && s !== 0), [], 'the runner stops its engine, not the dashboard');
    assert.strictEqual(w.q.lanes().find((l) => l.lane === 'local-rocm1').paused, 0);
});

test('reuse: "stop its engine" kills only the lane\'s own process, forgets the handover, and the card stays reserved', async () => {
    const w = keptWorld();
    await takenOver(w);
    const f = await w.tk.free('local-rocm1');
    assert.strictEqual(f.ok, true, f.reason);
    assert.ok(w.calls.kill.some(([pid, s]) => pid === 5150 && s === 'SIGTERM'));
    assert.strictEqual(w.q.lanes().find((l) => l.lane === 'local-rocm1').handover, null);
    const r = w.tk.records()[0];
    assert.strictEqual(r.state, 'yours');
    assert.deepStrictEqual(r.actions.map((x) => x.id), ['load', 'giveback'], 'empty card: load the lane\'s model, or give it back');
    // a pid that is no longer the lane's engine is never killed
    const w2 = keptWorld();
    await takenOver(w2);
    w2.q.open().prepare("UPDATE queue_lanes SET handover_json=json_set(handover_json, '$.launch_cmd', '/other/bin/server -m /z.gguf') WHERE lane='local-rocm1'").run();
    const f2 = await w2.tk.free('local-rocm1');
    assert.strictEqual(f2.ok, false);
    assert.match(f2.reason, /not the lane's engine/);
    assert.ok(!w2.calls.kill.some(([, s]) => s === 'SIGTERM'));
});

test('handoff C (12-10): the pair/proxy engine a dualdriver item left is not a Chat model -- attach refuses, stop it instead', async () => {
    const PAIR_CMD = '/usr/bin/python3 /home/u/code/codebench/tools/dualdriver-pair-server.py --planning-port 8097 --implementing-port 8098';
    const w = keptWorld({ procRead: (pid) => (pid === 5150 ? { argv: [...PAIR_CMD.split(' '), '--port', '18082'], env: {} } : null) });
    await w.tk.start('local-rocm1');
    w.q.open().prepare("UPDATE queue_items SET status='cancelled' WHERE id=?").run(w.item.id);
    w.q.open().prepare("UPDATE queue_lanes SET handover_json=? WHERE lane='local-rocm1'").run(JSON.stringify({ pid: 5150, port: 18082, item_id: w.item.id, model: null, ctx: null, engine: 'dualdriver-pair-server', launch_cmd: PAIR_CMD }));
    assert.ok(await until(() => w.tk.state().lanes['local-rocm1'].phase === 'free'));
    const r = w.tk.records()[0];
    assert.strictEqual(r.kept.pair, true);
    assert.deepStrictEqual(r.actions.map((a) => a.id), ['free', 'giveback'], 'the first action is stopping the leftover pair engine');
    assert.match(r.actions[0].label, /Stop the leftover/);
    const a = w.tk.attach('local-rocm1');
    assert.strictEqual(a.ok, false);
    assert.match(a.reason, /pair\/proxy engine .*stop it instead/);
    assert.deepStrictEqual(w.calls.attach, [], 'Chat never attaches to a pair server');
    const f = await w.tk.free('local-rocm1');
    assert.strictEqual(f.ok, true, f.reason);
    assert.ok(w.calls.kill.some(([pid, s]) => pid === 5150 && s === 'SIGTERM'), 'stopping it kills the pair server');
});

test('reuse: idle for 30 minutes in Chat -> Chat lets go of it and the lane gets it back', async () => {
    let clock = Date.parse('2026-11-27T10:00:00Z');
    const w = keptWorld({ now: () => clock, idleMs: () => 30 * 60000 });
    await takenOver(w);
    assert.strictEqual(w.tk.attach('local-rocm1').ok, true);
    clock += 29 * 60000;
    w.tk.checkIdle();
    assert.ok(w.tk.state().lanes['local-rocm1'], '29 minutes: still his');
    clock += 2 * 60000;
    w.tk.checkIdle();
    assert.deepStrictEqual(w.calls.detach, ['takeover:local-rocm1']);
    assert.strictEqual(w.attached.v, null);
    assert.strictEqual(w.tk.state().lanes['local-rocm1'], undefined);
    assert.strictEqual(w.q.lanes().find((l) => l.lane === 'local-rocm1').paused, 0, 'the lane has its card back');
});

test('the dashboard\'s own engine holds its cards for the runners while it runs, and lets go when it stops', () => {
    const dir = path.join(TMP, `w${++n}`); fs.mkdirSync(dir);
    const q = createQueue({ dbPath: path.join(dir, 'bench.sqlite'), envFiles: [] });
    const h = T.createChatHold(q);
    assert.strictEqual(h.started({ devices: [] }), false, 'no known cards: nothing held');
    assert.strictEqual(h.started({ devices: ['ROCm1'] }), true);
    let chat = q.lanes().find((l) => l.lane === 'chat');
    assert.strictEqual(chat.paused, 1);
    assert.strictEqual(chat.paused_by, 'chat');
    assert.deepStrictEqual(chat.held, ['ROCm1']);
    assert.strictEqual(h.stopped(), true);
    chat = q.lanes().find((l) => l.lane === 'chat');
    assert.strictEqual(chat.paused, 0);
    assert.deepStrictEqual(chat.held, []);
    // a hold left by a dashboard that died with its engine is cleared at start -- not while an engine of ours runs
    h.started({ devices: ['ROCm0'] });
    assert.strictEqual(h.clearStale(true), false);
    assert.deepStrictEqual(q.lanes().find((l) => l.lane === 'chat').held, ['ROCm0']);
    assert.strictEqual(h.clearStale(false), true);
    assert.deepStrictEqual(q.lanes().find((l) => l.lane === 'chat').held, []);
});

// 2026-12-07: the engine is published on the chat row too (handover_json), so the runners' RAM gate counts it -- a Flash-Next
// item on the other card used to start beside Chat's Flash-Next (nothing counted the dashboard's engine); a pending
// relaunch after a restart keeps the hold (the engine is coming back on those cards)
test('the chat hold publishes the engine (pid, port, model, cards) for the runners\' RAM gate, clears it on stop, and keeps it for a relaunch', () => {
    const dir = path.join(TMP, `w${++n}`); fs.mkdirSync(dir);
    const q = createQueue({ dbPath: path.join(dir, 'bench.sqlite'), envFiles: [] });
    const h = T.createChatHold(q);
    assert.strictEqual(h.started({ devices: ['ROCm0'], pid: 4242, port: 8097, model: 'Big-IQ3KS.gguf', engine: null }), true);
    let chat = q.lanes().find((l) => l.lane === 'chat');
    assert.deepStrictEqual(chat.held, ['ROCm0']);
    assert.strictEqual(chat.handover.pid, 4242);
    assert.strictEqual(chat.handover.port, 8097);
    assert.deepStrictEqual(chat.handover.devices, ['ROCm0']);
    assert.strictEqual(chat.handover.chat, true);
    // the runner reads exactly this: SELECT lane, handover_json ... WHERE handover_json IS NOT NULL, pid > 0
    const raw = q.open().prepare("SELECT handover_json FROM queue_lanes WHERE lane='chat'").get();
    assert.ok(JSON.parse(raw.handover_json).pid > 0);
    assert.strictEqual(h.stopped(), true);
    chat = q.lanes().find((l) => l.lane === 'chat');
    assert.strictEqual(chat.handover, null, 'stopped: nothing published');
    assert.strictEqual(chat.paused, 0);
    // a relaunch pending after a restart: the hold stays until the engine is back (or the relaunch gives up)
    h.started({ devices: ['ROCm1'], pid: 4343, port: 8097 });
    assert.strictEqual(h.clearStale(false, { relaunch: true }), false);
    assert.deepStrictEqual(q.lanes().find((l) => l.lane === 'chat').held, ['ROCm1']);
    assert.strictEqual(h.clearStale(false), true);
    assert.strictEqual(q.lanes().find((l) => l.lane === 'chat').handover, null);
    // the launcher's kept-engine list skips a dead pid (a hold left by a dashboard that died)
    h.started({ devices: ['ROCm1'], pid: 4444 });
    assert.deepStrictEqual(T.keptEngines(q, { alive: () => false }), []);
    assert.deepStrictEqual(T.keptEngines(q, { alive: () => true }).map((k) => [k.lane, k.devices, k.pid]), [['chat', ['ROCm1'], 4444]]);
});

test('reattach waits while the dashboard brings its own engine back', () => {
    const tk = T.createTakeover({ queue: { lanes: () => [] }, readQueue: () => ({}), laneRecords: () => [], stateFile: null, launchState: () => ({ relaunch: true }), idleCheckMs: 1e9 });
    try { assert.deepStrictEqual(tk.reattach(), { ok: false, reason: 'the dashboard is bringing its own engine back' }); } finally { tk.stop(); }
});

test('takeover: a script engine as /proc shows it (python3 <script>) is the script, not the interpreter', () => {
    assert.strictEqual(T.programOf(['/usr/bin/python3', '/c/tools/hipfire_shim.py', '-m', 'x']), '/c/tools/hipfire_shim.py');
    assert.strictEqual(T.programOf(['/c/tools/hipfire_shim.py', '-m', 'x']), '/c/tools/hipfire_shim.py');
    assert.strictEqual(T.programOf(['/b/llama-server', '-m', 'x']), '/b/llama-server');
    assert.strictEqual(T.engineOf(T.programOf(['/usr/bin/python3', '/c/tools/laptop-3060-llama-server.py', '-m', 'x'])).where, 'remote');
    assert.strictEqual(T.engineOf(T.programOf(['/usr/bin/python3', '/c/tools/hipfire_shim.py'])).engine, 'hipfire');
});

test('takeover: a known engine binary wins over the lanes probe (hipfire\'s shim answers the probe like llama.cpp)', () => {
    const dir = path.join(TMP, `w${++n}`); fs.mkdirSync(dir);
    const q = createQueue({ dbPath: path.join(dir, 'bench.sqlite'), envFiles: [] });
    const item = q.insert({ lane: 'local-gpu', label: 'hf', runner: 'opencode', model: 'qwen', launch_cmd: '/c/tools/hipfire_shim.py -m /data/models/hipfire/qwen3.8-27b.mq4-xts -c 131072 --tag t -dev ROCm0 --bin /h/bin/hipfire', tasks: ['a'] });
    q.open().prepare("UPDATE queue_items SET status='running', server_pid=77 WHERE id=?").run(item.id);
    const tk = T.createTakeover({ queue: q, readQueue: () => ({ running: { 'local-gpu': { id: item.id, lane: 'local-gpu' } }, runtimes: { 'local-gpu': { server_port: 18080 } } }),
        laneRecords: () => [{ lane: 'local-gpu', gpu: 'RX 7900 XTX #1', engine: 'llama' }], runTool: async () => ({}), tokenize: tokenizeCommand, stateFile: null,
        procRead: () => ({ argv: ['/usr/bin/python3', '/c/tools/hipfire_shim.py', '-m', '/data/models/hipfire/qwen3.8-27b.mq4-xts', '-c', '131072', '-dev', 'ROCm0', '--port', '18080'], env: {} }), idleCheckMs: 3600000 });
    const [r] = tk.records();
    assert.strictEqual(r.engine, 'hipfire');
    assert.strictEqual(r.card, 'RX 7900 XTX #1');
    tk.stop();
});

test('takeover: a llama-server built from a fork names the fork (its source folder\'s git origin), upstream stays llama.cpp', () => {
    const mk = (url) => { const d = fs.mkdtempSync(path.join(TMP, 'src-')); fs.mkdirSync(path.join(d, '.git')); fs.mkdirSync(path.join(d, 'build', 'bin'), { recursive: true });
        fs.writeFileSync(path.join(d, '.git', 'config'), `[core]\n\tbare = false\n[remote "origin"]\n\turl = ${url}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`); return path.join(d, 'build', 'bin', 'llama-server'); };
    const avalon = mk('git@github.com:freriadoc/Avalon.git');
    assert.strictEqual(T.forkOf(avalon), 'Avalon');
    assert.deepStrictEqual([T.engineOf(avalon).engine, T.engineOf(avalon).family], ['Avalon', 'llama.cpp']);
    const upstream = mk('https://github.com/ggml-org/llama.cpp');
    assert.strictEqual(T.forkOf(upstream), null);
    assert.strictEqual(T.engineOf(upstream).engine, 'llama.cpp');
    assert.strictEqual(T.engineOf('/nowhere/bin/llama-server').engine, 'llama.cpp', 'no repo: llama.cpp');
    // a worktree (as ~/AI/avalon-<commit>-rocm10.1 is): .git is a file pointing into the main repository
    const main = fs.mkdtempSync(path.join(TMP, 'main-'));
    fs.mkdirSync(path.join(main, '.git', 'worktrees', 'wt'), { recursive: true });
    fs.writeFileSync(path.join(main, '.git', 'config'), '[remote "origin"]\n\turl = git@github.com:freriadoc/Avalon.git\n');
    fs.writeFileSync(path.join(main, '.git', 'worktrees', 'wt', 'commondir'), '../..\n');
    const wt = fs.mkdtempSync(path.join(TMP, 'wt-'));
    fs.writeFileSync(path.join(wt, '.git'), `gitdir: ${path.join(main, '.git', 'worktrees', 'wt')}\n`);
    fs.mkdirSync(path.join(wt, 'build', 'bin'), { recursive: true });
    assert.strictEqual(T.forkOf(path.join(wt, 'build', 'bin', 'llama-server')), 'Avalon');
});

test('the launcher sees a kept engine: its held card is busy until "Stop its engine" (2026-11-28)', async () => {
    const w = keptWorld();
    await takenOver(w);
    const alive = (pid) => w.alive.has(pid);
    let kept = T.keptEngines(w.q, { alive });
    assert.deepStrictEqual(kept, [{ lane: 'local-rocm1', devices: ['ROCm1'], pid: 5150, port: 18082, model: 'Qwen3.8-Flash-Next-Avalon-IQ3KS' }]);
    // the engine stopped from the card: nothing is kept, the card is the launcher's
    assert.strictEqual((await w.tk.free('local-rocm1')).ok, true);
    assert.deepStrictEqual(T.keptEngines(w.q, { alive }), []);
    // a handover whose engine died on its own is not busy either; a lane with no held cards falls back to its runtime devices
    w.q.open().prepare("UPDATE queue_lanes SET handover_json=?, held_devices=NULL WHERE lane='local-rocm1'").run(JSON.stringify({ pid: 777, port: 1 }));
    assert.deepStrictEqual(T.keptEngines(w.q, { alive: () => false }), []);
    kept = T.keptEngines(w.q, { alive: () => true, runtimes: { 'local-rocm1': { devices: ['ROCm1'] } } });
    assert.deepStrictEqual(kept.map((k) => k.devices), [['ROCm1']]);
    assert.deepStrictEqual(T.keptEngines(w.q, { alive: () => true }), [], 'no card named anywhere: nothing to report');
    // a queue that cannot be read reports nothing (the guard never throws on it)
    assert.deepStrictEqual(T.keptEngines({ lanes: () => { throw new Error('locked'); } }), []);
});

test('takeover: "load" lets /api/start run the binary the lane was running (its /proc snapshot), and nothing else', async () => {
    const allowed = [];
    const { q, tk, item } = world({ extra: { allowLaunch: (b, c) => allowed.push(b, c) } });
    await tk.plan('local-rocm1');
    await tk.start('local-rocm1');
    q.open().prepare("UPDATE queue_items SET status='cancelled' WHERE id=?").run(item.id);
    assert.ok(await until(() => tk.state().lanes['local-rocm1'].phase === 'free'));
    const l = await tk.launch('local-rocm1');
    assert.strictEqual(l.ok, true);
    assert.deepStrictEqual(allowed, [AVALON[0], null], 'a llama-server lane: its binary; a Strata lane would add its config');
});

test('handBack: stops the dashboard model BEFORE resuming the lane (taken-over and manually-paused lanes, including :8080)', async () => {
    const order = [];
    const ls = { ownServer: true, startedAt: Date.now(), command: '/b/llama-server -m /m/Qwen4.gguf -dev ROCm0 --port 8097' };
    const stopEngine = async () => {
        order.push('stop:start');
        await new Promise((r) => setTimeout(r, 25));
        // Lane MUST still be paused until the model finishes stopping!
        assert.strictEqual(q.lanes().find((l) => l.lane === 'local-gpu').paused, 1, 'lane stays paused while model is stopping');
        ls.ownServer = false;
        order.push('stop:done');
    };
    const dir = path.join(TMP, `w${++n}`); fs.mkdirSync(dir);
    const q = createQueue({ dbPath: path.join(dir, 'bench.sqlite'), envFiles: [] });
    q.pauseLane('local-gpu', true, { actor: 'ai-5b', note: 'paused for Lab manager on ROCm0' });
    q.open().prepare("UPDATE queue_lanes SET runtime_json=?, runner_state='paused' WHERE lane='local-gpu'").run(JSON.stringify({ server_port: 18080, proxy_port: 8080 }));
    q.pauseLane('local-3060', true, { actor: 'dashboard', note: 'no card' });
    q.open().prepare("UPDATE queue_lanes SET runtime_json='{}', runner_state='stopped' WHERE lane='local-3060'").run();
    q.pauseLane('local-rocm1', true, { actor: 'dashboard', note: 'other card' });
    q.open().prepare("UPDATE queue_lanes SET runtime_json=?, runner_state='paused' WHERE lane='local-rocm1'").run(JSON.stringify({ server_port: 18082, proxy_port: 18382, devices: ['ROCm1'] }));
    const tk = T.createTakeover({
        queue: q,
        readQueue: () => ({ running: {}, runtimes: { 'local-gpu': { server_port: 18080, proxy_port: 8080 }, 'local-rocm1': { server_port: 18082, proxy_port: 18382, devices: ['ROCm1'] } } }),
        laneRecords: () => [], runTool: async () => ({}), tokenize: tokenizeCommand, stateFile: null,
        launchState: () => ls, stopEngine, idleCheckMs: 3600000,
    });
    // Only local-gpu (proxy_port 8080) is blocked by our ROCm0 model; local-rocm1 (ROCm1) and stopped local-3060 are not.
    const recs = tk.records();
    assert.deepStrictEqual(recs.map((r) => r.lane), ['local-gpu']);
    assert.strictEqual(recs[0].actions[0].label, 'Give card back');
    assert.strictEqual(tk.ownModelBlocks(q.lanes().find((l) => l.lane === 'local-gpu')), true);
    assert.strictEqual(tk.ownModelBlocks(q.lanes().find((l) => l.lane === 'local-rocm1')), false);
    assert.strictEqual(tk.ownModelBlocks(q.lanes().find((l) => l.lane === 'local-3060')), false);

    // When our model runs on ROCm1 on its own port (8097), it blocks local-rocm1, NOT local-gpu.
    ls.command = '/b/llama-server -m /m/Qwen4.gguf -dev ROCm1 --port 8097';
    assert.strictEqual(tk.ownModelBlocks(q.lanes().find((l) => l.lane === 'local-gpu')), false);
    assert.strictEqual(tk.ownModelBlocks(q.lanes().find((l) => l.lane === 'local-rocm1')), true);
    ls.command = '/b/llama-server -m /m/Qwen4.gguf -dev ROCm0 --port 8097';

    const res = await tk.handBack('local-gpu');
    order.push('resumed:' + q.lanes().find((l) => l.lane === 'local-gpu').paused);
    assert.deepStrictEqual(res, { ok: true, lane: 'local-gpu', stoppedModel: true, resumed: true });
    assert.deepStrictEqual(order, ['stop:start', 'stop:done', 'resumed:0'], 'model stopped completely before lane resumed');

    // If stopping the model fails, the lane must NOT be resumed.
    ls.ownServer = true;
    q.pauseLane('local-gpu', true, { actor: 'dashboard' });
    const tkFail = T.createTakeover({
        queue: q, readQueue: () => ({ running: {}, runtimes: {} }), laneRecords: () => [],
        runTool: async () => ({}), tokenize: tokenizeCommand, stateFile: null,
        launchState: () => ls, stopEngine: async () => { throw new Error('stop failed'); }, idleCheckMs: 3600000,
    });
    await assert.rejects(() => tkFail.handBack('local-gpu'), /stop failed/);
    assert.strictEqual(q.lanes().find((l) => l.lane === 'local-gpu').paused, 1, 'lane stayed paused on stop failure');
    tk.stop(); tkFail.stop();
});

test('reattach: auto-attaches a live kept takeover engine on startup (even without takeover.json)', () => {
    const dir = path.join(TMP, `w${++n}`); fs.mkdirSync(dir);
    const q = createQueue({ dbPath: path.join(dir, 'bench.sqlite'), envFiles: [] });
    q.holdLane('local-rocm1', ['ROCm1'], { actor: 'takeover', note: 'taken over' });
    const handover = {
        pid: 42424, port: 18082, item_id: 7642, label: 'avalon-item',
        model: 'Qwen3.8-Flash-Next-Avalon-IQ3KS', ctx: 262144, engine: 'avalon/llama-server',
        launch_cmd: '/b/llama-server -m /m/Avalon.gguf --port 18082',
        kept_at: '2026-12-07T04:35:29Z', devices: ['ROCm1'],
    };
    q.open().prepare("UPDATE queue_lanes SET handover_json=?, runtime_json=? WHERE lane='local-rocm1'")
        .run(JSON.stringify(handover), JSON.stringify({ gpu: 'RX 7900 XTX #2', devices: ['ROCm1'] }));
    let attached = null;
    const tk = T.createTakeover({
        queue: q, readQueue: () => ({ running: {}, runtimes: { 'local-rocm1': { gpu: 'RX 7900 XTX #2', devices: ['ROCm1'] } } }),
        laneRecords: () => [], runTool: async () => ({}), tokenize: tokenizeCommand, stateFile: null,
        launchState: () => ({ ownServer: false, attached, pending: false }),
        attachEngine: (info) => { attached = info; },
        kill: (pid, sig) => { if (pid !== 42424 || sig !== 0) throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' }); },
        idleCheckMs: 3600000,
    });
    const r = tk.reattach();
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.lane, 'local-rocm1');
    assert.strictEqual(r.port, 18082);
    assert.strictEqual(attached.port, 18082);
    assert.strictEqual(attached.owner, 'takeover:local-rocm1');
    assert.strictEqual(attached.model, 'Qwen3.8-Flash-Next-Avalon-IQ3KS');
    // Calling reattach again while already attached is a no-op
    assert.deepStrictEqual(tk.reattach(), { ok: false, reason: 'already running' });
    tk.stop();
});

// 2026-12-07: lastChatAt lives in the dashboard's memory, so after a restart it is 0 and a take-over freed more than 30
// minutes ago was given back on the first tick -- its lane then took the card before the dashboard's engine came back.
// Each tick now keeps the latest use on the take-over (takeover.json); a pending relaunch is not judged at all.
test('takeover: the idle clock survives a dashboard restart; nothing is given back while the dashboard brings its engine back', async () => {
    let clock = Date.parse('2026-12-07T13:00:00Z');
    const ls = { ownServer: false, lastChatAt: null, startedAt: null, command: null };
    const w = world({ extra: { now: () => clock, launchState: () => ls, stopEngine: () => {}, idleMs: () => 30 * 60 * 1000 } });
    await w.tk.start('local-rocm1');
    w.q.open().prepare("UPDATE queue_items SET status='cancelled' WHERE id=?").run(w.item.id);
    assert.ok(await until(() => w.tk.state().lanes['local-rocm1'].phase === 'free'));
    // the Lab manager works on it until 13:50
    ls.ownServer = true; ls.startedAt = clock + 5 * 60000; ls.command = '/b/llama-server -m /m/x.gguf -dev ROCm1 --port 8097';
    clock += 50 * 60000; ls.lastChatAt = clock;
    w.tk.checkIdle();
    assert.strictEqual(w.tk.state().lanes['local-rocm1'].activeAt, clock, 'kept on the take-over');
    w.tk.stop();
    // the dashboard restarts at 13:51: a new instance, nothing in memory, its engine coming back
    clock += 60000;
    const ls2 = { ownServer: false, lastChatAt: null, startedAt: null, command: null, relaunch: true };
    const tk2 = T.createTakeover({ queue: w.q, readQueue: () => ({ running: {}, runtimes: {} }), laneRecords: () => [], tokenize: tokenizeCommand,
        stateFile: path.join(w.dir, 'takeover.json'), now: () => clock, launchState: () => ls2, stopEngine: () => {}, idleMs: () => 30 * 60 * 1000, idleCheckMs: 3600000 });
    tk2.checkIdle();
    assert.ok(tk2.state().lanes['local-rocm1'], 'still taken over while the engine comes back');
    ls2.relaunch = false; ls2.ownServer = true; ls2.startedAt = clock + 30000; ls2.command = ls.command;
    clock += 2 * 60000;
    tk2.checkIdle();
    assert.ok(tk2.state().lanes['local-rocm1'], '13:53: 3 minutes after its last use, not 80');
    assert.strictEqual(w.q.lanes().find((l) => l.lane === 'local-rocm1').paused, 1);
    // and 30 idle minutes after the last use it goes back, as before
    ls2.startedAt = Date.parse('2026-12-07T13:51:30Z');
    clock = Date.parse('2026-12-07T14:22:00Z');
    tk2.checkIdle();
    assert.strictEqual(tk2.state().lanes['local-rocm1'], undefined);
    tk2.stop();
});

// ---------------------------------------------------------------- presence and "Keep 30 more min" (2026-12-07)
// Kyle 12-07: the give-back "felt early" -- the 30-minute clock ran from the model's last answer (15:49 -> 16:19), not
// from his reading and typing. The Chat page pings presence after a real interaction (never for visibility alone): that
// counts as use of a taken-over card. "Keep 30 more min" moves the give-back 30 minutes later, never more than 3 hours
// ahead of now. Both are kept in takeover.json, like the idle clock.
const at = (hm) => Date.parse(`2026-12-07T${hm}:00Z`);
async function freedAt(hm, more = {}) {
    const c = { t: at(hm) };
    const ls = { ownServer: false, lastChatAt: null, startedAt: null, command: null };
    const w = world({ extra: { now: () => c.t, launchState: () => ls, stopEngine: () => {}, idleMs: () => 30 * 60000, ...more } });
    await w.tk.start('local-rocm1');
    w.q.open().prepare("UPDATE queue_items SET status='cancelled' WHERE id=?").run(w.item.id);
    assert.ok(await until(() => w.tk.state().lanes['local-rocm1'].phase === 'free'));
    return { ...w, c, ls };
}
const laneRow = (w) => w.q.lanes().find((l) => l.lane === 'local-rocm1');

test('presence: Kyle in Chat counts as use -- the card stays while it is recent and goes back 30 min after it', async () => {
    const w = await freedAt('10:00');
    w.c.t = at('10:25');
    assert.deepStrictEqual(w.tk.presence(), { ok: true, lanes: [{ lane: 'local-rocm1', giveBackAt: '2026-12-07T10:55:00.000Z' }] });
    assert.strictEqual(w.tk.records()[0].giveBackAt, '2026-12-07T10:55:00.000Z', 'the line shows the later time');
    w.c.t = at('10:40');
    w.tk.checkIdle();
    assert.ok(w.tk.state().lanes['local-rocm1'], '10:40: 15 min after he was last there, still his');
    assert.strictEqual(laneRow(w).paused, 1);
    w.c.t = at('10:56');
    w.tk.checkIdle();
    assert.strictEqual(w.tk.state().lanes['local-rocm1'], undefined, '10:56: 31 min after it, given back');
    assert.strictEqual(laneRow(w).paused, 0);
    w.tk.stop();
});

test('presence: one older than the idle limit does not keep the card; nothing held -> nothing to note', async () => {
    const w = await freedAt('10:00');
    w.c.t = at('10:05');
    w.tk.presence();
    w.c.t = at('10:36');
    w.tk.checkIdle();
    assert.strictEqual(w.tk.state().lanes['local-rocm1'], undefined, '31 min after the last presence: given back');
    assert.deepStrictEqual(w.tk.presence(), { ok: true, lanes: [] }, 'no take-over: nothing changes');
    w.tk.stop();
});

test('presence: a take-over still stopping is not touched (its clock has not started)', async () => {
    let clock = at('10:00');
    const w = world({ extra: { now: () => clock, launchState: () => ({}), idleMs: () => 30 * 60000 } });
    await w.tk.start('local-rocm1');
    assert.strictEqual(w.tk.state().lanes['local-rocm1'].phase, 'stopping');
    clock = at('10:05');
    assert.deepStrictEqual(w.tk.presence(), { ok: true, lanes: [] });
    assert.strictEqual(w.tk.state().lanes['local-rocm1'].activeAt, undefined);
    w.tk.stop();
});

test('keep: "Keep 30 more min" moves the give-back 30 minutes later, and the card is kept until then', async () => {
    const w = await freedAt('10:00');
    assert.strictEqual(w.tk.records()[0].giveBackAt, '2026-12-07T10:30:00.000Z');
    w.c.t = at('10:10');
    assert.deepStrictEqual(w.tk.keep('local-rocm1'), { ok: true, lane: 'local-rocm1', giveBackAt: '2026-12-07T11:00:00.000Z', capped: false });
    assert.strictEqual(w.tk.records()[0].giveBackAt, '2026-12-07T11:00:00.000Z');
    w.c.t = at('10:45');
    w.tk.checkIdle();
    assert.ok(w.tk.state().lanes['local-rocm1'], '10:45: kept (the plain clock said 10:30)');
    // presence later than the kept time: the later of the two
    w.c.t = at('10:50');
    w.tk.presence();
    assert.strictEqual(w.tk.records()[0].giveBackAt, '2026-12-07T11:20:00.000Z');
    w.c.t = at('11:10');
    w.tk.checkIdle();
    assert.ok(w.tk.state().lanes['local-rocm1'], '11:10: presence at 10:50 holds it');
    w.c.t = at('11:21');
    w.tk.checkIdle();
    assert.strictEqual(w.tk.state().lanes['local-rocm1'], undefined, '11:21: given back');
    assert.strictEqual(laneRow(w).paused, 0);
    w.tk.stop();
});

test('keep: each click adds 30 min to the time shown, never more than 3 hours ahead of now', async () => {
    const w = await freedAt('10:00');
    w.c.t = at('10:10');
    const shown = [];
    for (let i = 0; i < 7; i++) { const k = w.tk.keep('local-rocm1'); shown.push([k.giveBackAt.slice(11, 16), k.capped]); }
    assert.deepStrictEqual(shown, [['11:00', false], ['11:30', false], ['12:00', false], ['12:30', false], ['13:00', false], ['13:10', true], ['13:10', true]],
        'capped at 10:10 + 3 h');
    assert.strictEqual(w.tk.records()[0].giveBackAt, '2026-12-07T13:10:00.000Z');
    // a gone-by give-back time is counted from now (the tick has not run yet)
    w.c.t = at('13:30');
    assert.deepStrictEqual(w.tk.keep('local-rocm1'), { ok: true, lane: 'local-rocm1', giveBackAt: '2026-12-07T14:00:00.000Z', capped: false });
    const rec = w.tk.records()[0];
    assert.deepStrictEqual(rec.keep, { post: '/api/lanes/takeover/keep', body: { lane: 'local-rocm1' }, minutes: 30, maxAheadMinutes: 180 });
    assert.deepStrictEqual(rec.presence, { post: '/api/lanes/takeover/presence' });
    w.tk.stop();
});

test('keep: refused for a lane not taken over or still stopping; a running lane offers neither keep nor presence', async () => {
    const w = world({ extra: { launchState: () => ({}) } });
    const run = w.tk.records()[0];
    assert.strictEqual(run.state, 'running');
    assert.strictEqual(run.keep, undefined);
    assert.strictEqual(run.presence, undefined);
    assert.strictEqual(w.tk.keep('local-rocm1').ok, false);
    assert.match(w.tk.keep('local-rocm1').reason, /not taken over/);
    await w.tk.start('local-rocm1');
    const k = w.tk.keep('local-rocm1');
    assert.strictEqual(k.ok, false);
    assert.match(k.reason, /stopping/);
    w.tk.stop();
});

test('presence and keep survive a dashboard restart (takeover.json): the same give-back time, nothing given back early', async () => {
    const w = await freedAt('10:00');
    w.c.t = at('10:20');
    w.tk.presence();
    w.tk.keep('local-rocm1');   // 10:50 + 30 = 11:20
    assert.strictEqual(w.tk.records()[0].giveBackAt, '2026-12-07T11:20:00.000Z');
    w.tk.stop();
    // a new instance: nothing in memory, the core's lastChatAt gone
    let clock = at('10:30');
    const tk2 = T.createTakeover({ queue: w.q, readQueue: () => ({ running: {}, runtimes: {} }), laneRecords: () => [], tokenize: tokenizeCommand,
        stateFile: path.join(w.dir, 'takeover.json'), now: () => clock, launchState: () => ({ ownServer: false, lastChatAt: null }), stopEngine: () => {},
        idleMs: () => 30 * 60000, idleCheckMs: 3600000 });
    assert.strictEqual(tk2.records()[0].giveBackAt, '2026-12-07T11:20:00.000Z');
    clock = at('11:15');
    tk2.checkIdle();
    assert.ok(tk2.state().lanes['local-rocm1'], '11:15: kept until 11:20');
    assert.strictEqual(laneRow(w).paused, 1);
    clock = at('11:21');
    tk2.checkIdle();
    assert.strictEqual(tk2.state().lanes['local-rocm1'], undefined);
    assert.strictEqual(laneRow(w).paused, 0);
    tk2.stop();
});

// the routes: POST only (a GET that holds a card could be fetched by anything that follows a link)
test('routes: POST /api/lanes/takeover/presence and /keep; keep needs a lane; refused -> 409', async () => {
    const routes = [];
    const ctx = { route: (r) => routes.push(r), parseBody: async (req) => req.body || '' };
    const calls = [];
    const fake = { state: () => ({}), presence: () => { calls.push('presence'); return { ok: true, lanes: [] }; },
        keep: (lane) => { calls.push(`keep ${lane}`); return lane === 'local-rocm1' ? { ok: true, lane, giveBackAt: 'x', capped: false } : { ok: false, reason: `${lane} is not taken over` }; } };
    require('../routes/takeover.js')(ctx, fake);
    const find = (m, p) => routes.find((r) => r.method === m && r.path === p);
    assert.ok(find('POST', '/api/lanes/takeover/presence'));
    assert.ok(find('POST', '/api/lanes/takeover/keep'));
    assert.ok(!routes.some((r) => r.method !== 'POST' && /presence|keep/.test(r.path)), 'never on GET');
    const call = async (p, body) => {
        const res = { code: 0, out: '', writeHead(c) { this.code = c; }, end(s) { this.out = s; } };
        await find('POST', p).handle({ body: body == null ? '' : JSON.stringify(body) }, res);
        return { code: res.code, body: JSON.parse(res.out) };
    };
    assert.deepStrictEqual(await call('/api/lanes/takeover/presence', {}), { code: 200, body: { ok: true, lanes: [] } });
    assert.strictEqual((await call('/api/lanes/takeover/keep', {})).code, 400);
    assert.strictEqual((await call('/api/lanes/takeover/keep', { lane: 'local-rocm1' })).code, 200);
    assert.strictEqual((await call('/api/lanes/takeover/keep', { lane: 'other' })).code, 409);
    assert.deepStrictEqual(calls, ['presence', 'keep local-rocm1', 'keep other']);
});
