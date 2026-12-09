'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createQueue } = require('../lib/queue');
const LM = require('../lib/lanemanager');
const Lab = require('../lib/labmanager');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'lmdash-lanemgr-'));
let seq = 0;

function makeQueue() {
    const dir = path.join(TMP, `q${++seq}`);
    fs.mkdirSync(dir, { recursive: true });
    const q = createQueue({ dbPath: path.join(dir, 'bench.sqlite'), envFiles: [] });
    q.open().prepare("INSERT OR IGNORE INTO queue_lanes (lane, paused, runtime_json) VALUES ('local-rocm1', 0, ?)").run(JSON.stringify({ devices: ['ROCm1'], gpu: 'RX 7900 XTX #2' }));
    q.open().prepare("INSERT OR IGNORE INTO queue_lanes (lane, paused, runtime_json) VALUES ('local-gpu', 0, ?)").run(JSON.stringify({ devices: ['ROCm0'], gpu: 'RX 7900 XTX #1' }));
    return { dir, q };
}

test('adaptProfileConfig rewrites -dev and avoids port 8080', () => {
    const out = LM.adaptProfileConfig({
        rawCommand: '/b/llama-server -m /m/q.gguf --port 8080 -dev ROCm1 -c 131072',
        devices: [{ id: 'ROCm1', share: 100 }],
    }, ['ROCm0']);
    assert.ok(out.rawCommand.includes('-dev ROCm0'));
    assert.ok(!out.rawCommand.includes('-dev ROCm1'));
    assert.ok(out.rawCommand.includes('--port 8097'));
    assert.deepStrictEqual(out.devices, [{ id: 'ROCm0', share: 100 }]);
});

test('lane manager waits for running item to finish, launches model, delivers wake, stops model BEFORE releasing lane', async () => {
    const { q } = makeQueue();
    let running = { 'local-rocm1': { id: 101, env: { CODEBENCH_DEVICES: 'ROCm1' } } };
    const ls = { state: 'stopped', ownServer: false, attached: null, pending: false };
    let busy = false;
    const events = [];

    const mgr = LM.createLaneManager({
        config: () => ({ launchProfile: 'qwen4-profile', laneManager: { lane: 'local-rocm1', maxMinutes: 10 } }),
        queue: q,
        readQueue: () => ({ running, runtimes: { 'local-rocm1': { devices: ['ROCm1'] }, 'local-gpu': { devices: ['ROCm0'] } } }),
        launchState: () => ls,
        startProfile: async (prof, devs) => {
            events.push(`start:${prof}:${devs.join(',')}`);
            ls.ownServer = true;
            ls.state = 'ready';
            return { ok: true };
        },
        stopEngine: async () => {
            // Lane MUST still be paused while stopping engine so next benchmark never overlaps!
            assert.strictEqual(q.lanes().find((l) => l.lane === 'local-rocm1').paused, 1);
            events.push('stopEngine');
            ls.ownServer = false;
            ls.state = 'stopped';
        },
        deliver: async () => {
            if (events.includes('deliver')) return { delivered: false, reason: 'no events' };   // nothing more for this check-in
            events.push('deliver');
            busy = true;
            setTimeout(() => { busy = false; }, 30);
            return { delivered: true };
        },
        isBusy: async () => busy,
        pollMs: 10,
        waitPollMs: 10000,
    });

    // Item is running: maybeBorrow arms lane (paused_by='lab-manager') and waits without launching
    const r1 = await mgr.maybeBorrow();
    assert.strictEqual(r1.borrowed, true);
    assert.strictEqual(r1.phase, 'waiting');
    const laneRow1 = q.lanes().find((l) => l.lane === 'local-rocm1');
    assert.strictEqual(laneRow1.paused, 1);
    assert.strictEqual(laneRow1.paused_by, 'lab-manager');
    assert.deepStrictEqual(laneRow1.held, ['ROCm1']);
    assert.deepStrictEqual(events, [], 'did not launch while benchmark item was still running');

    // Running item finishes -> advance launches, delivers, waits for turn end, stops engine, releases lane
    running = {};
    await mgr.advance();
    for (let i = 0; i < 60 && mgr.phase() !== 'idle'; i++) await new Promise((r) => setTimeout(r, 15));

    assert.strictEqual(mgr.phase(), 'idle');
    assert.deepStrictEqual(events, ['start:qwen4-profile:ROCm1', 'deliver', 'stopEngine']);
    const laneRow2 = q.lanes().find((l) => l.lane === 'local-rocm1');
    assert.strictEqual(laneRow2.paused, 0, 'lane returned to benchmarks');
    assert.deepStrictEqual(laneRow2.held || [], []);
    mgr.stop();
});

test('lane manager enforces hard wall cap, aborts stuck turn, and still returns the card', async () => {
    const { q } = makeQueue();
    let t = 1_000_000;
    const ls = { state: 'stopped', ownServer: false, attached: null, pending: false };
    let busy = false;
    let aborted = 0;
    let stoppedEngine = 0;

    const mgr = LM.createLaneManager({
        config: () => ({ launchProfile: 'qwen4-profile', laneManager: { lane: 'local-rocm1', maxMinutes: 2 } }),
        queue: q,
        readQueue: () => ({ running: {}, runtimes: { 'local-rocm1': { devices: ['ROCm1'] } } }),
        launchState: () => ls,
        startProfile: async () => { ls.ownServer = true; ls.state = 'ready'; return { ok: true }; },
        stopEngine: async () => { stoppedEngine += 1; ls.ownServer = false; ls.state = 'stopped'; },
        deliver: async () => { busy = true; return { delivered: true }; },
        isBusy: async () => { t += 60 * 1000; return busy; },
        abortTurn: async () => { aborted += 1; busy = false; },
        now: () => t,
        pollMs: 5,
    });

    await mgr.maybeBorrow();
    for (let i = 0; i < 60 && mgr.phase() !== 'idle'; i++) await new Promise((r) => setTimeout(r, 10));

    assert.strictEqual(mgr.phase(), 'idle');
    assert.strictEqual(aborted, 1, 'stuck turn aborted at wall cap');
    assert.strictEqual(stoppedEngine, 1, 'engine stopped after abort');
    assert.strictEqual(q.lanes().find((l) => l.lane === 'local-rocm1').paused, 0, 'lane returned even after wall cap');
    mgr.stop();
});

test('startup recover() immediately releases any stale lab-manager hold without touching takeover holds', () => {
    const { q } = makeQueue();
    q.holdLane('local-rocm1', ['ROCm1'], { actor: 'lab-manager', note: 'stale hold' });
    q.holdLane('local-gpu', ['ROCm0'], { actor: 'takeover', note: 'Kyle takeover' });

    const mgr = LM.createLaneManager({ queue: q });
    const released = mgr.recover();
    assert.deepStrictEqual(released, ['local-rocm1']);
    assert.strictEqual(q.lanes().find((l) => l.lane === 'local-rocm1').paused, 0);
    assert.strictEqual(q.lanes().find((l) => l.lane === 'local-gpu').paused, 1, 'takeover hold untouched');
    mgr.stop();
});

test('labmanager triggers laneManager borrow on ENDED event when opencode has no running model, and pushes on ask/notify', async () => {
    const { dir, q } = makeQueue();
    const labDir = path.join(dir, 'lab');
    fs.mkdirSync(labDir, { recursive: true });
    const inboxFile = path.join(dir, 'inbox.jsonl');
    const threadFile = path.join(dir, 'thread.jsonl');
    fs.writeFileSync(inboxFile, `${JSON.stringify({ at: new Date().toISOString(), kind: 'ended', id: 7642, lane: 'laptop-4090', label: 'qwen4-test', status: 'done' })}\n`);

    let cfgObj = {
        labManager: {
            dir: labDir, inbox: inboxFile, thread: threadFile,
            wake: 'between', wakeMinutes: 60, launchProfile: 'qwen4-profile',
            laneManager: { lane: 'local-rocm1', maxMinutes: 10 },
        },
    };
    const pushes = [];
    let borrowed = 0;
    const fakeLaneMgr = {
        phase: () => 'idle',
        maybeBorrow: async () => { borrowed += 1; return { borrowed: true, phase: 'waiting', lane: 'local-rocm1' }; },
        advance: async () => ({ phase: 'idle' }),
        cancelWait: () => {},
        state: () => ({ phase: 'idle' }),
    };
    const lm = Lab.createLabManager({
        config: () => cfgObj,
        saveConfig: async (c) => { cfgObj = { ...cfgObj, labManager: c }; },
        chats: {
            live: async () => ({ live: false, reason: 'no model is running', backend: 'opencode' }),
            deliver: async () => ({ delivered: true }),
            ask: () => new Promise(() => {}),
        },
        logsDir: dir,
        pushNotify: async (p) => { pushes.push(p); return { ok: true, sent: 1, failed: 0, removed: 0, total: 1 }; },
        laneManager: fakeLaneMgr,
    });

    const r = await lm.tick();
    assert.strictEqual(borrowed, 1, 'triggered lane borrow when opencode had no model and an ENDED event arrived');
    assert.strictEqual(r.reason, 'lane-borrow:waiting');

    // Control laneBorrow is exposed and updates config
    const ctrl = lm.def.controls().find((c) => c.key === 'laneBorrow');
    assert.strictEqual(ctrl.value, 'local-rocm1');
    await lm.def.control('laneBorrow', 'off');
    assert.strictEqual(cfgObj.labManager.laneManager.lane, 'off');

    // notify() and ask() both dispatch push notifications
    await lm.notify({ title: 'Lane crashed', body: 'local-gpu died', urgency: 'high' });
    lm.ask({ title: 'Release cloud run?', detail: 'POST /api/queue/items', timeoutMs: 60000 });
    assert.strictEqual(pushes.length, 2);
    assert.strictEqual(pushes[0].title, 'Lane crashed');
    assert.strictEqual(pushes[1].title, 'Lab manager needs approval');
});

// 2026-12-08 (Kyle: "No reason to put a ten minute limit on the wake. Let it run as long as it needs to."):
// maxMinutes 0 / null = no wall cap on the turn; the model's READY wait keeps its own timeout (readyMinutes, default 15),
// and a turn whose engine went away no longer holds the card.
function noCapHarness({ laneCfg, onStart, isBusyFn, launchStateFn }) {
    const { q } = makeQueue();
    const clock = { t: 5_000_000 };
    const ls = { state: 'stopped', ownServer: false, attached: null, pending: false };
    const seen = { aborted: 0, stopped: 0, logs: [] };
    const mgr = LM.createLaneManager({
        config: () => ({ launchProfile: 'qwen4-profile', laneManager: { lane: 'local-rocm1', ...laneCfg } }),
        queue: q,
        readQueue: () => ({ running: {}, runtimes: { 'local-rocm1': { devices: ['ROCm1'] } } }),
        launchState: launchStateFn ? () => launchStateFn(ls, clock) : () => ls,
        startProfile: async () => { onStart(ls); return { ok: true }; },
        stopEngine: async () => { seen.stopped += 1; ls.ownServer = false; ls.state = 'stopped'; },
        deliver: async () => ({ delivered: true }),
        isBusy: async () => isBusyFn(clock, ls),
        abortTurn: async () => { seen.aborted += 1; },
        now: () => clock.t,
        pollMs: 1,
        log: (m) => seen.logs.push(m),
    });
    return { q, mgr, clock, ls, seen };
}

test('settings: maxMinutes 0 or null = no wall cap; a missing key keeps the 10-minute default; readyMinutes defaults to 15', () => {
    const s = (lm) => LM.createLaneManager({ config: () => ({ launchProfile: 'p', laneManager: { lane: 'local-rocm1', ...lm } }), queue: { lanes: () => [] } }).settings();
    assert.strictEqual(s({ maxMinutes: 0 }).maxMinutes, null);
    assert.strictEqual(s({ maxMinutes: null }).maxMinutes, null);
    assert.strictEqual(s({}).maxMinutes, 10, 'missing key: unchanged default');
    assert.strictEqual(s({ maxMinutes: 25 }).maxMinutes, 25);
    assert.strictEqual(s({}).readyMinutes, 15);
    assert.strictEqual(s({ readyMinutes: 4 }).readyMinutes, 4);
});

test('no wall cap: a 2-hour turn runs to its end, is never aborted, and the card goes back when it ends', async () => {
    const h = noCapHarness({
        laneCfg: { maxMinutes: 0 },
        onStart: (ls) => { ls.ownServer = true; ls.state = 'ready'; },
        // each poll is 1 fake minute; the turn ends after 120 of them
        isBusyFn: (clock) => { clock.t += 60 * 1000; return clock.t < 5_000_000 + 120 * 60 * 1000; },
    });
    await h.mgr.maybeBorrow();
    for (let i = 0; i < 400 && h.mgr.phase() !== 'idle'; i++) await new Promise((r) => setTimeout(r, 5));
    assert.strictEqual(h.mgr.phase(), 'idle');
    assert.strictEqual(h.seen.aborted, 0, 'never aborted: no wall cap');
    assert.ok(h.clock.t >= 5_000_000 + 120 * 60 * 1000, 'the turn ran its full 2 hours');
    assert.strictEqual(h.seen.stopped, 1);
    assert.strictEqual(h.q.lanes().find((l) => l.lane === 'local-rocm1').paused, 0, 'card returned at the turn\'s end');
    assert.ok(h.seen.logs.some((m) => /no wall cap/.test(m)), h.seen.logs.join('\n'));
    h.mgr.stop();
});

test('no wall cap still fails a load that never becomes ready, at readyMinutes (not at a turn cap)', async () => {
    const h = noCapHarness({
        laneCfg: { maxMinutes: 0, readyMinutes: 3 },
        onStart: (ls) => { ls.ownServer = true; ls.state = 'loading'; ls.pending = true; },
        isBusyFn: () => false,
        launchStateFn: (ls, clock) => { clock.t += 30 * 1000; return ls; },
    });
    await h.mgr.maybeBorrow();
    for (let i = 0; i < 400 && h.mgr.phase() !== 'idle'; i++) await new Promise((r) => setTimeout(r, 5));
    assert.strictEqual(h.mgr.phase(), 'idle');
    assert.match(String(h.mgr.state().lastError), /did not become ready within 3 min/);
    // every launchState() read is 30 fake seconds (a few happen outside the load loop): ~3 min, well short of the old 10
    assert.ok(h.clock.t - 5_000_000 < 6 * 60 * 1000, `failed at ~3 min, not at 10 (${(h.clock.t - 5_000_000) / 60000} min)`);
    assert.strictEqual(h.seen.stopped, 1, 'its own engine stopped');
    assert.strictEqual(h.q.lanes().find((l) => l.lane === 'local-rocm1').paused, 0, 'card returned');
    h.mgr.stop();
});

test('no wall cap: an engine that dies mid-turn ends the wait (turn aborted, card returned), it never holds the lane forever', async () => {
    let polls = 0;
    const h = noCapHarness({
        laneCfg: { maxMinutes: 0 },
        onStart: (ls) => { ls.ownServer = true; ls.state = 'ready'; },
        // the turn stays busy forever; after 5 polls the engine is gone
        isBusyFn: (clock, ls) => { clock.t += 60 * 1000; polls += 1; if (polls === 5) { ls.ownServer = false; ls.state = 'stopped'; } return true; },
    });
    await h.mgr.maybeBorrow();
    for (let i = 0; i < 400 && h.mgr.phase() !== 'idle'; i++) await new Promise((r) => setTimeout(r, 5));
    assert.strictEqual(h.mgr.phase(), 'idle');
    assert.strictEqual(h.seen.aborted, 1, 'the orphaned turn is aborted');
    assert.ok(polls < 30, `stopped waiting soon after the engine went (${polls} polls)`);
    assert.match(String(h.mgr.state().lastError), /engine stopped during the turn/);
    assert.strictEqual(h.q.lanes().find((l) => l.lane === 'local-rocm1').paused, 0, 'card returned');
    h.mgr.stop();
});

// 12-08 (Kyle: switch to the local model "effortlessly" when Claude's limits hit): his switch borrows the lane at the running
// item's end (the note names that item), sends his queued messages when the model is up, and KEEPS the card while the chat is
// on local -- it goes back when he switches away or after idleMinutes with nothing to do, engine stopped before the lane.
test('Kyle\'s local session: waits for the item (named), sends his messages, keeps the card while on local, gives it back on switch-away', async () => {
    const { q } = makeQueue();
    let t = 1_000_000;
    let running = { 'local-rocm1': { id: 7621, label: 'avalon-fn-closing-lines-paste-profile', started_at: '2026-12-08 21:00:00', env: { CODEBENCH_DEVICES: 'ROCm1' } } };
    const ls = { state: 'stopped', ownServer: false, attached: null, pending: false };
    let backend = 'opencode';
    const events = [];
    const notes = [];
    const mgr = LM.createLaneManager({
        config: () => ({ launchProfile: 'qwen4-profile', timeZone: 'America/Denver', laneManager: { lane: 'local-rocm1', maxMinutes: 0, idleMinutes: 15 } }),
        queue: q,
        readQueue: () => ({ running, runtimes: { 'local-rocm1': { devices: ['ROCm1'] } } }),
        launchState: () => ls,
        startProfile: async () => { events.push('start'); ls.ownServer = true; ls.state = 'ready'; return { ok: true }; },
        stopEngine: async () => { assert.strictEqual(q.lanes().find((l) => l.lane === 'local-rocm1').paused, 1, 'engine stops before the lane goes back'); events.push('stop'); ls.ownServer = false; ls.state = 'stopped'; },
        deliver: async () => { events.push('deliver'); return { delivered: true }; },
        onReady: async () => { events.push('ready'); return { delivered: true }; },
        chatBackend: async () => backend,
        note: (x) => notes.push(x),
        isBusy: async () => false,
        now: () => t,
        pollMs: 5,
        waitPollMs: 100000,
    });
    const r = await mgr.forOwner();
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.phase, 'waiting');
    assert.match(r.note, /waiting for the card: local-rocm1 is running avalon-fn-closing-lines-paste-profile \(item 7621\), started 2:00 PM/);
    assert.match(r.note, /switch to Claude Code or Gemini, or take the lane over now/);
    assert.strictEqual(q.lanes().find((l) => l.lane === 'local-rocm1').paused_by, 'lab-manager');
    assert.deepStrictEqual(events, [], 'nothing launched while the item runs');
    running = {};
    await mgr.advance();
    for (let i = 0; i < 100 && !events.includes('ready'); i++) await new Promise((res) => setTimeout(res, 5));
    assert.deepStrictEqual(events, ['start', 'ready'], 'his queued messages go, not a wake');
    t += 10 * 60 * 1000;   // 10 idle minutes: still his
    await new Promise((res) => setTimeout(res, 40));
    assert.strictEqual(mgr.phase(), 'running', 'the card stays while the chat is on local');
    backend = 'claude';    // he switches away
    for (let i = 0; i < 100 && mgr.phase() !== 'idle'; i++) await new Promise((res) => setTimeout(res, 5));
    assert.strictEqual(mgr.phase(), 'idle');
    assert.deepStrictEqual(events, ['start', 'ready', 'stop']);
    assert.strictEqual(q.lanes().find((l) => l.lane === 'local-rocm1').paused, 0, 'lane back to the tests');
    assert.ok(notes.some((x) => /local model is up/.test(x)) && notes.some((x) => /card: local-rocm1 held .* \(\d+ min\) for your chat; returned to the tests/.test(x)), notes.join(' | '));
    mgr.stop();
});

test('a wake borrow that Kyle writes into stays his (touch); idle past idleMinutes gives the card back; a lane paused by someone else is not taken', async () => {
    const { q } = makeQueue();
    let t = 1_000_000;
    const ls = { state: 'stopped', ownServer: false, attached: null, pending: false };
    let busy = false;
    const events = [];
    const mgr = LM.createLaneManager({
        config: () => ({ launchProfile: 'p', laneManager: { lane: 'local-rocm1', maxMinutes: 0, idleMinutes: 15 } }),
        queue: q,
        readQueue: () => ({ running: {}, runtimes: { 'local-rocm1': { devices: ['ROCm1'] } } }),
        launchState: () => ls,
        startProfile: async () => { ls.ownServer = true; ls.state = 'ready'; return { ok: true }; },
        stopEngine: async () => { events.push('stop'); ls.ownServer = false; ls.state = 'stopped'; },
        deliver: async () => { events.push('wake'); busy = true; setTimeout(() => { mgr.touch(); busy = false; }, 20); return { delivered: true }; },
        chatBackend: async () => 'opencode',
        isBusy: async () => busy,
        now: () => t,
        pollMs: 5,
        waitPollMs: 100000,
    });
    await mgr.maybeBorrow();
    for (let i = 0; i < 100 && !events.includes('wake'); i++) await new Promise((res) => setTimeout(res, 5));
    await new Promise((res) => setTimeout(res, 80));
    assert.strictEqual(mgr.phase(), 'running', 'the wake ended but Kyle wrote during it: the engine stays');
    assert.ok(!events.includes('stop'));
    t += 16 * 60 * 1000;
    for (let i = 0; i < 100 && mgr.phase() !== 'idle'; i++) await new Promise((res) => setTimeout(res, 5));
    assert.deepStrictEqual(events, ['wake', 'stop'], 'idle 16 min > 15: the card goes back');
    q.holdLane('local-rocm1', ['ROCm1'], { actor: 'takeover', note: 'Kyle took it' });
    const r = await mgr.forOwner();
    assert.strictEqual(r.ok, false);
    assert.match(r.reason, /paused \(takeover\)/);
    mgr.stop();
});

test('switching away from local while the lane still waits for its item drops the wait (the lane takes its next item)', async () => {
    const { q } = makeQueue();
    const mgr = LM.createLaneManager({
        config: () => ({ launchProfile: 'p', laneManager: { lane: 'local-rocm1', maxMinutes: 0 } }),
        queue: q,
        readQueue: () => ({ running: { 'local-rocm1': { id: 1, label: 'x', env: { CODEBENCH_DEVICES: 'ROCm1' } } }, runtimes: { 'local-rocm1': { devices: ['ROCm1'] } } }),
        launchState: () => ({ state: 'stopped' }),
        startProfile: async () => { throw new Error('must not launch'); },
        waitPollMs: 100000,
    });
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'labmgr-sw-'));
    fs.mkdirSync(path.join(root, 'm'));
    const lab = Lab.createLabManager({ config: () => ({ labManager: { dir: path.join(root, 'm'), thread: path.join(root, 't.jsonl') } }), saveConfig: async () => {}, chats: {}, logsDir: root, laneManager: mgr });
    const r = await lab.def.needModel({ reason: 'switch' });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(q.lanes().find((l) => l.lane === 'local-rocm1').paused, 1);
    lab.def.onSwitch({ from: 'opencode', to: 'claude' });
    assert.strictEqual(mgr.phase(), 'idle');
    assert.strictEqual(q.lanes().find((l) => l.lane === 'local-rocm1').paused, 0, 'the lane is free again');
    mgr.stop();
});

test('switch-away gives the card back even while the chat stays busy on its new agent; a wait whose hold was taken says so', async () => {
    const { q } = makeQueue();
    const ls = { state: 'stopped', ownServer: false };
    let backend = 'opencode';
    const events = [];
    const notes = [];
    const mgr = LM.createLaneManager({
        config: () => ({ launchProfile: 'p', laneManager: { lane: 'local-rocm1', maxMinutes: 0 } }),
        queue: q,
        readQueue: () => ({ running: {}, runtimes: { 'local-rocm1': { devices: ['ROCm1'] } } }),
        launchState: () => ls,
        startProfile: async () => { ls.ownServer = true; ls.state = 'ready'; return { ok: true }; },
        stopEngine: async () => { events.push('stop'); ls.ownServer = false; ls.state = 'stopped'; },
        onReady: async () => ({ delivered: true }),
        chatBackend: async () => backend,
        isBusy: async () => true,   // a Claude Code turn runs after the switch: the chat is busy the whole time
        note: (x) => notes.push(x),
        pollMs: 5,
        waitPollMs: 100000,
    });
    await mgr.forOwner();
    for (let i = 0; i < 100 && mgr.phase() !== 'running'; i++) await new Promise((r) => setTimeout(r, 5));
    assert.strictEqual(mgr.phase(), 'running');
    backend = 'claude';
    for (let i = 0; i < 100 && mgr.phase() !== 'idle'; i++) await new Promise((r) => setTimeout(r, 5));
    assert.strictEqual(mgr.phase(), 'idle', 'not held while Claude Code keeps the chat busy');
    assert.deepStrictEqual(events, ['stop']);
    // a wait whose hold someone else released
    const busyQ = makeQueue().q;
    const m2 = LM.createLaneManager({
        config: () => ({ launchProfile: 'p', laneManager: { lane: 'local-rocm1' } }),
        queue: busyQ,
        readQueue: () => ({ running: { 'local-rocm1': { id: 1, label: 'x', env: { CODEBENCH_DEVICES: 'ROCm1' } } }, runtimes: { 'local-rocm1': { devices: ['ROCm1'] } } }),
        launchState: () => ({ state: 'stopped' }),
        startProfile: async () => ({ ok: true }),
        note: (x) => notes.push(x),
        waitPollMs: 100000,
    });
    await m2.forOwner();
    busyQ.releaseLane('local-rocm1', { actor: 'lab-manager', note: 'resumed by hand' });
    await m2.advance();
    assert.strictEqual(m2.phase(), 'idle');
    assert.ok(notes.some((x) => /wait for local-rocm1's card was dropped/.test(x)), notes.join(' | '));
    mgr.stop(); m2.stop();
});

// Kyle 12-08 evening: "I don't see any reason to wait by default" -- his borrow takes a busy lane over (the item paused for
// continuance by lib/takeover.js), frees its kept engine, loads the local model, and gives the lane back through the
// take-over; the status line says each step and the borrow is logged (start, end, minutes, how, what it did).
test('Kyle\'s busy lane: taken over for him (one dashboard hold), the manager\'s model loads on it, the hold stays his; refused -> waits', async () => {
    const { q } = makeQueue();
    let running = { 'local-rocm1': { id: 7917, label: 'closeline-edge-avalon-home-reload-storm', env: { CODEBENCH_DEVICES: 'ROCm1' } } };
    const ls = { state: 'stopped', ownServer: false };
    const tk = { lanes: {} }; const calls = [];
    const takeover = {
        start: async (lane) => { calls.push('start'); q.holdLane(lane, ['ROCm1'], { actor: 'takeover', note: 't' }); tk.lanes[lane] = { phase: 'stopping', devices: ['ROCm1'] }; setTimeout(() => { running = {}; tk.lanes[lane].phase = 'free'; }, 20); return { ok: true }; },
        state: () => JSON.parse(JSON.stringify(tk)),
        free: async () => { calls.push('free'); return { ok: true }; },
        giveBack: (lane) => { calls.push('giveBack'); delete tk.lanes[lane]; return q.releaseLane(lane, { actor: 'takeover' }); },
    };
    let backend = 'opencode';
    const statuses = []; const notes = [];
    const mgr = LM.createLaneManager({
        config: () => ({ launchProfile: 'manager · llama.cpp b12973 Qwen4-35B-A3B UD-IQ4_XS · 262k', laneManager: { lane: 'local-rocm1', maxMinutes: 0 } }),
        queue: q, takeover,
        readQueue: () => ({ running, runtimes: { 'local-rocm1': { devices: ['ROCm1'] } } }),
        launchState: () => ls,
        startProfile: async () => { calls.push('load'); ls.ownServer = true; ls.state = 'ready'; return { ok: true }; },
        stopEngine: async () => { calls.push('stop'); ls.ownServer = false; ls.state = 'stopped'; },
        onReady: async () => { calls.push('ready'); return { delivered: true }; },
        chatBackend: async () => backend,
        isBusy: async () => false,
        onStatus: (t) => statuses.push(t), note: (x) => notes.push(x),
        pollMs: 5, waitPollMs: 100000,
    });
    const r = await mgr.forOwner();
    assert.strictEqual(r.ok, true);
    assert.match(r.note, /^pausing closeline-edge-avalon-home-reload-storm \(item 7917\) for later \(it continues from where it stopped, its rest queued next\); loading Qwen4-35B-A3B UD-IQ4_XS on ROCm1…/);
    for (let i = 0; i < 200 && !calls.includes('ready'); i++) await new Promise((res) => setTimeout(res, 5));
    for (let i = 0; i < 50 && mgr.phase() !== 'idle'; i++) await new Promise((res) => setTimeout(res, 5));
    assert.deepStrictEqual(calls, ['start', 'free', 'load', 'ready'], 'the item paused, its kept engine freed, ours loaded, Kyle\'s messages sent');
    assert.strictEqual(mgr.phase(), 'idle', 'the Lab manager is done: the hold is Kyle\'s');
    backend = 'claude';
    await new Promise((res) => setTimeout(res, 40));
    assert.ok(!calls.includes('giveBack') && !calls.includes('stop'), 'switching agents never gives the card back');
    assert.strictEqual(q.lanes().find((l) => l.lane === 'local-rocm1').paused_by, 'takeover');
    assert.ok(statuses.some((t) => /^holding local-rocm1 for you: pausing closeline-edge/.test(t)) && statuses.some((t) => /^loading the local model on ROCm1 \(your hold of local-rocm1\)/.test(t)), statuses.join(' | '));
    assert.ok(notes.some((x) => /^card: local-rocm1 held for you \(dashboard\); Qwen4-35B-A3B UD-IQ4_XS is up on ROCm1 and serves whichever chat you use/.test(x)), notes.join(' | '));
    // refused (near its cap): falls back to waiting for the item's end, and says why
    q.releaseLane('local-rocm1', { actor: 'takeover' }); delete tk.lanes['local-rocm1']; ls.ownServer = false; ls.state = 'stopped';
    running = { 'local-rocm1': { id: 7918, label: 'x', env: { CODEBENCH_DEVICES: 'ROCm1' } } };
    takeover.start = async () => ({ ok: false, refused: 'within 10 min of its cap' });
    backend = 'opencode';
    const r2 = await mgr.forOwner();
    assert.strictEqual(r2.phase, 'waiting');
    assert.match(r2.note, /could not take local-rocm1 over \(within 10 min of its cap\): waiting for the card/);
    mgr.stop();
});

test('a bare switch to local never preempts (the first message does); a switch away while taking over never gives the card back (the hold is Kyle\'s)', async () => {
    const { q } = makeQueue();
    let running = { 'local-rocm1': { id: 7920, label: 'avalon-x', env: { CODEBENCH_DEVICES: 'ROCm1' } } };
    const tk = { lanes: {} }; const calls = [];
    const takeover = {
        start: async (lane) => { calls.push('start'); q.holdLane(lane, ['ROCm1'], { actor: 'takeover', note: 't' }); tk.lanes[lane] = { phase: 'stopping' }; setTimeout(() => { running = {}; tk.lanes[lane].phase = 'free'; }, 30); return { ok: true }; },
        state: () => JSON.parse(JSON.stringify(tk)),
        free: async () => { calls.push('free'); return { ok: true }; },
        giveBack: (lane) => { calls.push('giveBack'); delete tk.lanes[lane]; return q.releaseLane(lane, { actor: 'takeover' }); },
    };
    let backend = 'opencode';
    const mgr = LM.createLaneManager({
        config: () => ({ launchProfile: 'p', laneManager: { lane: 'local-rocm1' } }), queue: q, takeover,
        readQueue: () => ({ running, runtimes: { 'local-rocm1': { devices: ['ROCm1'] } } }),
        launchState: () => ({ state: 'stopped' }),
        startProfile: async () => { calls.push('load'); return { ok: true }; },
        chatBackend: async () => backend, pollMs: 5, waitPollMs: 100000,
    });
    const sw = await mgr.forOwner({ takeover: false });
    assert.match(sw.note, /local-rocm1 is running avalon-x \(item 7920\): your first message takes the card/);
    assert.deepStrictEqual(calls, []);
    assert.strictEqual(q.lanes().find((l) => l.lane === 'local-rocm1').paused, 0, 'nothing held by a bare switch');
    await mgr.forOwner();
    assert.deepStrictEqual(calls, ['start']);
    backend = 'claude';
    for (let i = 0; i < 200 && mgr.phase() !== 'idle'; i++) await new Promise((r) => setTimeout(r, 5));
    assert.ok(!calls.includes('giveBack'), 'never given back by a switch');
    assert.strictEqual(q.lanes().find((l) => l.lane === 'local-rocm1').paused, 1, 'still held for Kyle');
    mgr.stop();
});

test('the Lab manager\'s "Load it now" (POST /api/lab-manager/local) takes the card through the take-over, naming the item and the model', async () => {
    const { q } = makeQueue();
    const running = { 'local-rocm1': { id: 8046, label: 'INVALID-closeline-edge-avalon3f0b-b4-l2-x', env: { CODEBENCH_DEVICES: 'ROCm1' } } };
    const calls = [];
    const takeover = { start: async () => { calls.push('start'); return { ok: true }; }, state: () => ({ lanes: { 'local-rocm1': { phase: 'stopping' } } }), free: async () => ({ ok: true }), giveBack: () => ({ ok: true }) };
    const mgr = LM.createLaneManager({
        config: () => ({ launchProfile: 'opt · Qwen4-35B-A3B UD-IQ4_XS · 128k · KV q8_0 · MTP · effort high · 1 XTX', laneManager: { lane: 'local-rocm1' } }), queue: q, takeover,
        readQueue: () => ({ running, runtimes: { 'local-rocm1': { devices: ['ROCm1'] } } }),
        launchState: () => ({ state: 'stopped' }), startProfile: async () => { calls.push('force-launch'); return { ok: true }; },
        pollMs: 5, waitPollMs: 100000,
    });
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'labmgr-local-'));
    fs.mkdirSync(path.join(root, 'm'));
    const lab = Lab.createLabManager({ config: () => ({ labManager: { dir: path.join(root, 'm'), thread: path.join(root, 't.jsonl') } }), saveConfig: async () => {}, chats: {}, logsDir: root, laneManager: mgr });
    const r = await lab.startLocal();
    assert.strictEqual(r.ok, true);
    assert.match(r.note, /^pausing INVALID-closeline-edge-avalon3f0b-b4-l2-x \(item 8046\) for later .*loading Qwen4-35B-A3B UD-IQ4_XS on ROCm1…/);
    assert.deepStrictEqual(calls, ['start'], 'the take-over, never a forced launch on the busy card');
    mgr.stop();
});

test('"Return to the tests" from the Lanes list: a wait is dropped; a running session ends now (its turn stopped), engine before lane', async () => {
    const { q } = makeQueue();
    const ls = { state: 'stopped', ownServer: false };
    const calls = [];
    let busy = true;
    const mgr = LM.createLaneManager({
        config: () => ({ launchProfile: 'p', laneManager: { lane: 'local-rocm1', maxMinutes: 0 } }), queue: q,
        readQueue: () => ({ running: {}, runtimes: { 'local-rocm1': { devices: ['ROCm1'] } } }),
        launchState: () => ls,
        startProfile: async () => { ls.ownServer = true; ls.state = 'ready'; return { ok: true }; },
        stopEngine: async () => { calls.push('stop'); ls.ownServer = false; ls.state = 'stopped'; },
        onReady: async () => ({ delivered: true }),
        chatBackend: async () => 'opencode',
        isBusy: async () => busy,
        abortTurn: async () => { calls.push('abort'); busy = false; },
        pollMs: 5, waitPollMs: 100000,
    });
    assert.strictEqual(mgr.returnNow().ok, false, 'nothing held');
    await mgr.forOwner();
    for (let i = 0; i < 100 && mgr.phase() !== 'running'; i++) await new Promise((r) => setTimeout(r, 5));
    assert.strictEqual(mgr.phase(), 'running');
    const r = mgr.returnNow();
    assert.strictEqual(r.ok, true);
    for (let i = 0; i < 200 && mgr.phase() !== 'idle'; i++) await new Promise((res) => setTimeout(res, 5));
    assert.deepStrictEqual(calls, ['abort', 'stop']);
    assert.strictEqual(q.lanes().find((l) => l.lane === 'local-rocm1').paused, 0);
    mgr.stop();
});


// 12-09, 3:22 PM: Kyle took local-rocm1 over from the Lanes list; the Lab manager refused "its pause is not the Lab manager's".
test('Kyle\'s own take-over is adopted: the kept engine is freed, the manager\'s model loads there, the hold stays his', async () => {
    const { q } = makeQueue();
    q.holdLane('local-rocm1', ['ROCm1'], { actor: 'takeover', note: 'taken over for Chat' });
    const ls = { state: 'stopped', ownServer: false };
    const calls = []; let backend = 'opencode';
    const takeover = { start: async () => { calls.push('start'); return { ok: true }; }, state: () => ({ lanes: { 'local-rocm1': { phase: 'free', itemId: 8108, label: 'floor-avalon-x', devices: ['ROCm1'] } } }),
        free: async () => { calls.push('free'); return { ok: true }; }, giveBack: (lane) => { calls.push('giveBack'); return q.releaseLane(lane, { actor: 'takeover' }); } };
    const mgr = LM.createLaneManager({
        config: () => ({ launchProfile: 'manager · llama.cpp b12973 Qwen4-35B-A3B UD-IQ4_XS · 262k', laneManager: { lane: 'local-rocm1' } }), queue: q, takeover,
        readQueue: () => ({ running: {}, runtimes: { 'local-rocm1': { devices: ['ROCm1'] } } }),
        launchState: () => ls,
        startProfile: async (p, d) => { calls.push(`load:${d.join(',')}`); ls.ownServer = true; ls.state = 'ready'; return { ok: true }; },
        stopEngine: async () => { calls.push('stop'); ls.ownServer = false; ls.state = 'stopped'; },
        onReady: async () => ({ delivered: true }), chatBackend: async () => backend, isBusy: async () => false,
        pollMs: 5, waitPollMs: 100000,
    });
    const r = await mgr.forOwner();
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    assert.match(r.note, /^using your hold of local-rocm1 \(floor-avalon-x is already paused for later\): loading Qwen4-35B-A3B UD-IQ4_XS on ROCm1…/);
    for (let i = 0; i < 200 && mgr.phase() !== 'idle'; i++) await new Promise((res) => setTimeout(res, 5));
    assert.deepStrictEqual(calls, ['free', 'load:ROCm1'], 'no new take-over; its kept engine freed first, then the load');
    backend = 'claude';
    await new Promise((res) => setTimeout(res, 40));
    assert.deepStrictEqual(calls, ['free', 'load:ROCm1'], 'the hold stays Kyle\'s: no stop, no give-back on a switch');
    // a lane paused by someone else is still not taken, and says how to give it to the manager
    q.pauseLane('local-rocm1', true, { actor: 'dashboard', note: 'manual' });
    const r2 = await mgr.forOwner();
    assert.match(r2.reason, /paused \(dashboard\): resume it from the Lanes list, or take it over there and the Lab manager uses it/);
    mgr.stop();
});

test('an idle lane for Kyle: the dashboard holds it at once (takeover.holdIdle) and the manager\'s model loads; nothing is stopped', async () => {
    const { q } = makeQueue();
    const ls = { state: 'stopped', ownServer: false };
    const tk = { lanes: {} }; const calls = [];
    const takeover = {
        holdIdle: (lane, devs) => { calls.push(`hold:${devs.join(',')}`); q.holdLane(lane, devs, { actor: 'takeover' }); tk.lanes[lane] = { phase: 'free', devices: devs }; return { ok: true }; },
        state: () => JSON.parse(JSON.stringify(tk)), free: async () => { calls.push('free'); return { ok: true, note: 'no engine was running' }; }, giveBack: () => ({ ok: true }), start: async () => { calls.push('start'); return { ok: true }; },
    };
    const mgr = LM.createLaneManager({
        config: () => ({ launchProfile: 'manager · llama.cpp b12973 Qwen4-35B-A3B UD-IQ4_XS · 262k', laneManager: { lane: 'local-rocm1' } }), queue: q, takeover,
        readQueue: () => ({ running: {}, runtimes: { 'local-rocm1': { devices: ['ROCm1'] } } }),
        launchState: () => ls, startProfile: async () => { calls.push('load'); ls.ownServer = true; ls.state = 'ready'; return { ok: true }; },
        onReady: async () => ({ delivered: true }), pollMs: 5, waitPollMs: 100000,
    });
    const r = await mgr.forOwner();
    assert.match(r.note, /^holding local-rocm1 for you \(nothing was running there\); loading Qwen4-35B-A3B UD-IQ4_XS on ROCm1…/);
    for (let i = 0; i < 200 && mgr.phase() !== 'idle'; i++) await new Promise((res) => setTimeout(res, 5));
    assert.deepStrictEqual(calls, ['hold:ROCm1', 'free', 'load']);
    assert.strictEqual(q.lanes().find((l) => l.lane === 'local-rocm1').paused_by, 'takeover');
    mgr.stop();
});
