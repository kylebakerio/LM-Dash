'use strict';
// Pinned agent chats (lib/ocsessions.js, 2026-12-04): a plugin's ONE long chat (the bench plugin's lab manager) in a
// folder the plugin names (not under agentDirs). Its history is the plugin's thread, so switching its agent keeps the
// same chat: the new backend's session is seeded, and turns are recorded to the thread. A dashboard without the plugin
// offers none. Fakes only.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const C = require('../lib/occonfig.js');
const S = require('../lib/ocsessions.js');

class FakeServe {
    constructor(o) { this.o = o; this.calls = []; this.listeners = new Set(); FakeServe.all.push(this); }
    async start() { return 'x'; }
    subscribe(dir, fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
    async createSession() { FakeServe.n += 1; return { id: `ses_${FakeServe.n}` }; }
    async prompt(sid, dir, text, o = {}) {
        this.calls.push(['prompt', sid, text, o.preamble || null]);
        const busy = { type: 'session.status', properties: { sessionID: sid, status: { type: 'busy' } } };
        for (const l of this.listeners) l(busy);
        if (!FakeServe.hold) setTimeout(() => { for (const l of this.listeners) l({ type: 'session.idle', properties: { sessionID: sid } }); }, 5);
    }
    async abort() {}
    async messages() { return []; }
    async stop() { this.stopped = true; }
    killNow() {}
}
FakeServe.all = []; FakeServe.n = 0; FakeServe.hold = false;

function setup(over = {}) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'labmgr-'));
    const code = path.join(home, 'code'); fs.mkdirSync(path.join(code, 'p'), { recursive: true });
    const labDir = path.join(home, 'lab', 'manager'); fs.mkdirSync(labDir, { recursive: true });
    const p = C.agentPaths(home, {});
    let t = 0;
    const claude = [];
    const mk = (extra = {}) => S.createManager({ home, paths: p, allowRoots: [code], ServeImpl: FakeServe, target: async () => ({ baseURL: 'http://127.0.0.1:1/v1', port: 1, ctx: 65536, model: 'm', engine: 'llama' }),
        env: { PATH: '/bin', HOME: home }, sweepMs: 0, lab: { dir: labDir }, now: () => Date.now() + t,
        altBackends: { claude: (o) => { const s = new FakeServe(o); claude.push(o); return s; } }, ...over, ...extra });
    return { home, code, labDir, mk, claude, advance: (ms) => { t += ms; } };
}

// a plugin's definition, recording what the core asks of it
function pinDef(labDir, over = {}) {
    const thread = [];
    const seen = { preludes: [], sent: [], starts: [], options: [], controls: [] };
    const def = {
        title: 'Lab manager', dir: () => labDir, settings: {},
        history: () => thread.map((r, i) => (r.role === 'assistant' ? { info: { id: `t${i}`, role: 'assistant' }, parts: [{ id: `t${i}:x`, type: 'text', text: r.text }] }
            : { info: { id: `t${i}`, role: 'user', ...(r.role === 'owner' ? { from: 'owner' } : {}) }, parts: [{ id: `t${i}:0`, type: 'text', text: r.text }] })),
        record: (t) => thread.push(t),
        prelude: (o) => { seen.preludes.push(o); return o.fresh ? `SEED(${o.backend})` : null; },
        sent: (o) => seen.sent.push(o),
        onStart: (o) => seen.starts.push(o),
        backendOptions: (b) => { seen.options.push(b); return b === 'claude' ? { ask: ['Bash(gh:*)'] } : { permission: { '*': 'allow', bash: { '*': 'allow', 'gh *': 'ask' } } }; },
        controls: () => [{ key: 'yolo', type: 'checkbox', label: 'yolo', value: true }],
        control: (k, v) => seen.controls.push([k, v]),
        ...over,
    };
    return { def, thread, seen };
}

function setup() {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pinned-'));
    const code = path.join(home, 'code'); fs.mkdirSync(path.join(code, 'p'), { recursive: true });
    const labDir = path.join(home, 'lab', 'manager'); fs.mkdirSync(labDir, { recursive: true });
    const p = C.agentPaths(home, {});
    let t = 0;
    const claude = [];
    const pins = new Map();
    const mk = (extra = {}) => S.createManager({ home, paths: p, allowRoots: [code], ServeImpl: FakeServe, target: async () => ({ baseURL: 'http://127.0.0.1:1/v1', port: 1, ctx: 65536, model: 'm', engine: 'llama' }),
        env: { PATH: '/bin', HOME: home }, sweepMs: 0, pins, now: () => Date.now() + t,
        altBackends: { claude: (o) => { const s = new FakeServe(o); claude.push(o); return s; } }, ...extra });
    return { home, code, labDir, mk, claude, pins, advance: (ms) => { t += ms; } };
}
const until = async (fn, ms = 3000) => { const t0 = Date.now(); while (!(await fn())) { if (Date.now() - t0 > ms) throw new Error('timeout'); await new Promise((r) => setTimeout(r, 10)); } };
const idle = (serve, sid) => { for (const l of serve.listeners) l({ type: 'session.idle', properties: { sessionID: sid } }); };

test('no plugin, no pinned chat: nothing offered, a gate pass naming one opens nothing', async () => {
    const { mk } = setup();
    const m = mk();
    assert.deepStrictEqual(m.pinnedList(), []);
    await assert.rejects(() => m.openPinned({ key: 'lab', owner: 'o' }), /no lab chat/);
    assert.deepStrictEqual(await m.deliverPinned('lab', 'x'), { delivered: false, reason: 'no chat' });
});

test('the pinned folder opens only as the pinned chat (not under agentDirs); one chat, the owner moves; it never expires', async () => {
    const { mk, labDir, pins, advance } = setup();
    const m = mk();
    const { def } = pinDef(labDir);
    m.pin('lab', def);
    assert.deepStrictEqual(m.pinnedList(), [{ key: 'lab', title: 'Lab manager' }]);
    await assert.rejects(() => m.open({ dir: labDir, settings: {} }), /not under/);
    // 12-09: the list names the agent the chat is on NOW once it exists (the page's Effort chip and picker followed the
    // configured default, Claude, while the manager ran on the local model)
    m.pin('lab', { ...def, defaultBackend: () => 'claude' });
    assert.strictEqual(m.pinnedList()[0].backend, 'claude', 'no chat yet: the configured default');
    await m.openPinned({ key: 'lab', owner: 'phone', backend: 'opencode' });
    assert.strictEqual(m.pinnedList()[0].backend, 'opencode', 'the live chat\'s agent wins over the default');
    m.pin('lab', def);
    const a = await m.openPinned({ key: 'lab', owner: 'phone' });
    assert.strictEqual(a.dir, fs.realpathSync(labDir));
    assert.strictEqual(a.pinned, 'lab');
    assert.strictEqual(a.title, 'Lab manager');
    assert.deepStrictEqual(a.controls, [{ key: 'yolo', type: 'checkbox', label: 'yolo', value: true }]);
    const s = m.get(a.id).settings;
    assert.strictEqual(s.driver, false); assert.strictEqual(s.prompt, false);
    const b = await m.openPinned({ key: 'lab', owner: 'desk' });
    assert.strictEqual(b.id, a.id);
    assert.strictEqual(m.get(a.id).owner, 'desk');
    advance(48 * 3600 * 1000);
    m.sweep();
    assert.ok(m.get(a.id), 'not forgotten after 12 h idle');
    assert.strictEqual(await mk({ pins: new Map() }).load(a.id), null, 'a restart without the plugin: not reloaded');
    const back = await mk().load(a.id);   // a restart: the plugin pins again
    assert.ok(back && back.pinned === 'lab');
});

test('one thread across agents: a switch keeps the chat and its history, the new session is seeded once, turns are recorded', async () => {
    const { mk, labDir, claude } = setup();
    const m = mk();
    const { def, thread, seen } = pinDef(labDir);
    m.pin('lab', def);
    const a = await m.openPinned({ key: 'lab', owner: 'o', backend: 'opencode' });
    const oc = FakeServe.all[FakeServe.all.length - 1];
    await m.prompt(a.id, 'what runs?');
    assert.strictEqual(oc.calls[0][3], 'SEED(opencode)', 'a fresh session: the plugin\'s seed rides ahead of the first message');
    await until(() => !m.get(a.id).state.busy);
    await m.prompt(a.id, 'and now?');
    assert.strictEqual(oc.calls[1][3], null, 'only the first message is seeded');
    await until(() => !m.get(a.id).state.busy);
    assert.deepStrictEqual(thread.filter((r) => r.role === 'owner').map((r) => r.text), ['what runs?', 'and now?']);
    assert.ok(seen.sent.every((x) => x.ok));
    // the switch (the chat's own route, or a gate pass naming another agent)
    const b = await m.openPinned({ key: 'lab', owner: 'o', backend: 'claude' });
    assert.strictEqual(b.id, a.id, 'the same chat');
    assert.strictEqual(b.backend, 'claude');
    assert.strictEqual(claude.length, 1);
    assert.deepStrictEqual(claude[0].options, { ask: ['Bash(gh:*)'] }, 'the plugin\'s rules for that backend');
    assert.strictEqual(oc.stopped, true, 'the old backend\'s process is let go');
    const view = m.get(a.id).state.messages.map((x) => x.parts[0].text);
    assert.ok(view.includes('what runs?') && view.includes('and now?'), 'the history stays on screen');
    assert.ok(m.get(a.id).state.sent.includes('what runs?'), 'Kyle\'s own messages still show as his');
    const cl = FakeServe.all[FakeServe.all.length - 1];
    await m.prompt(a.id, 'carry on');
    assert.strictEqual(cl.calls[0][3], 'SEED(claude)', 'the new agent is seeded from the thread');
    assert.ok(thread.some((r) => r.role === 'note' && /switched to Claude Code/.test(r.text)));
    assert.deepStrictEqual(seen.starts.map((x) => x.backend), ['opencode', 'claude'], 'the plugin hears each backend start (its catch-up)');
    await assert.rejects(() => m.switchBackend(a.id, 'agy'), /not in this version/);
    const plain = await m.open({ dir: path.join(setup().code), settings: {} }).catch(() => null);
    if (plain) await assert.rejects(() => m.switchBackend(plain.id, 'claude'), /only a pinned chat/);
});

test('deliverPinned: only when idle (busy / none -> kept); a wake is not shown as typed by Kyle; the turn is recorded as an event', async () => {
    FakeServe.hold = true;
    const { mk, labDir } = setup();
    const m = mk();
    const { def, thread } = pinDef(labDir);
    m.pin('lab', def);
    const c = await m.openPinned({ key: 'lab', owner: 'o' });
    assert.deepStrictEqual(await m.deliverPinned('lab', '[lab event] one'), { delivered: true });
    assert.deepStrictEqual(await m.deliverPinned('lab', '[lab event] two'), { delivered: false, reason: 'busy' });
    assert.deepStrictEqual((await m.livePinned('lab')).busy, true);
    assert.ok(!(m.get(c.id).state.sent || []).includes('[lab event] one'));
    assert.strictEqual(thread[0].role, 'event');
    FakeServe.hold = false;
    idle(FakeServe.all[FakeServe.all.length - 1], m.get(c.id).sessionID);
    assert.deepStrictEqual(await m.deliverPinned('lab', '[lab event] three'), { delivered: true });
});

test('askPinned: a question from outside the agent shows in the chat; only the chat\'s reply answers it; a timeout says so', async () => {
    const { mk, labDir } = setup();
    const m = mk();
    const { def } = pinDef(labDir);
    m.pin('lab', def);
    const c = await m.openPinned({ key: 'lab', owner: 'o' });
    const p = m.askPinned('lab', { title: 'labq: release a cloud item', detail: 'POST /api/queue/item/status {"id":1}' });
    await until(() => m.get(c.id).state.permissions.length === 1);
    const q = m.get(c.id).state.permissions[0];
    assert.match(q.permission, /cloud item/);
    await m.reply(c.id, q.id, 'once');
    assert.strictEqual(await p, 'once');
    assert.strictEqual(m.get(c.id).state.permissions.length, 0);
    const keep = setTimeout(() => {}, 500);   // (the ask's own timer does not hold a process open)
    assert.strictEqual(await m.askPinned('lab', { title: 'x', timeoutMs: 20 }), 'timeout');
    clearTimeout(keep);
    await m.control(c.id, 'yolo', false);
});

test('route: the gate pass with a pinned key opens/attaches it (labManager: true = the old page\'s lab); no folder from the browser', async (t) => {
    const G = require('../lib/ocgate.js');
    const R = require('../lib/ocroutes.js');
    const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pinroute-')), 'gate.json');
    G.setPassphrase(f, 'test phrase only, lab.');
    const calls = [];
    const manager = { roots: () => ['/c'], rebind() {}, info: () => ({}), pinnedList: () => [{ key: 'lab', title: 'Lab manager' }],
        async open(o) { calls.push(['open', o]); return { id: 'a'.repeat(32) }; },
        async openPinned(o) { calls.push(['openPinned', o]); return { id: 'b'.repeat(32), pinned: o.key }; } };
    const parseBody = (req) => new Promise((r) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => r(b)); });
    const routes = R.createRoutes({ manager, gate: G.createGate({ file: f }), parseBody, backends: () => [], target: async () => null });
    const srv = http.createServer(async (req, res) => { if (await routes.handle(req, res)) return; res.writeHead(404); res.end(); });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    t.after(() => srv.close());
    const base = `http://127.0.0.1:${srv.address().port}`;
    const post = (b) => fetch(`${base}/api/oc/first`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.json());
    assert.deepStrictEqual(await post({ text: 'hi', settings: { pinned: 'lab' } }), { plain: true }, 'a miss opens nothing');
    const j = await post({ text: 'test phrase only, lab.', settings: { pinned: 'lab', backend: 'claude', dir: '/etc' } });
    assert.strictEqual(j.chat.pinned, 'lab');
    assert.deepStrictEqual([calls[0][0], calls[0][1].key, calls[0][1].backend], ['openPinned', 'lab', 'claude']);
    assert.ok(!('dir' in calls[0][1]) && !('dir' in (calls[0][1].settings || {})), 'the browser never names the folder');
    await post({ text: 'test phrase only, lab.', settings: { labManager: true } });
    assert.strictEqual(calls[1][1].key, 'lab');
    const st = await (await fetch(`${base}/api/oc/status`)).json();
    assert.deepStrictEqual(st.pinned, [{ key: 'lab', title: 'Lab manager' }]);
});

test('a bare tick (no agent named): the chat keeps its agent, else the plugin\'s default; the plugin may refuse a model server', async () => {
    const { mk, labDir } = setup();
    const m = mk();
    const { def } = pinDef(labDir, { defaultBackend: () => 'claude', refuse: ({ backend, target }) => (backend === 'opencode' && !/Qwen4/.test(target.model) ? `not the lab manager's model (${target.model})` : null) });
    m.pin('lab', def);
    const a = await m.openPinned({ key: 'lab', owner: 'o' });
    assert.strictEqual(a.backend, 'claude', 'the plugin\'s default agent');
    await assert.rejects(() => m.switchBackend(a.id, 'opencode'), /not the lab manager's model \(m\)/);
    assert.strictEqual(m.get(a.id).backend, 'claude', 'a refused switch changes nothing');
    assert.deepStrictEqual((await m.livePinned('lab')).live, true);
    const b = await m.openPinned({ key: 'lab', owner: 'o2' });
    assert.strictEqual(b.backend, 'claude');
});

test('pinned chat enables configured task driver + custom master prompt and upgrades stale registry settings on reload', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lmdash-pin-drv-'));
    const labDir = path.join(tmp, 'lab');
    fs.mkdirSync(labDir, { recursive: true });
    const drv = path.join(tmp, 'opencode-task-driver.js');
    const sp = path.join(tmp, 'system-prompt.js');
    const pr = path.join(tmp, 'v1-3.md');
    fs.writeFileSync(drv, '// opencode-task-driver 0.4.3-2\n');
    fs.writeFileSync(sp, '// system prompt plugin\n');
    fs.writeFileSync(pr, 'Master prompt text\n');
    const paths = { driver: drv, driverVersion: '0.4.3-2', systemPromptPlugin: sp, prompt: pr, sidebar: null, docsPlugin: null, bin: null, modePlugin: null };
    let launchedCfg = null;
    class InspectServe extends FakeServe {
        constructor(opts) { super(opts); launchedCfg = JSON.parse(opts.env.OPENCODE_CONFIG_CONTENT); }
    }
    const pins = new Map([['lab', { title: 'Lab manager', dir: () => labDir, settings: { docs: false, permissions: 'allow' }, history: () => [], record: () => {}, defaultBackend: () => 'opencode' }]]);
    const m = S.createManager({ home: tmp, paths, allowRoots: [], target: async () => ({ baseURL: 'http://127.0.0.1:1/v1', port: 1, ctx: 131072, model: 'm', engine: 'llama' }), ServeImpl: InspectServe, pins, sweepMs: 0, env: { PATH: '/bin', HOME: tmp } });
    const c = await m.openPinned({ key: 'lab', owner: 'o', backend: 'opencode' });
    assert.strictEqual(c.settings.driver, true);
    assert.strictEqual(c.settings.prompt, true);
    assert.strictEqual(launchedCfg.tools.task, false, 'subagent task tool denied');
    assert.strictEqual(launchedCfg.permission.task, 'deny');
    assert.strictEqual(launchedCfg.plugin.length, 2, 'master prompt + task driver loaded');
    await m.stopAll();
    m.stopTimer();

    // Simulate a stale chats.json from before this fix with driver: false, prompt: false -> reload upgrades it
    const regPath = S.registryFile(tmp);
    const reg = JSON.parse(fs.readFileSync(regPath, 'utf8'));
    reg.chats[c.id].settings.driver = false;
    reg.chats[c.id].settings.prompt = false;
    fs.writeFileSync(regPath, JSON.stringify(reg, null, 2));

    const m2 = S.createManager({ home: tmp, paths, allowRoots: [], target: async () => ({ baseURL: 'http://127.0.0.1:1/v1', port: 1, ctx: 131072, model: 'm', engine: 'llama' }), ServeImpl: InspectServe, pins, sweepMs: 0, env: { PATH: '/bin', HOME: tmp } });
    const reloaded = await m2.pinnedChat('lab');
    assert.strictEqual(reloaded.settings.driver, true, 'upgraded driver to true on reload');
    assert.strictEqual(reloaded.settings.prompt, true, 'upgraded prompt to true on reload');
    await m2.stopAll();
    m2.stopTimer();
    fs.rmSync(tmp, { recursive: true, force: true });
});

// 2026-12-07 (ai-5b, reviewing logs/lab-manager/thread.jsonl: an assistant turn recorded TWICE, 8 ms apart, around the
// owner's queued message): opencode ends a turn with TWO idle signals (session.status idle, then session.idle). The first
// ended the turn and the queue's next turn began at once; the second -- the OLD turn's, still in the stream -- then "ended"
// the new turn: the old turn was recorded again and the one-turn lock was let go while the new turn ran. A stale idle
// (before the server said busy for the turn we started) is now ignored, and a turn is never recorded twice.
test('a turn ending with two idle signals while a message is queued: recorded once; the next turn keeps its lock', async () => {
    class Quiet extends FakeServe {
        async prompt(sid, dir, text, o = {}) { this.calls.push(['prompt', sid, text, o.preamble || null]); }   // the test sends every event
    }
    const { mk, labDir } = setup();
    const m = mk({ ServeImpl: Quiet });
    const { def, thread } = pinDef(labDir);
    m.pin('lab', def);
    const chat = await m.openPinned({ key: 'lab', owner: 'o', backend: 'opencode' });
    await m.prompt(chat.id, 'first');
    const sv = FakeServe.all[FakeServe.all.length - 1];
    const sid = m.get(chat.id).sessionID;
    const emit = (type, properties) => { for (const l of sv.listeners) l({ type, properties: { sessionID: sid, ...properties } }); };
    emit('session.status', { status: { type: 'busy' } });
    emit('message.updated', { info: { id: 'a1', sessionID: sid, role: 'assistant' } });
    emit('message.part.updated', { part: { id: 'a1:0', sessionID: sid, messageID: 'a1', type: 'text', text: 'answer one' } });
    const q = await m.prompt(chat.id, 'second');
    assert.deepStrictEqual(q, { queued: true, ahead: 1 });
    emit('session.status', { status: { type: 'idle' } });               // the turn ends ...
    await until(() => sv.calls.filter((c) => c[0] === 'prompt').length === 2);   // ... and the queued message is the next turn
    emit('session.idle', {});                                            // the OLD turn's second idle, still in the stream
    await new Promise((r) => setTimeout(r, 30));
    assert.deepStrictEqual(thread.filter((r) => r.role === 'assistant').map((r) => r.text), ['answer one'], 'recorded once');
    assert.strictEqual(m.get(chat.id).turn, true, 'the new turn keeps the one-turn lock');
    assert.strictEqual(m.get(chat.id).state.busy, true);
    const third = await m.prompt(chat.id, 'third');
    assert.deepStrictEqual(third, { queued: true, ahead: 1 }, 'a message meanwhile is queued, never a second turn beside it');
    // the new turn's own end is a real one
    emit('session.status', { status: { type: 'busy' } });
    emit('message.updated', { info: { id: 'a2', sessionID: sid, role: 'assistant' } });
    emit('message.part.updated', { part: { id: 'a2:0', sessionID: sid, messageID: 'a2', type: 'text', text: 'answer two' } });
    emit('session.status', { status: { type: 'idle' } });
    await until(() => thread.filter((r) => r.role === 'assistant').length === 2);
    assert.deepStrictEqual(thread.filter((r) => r.role === 'assistant').map((r) => r.text), ['answer one', 'answer two']);
});

test('a turn that fails before the server ever says busy still ends (after the stale-idle window); two failed requests are two records, each once', async () => {
    class Failing extends FakeServe {
        async prompt(sid, dir, text, o = {}) {
            this.calls.push(['prompt', sid, text, o.preamble || null]);
            setTimeout(() => { for (const l of this.listeners) { l({ type: 'session.error', properties: { sessionID: sid, error: { name: 'ProviderModelNotFoundError', data: { message: 'Model not found: lldash/lldash-128k.' } } } }); l({ type: 'session.status', properties: { sessionID: sid, status: { type: 'idle' } } }); l({ type: 'session.idle', properties: { sessionID: sid } }); } }, 5);
        }
    }
    const { mk, labDir } = setup();
    const m = mk({ ServeImpl: Failing, staleIdleMs: 60 });
    const { def, thread } = pinDef(labDir);
    m.pin('lab', def);
    const chat = await m.openPinned({ key: 'lab', owner: 'o', backend: 'opencode' });
    await m.prompt(chat.id, 'wake');
    await until(() => !m.get(chat.id).turn);
    assert.strictEqual(m.get(chat.id).state.busy, false, 'not stuck "working"');
    await m.prompt(chat.id, 'this is kyle.');
    await until(() => !m.get(chat.id).turn);
    const failed = thread.filter((r) => r.role === 'assistant');
    assert.strictEqual(failed.length, 2, 'one record per failed request, never two for one');
    assert.ok(failed.every((r) => /Model not found/.test(String(r.error))));
});

// 12-08 (Kyle: switch to the local model in one action): on local with no model up the switch does not fail -- the plugin is
// asked for one (needModel: the lab manager borrows its lane), its note goes in the chat, Kyle's messages wait in the queue,
// and when the model is up (readyPinned) they go as one turn in a NEW session, seeded; the record names the model.
test('switch to local with no model up: the plugin gets one, messages wait, then go seeded; the record names the model', async () => {
    let up = false;
    const { mk, labDir } = setup();
    const m = mk({ target: async () => { if (!up) throw new Error('no model is running (stopped): launch one first'); return { baseURL: 'http://127.0.0.1:1/v1', port: 1, ctx: 65536, model: '/m/Qwen4-35B-A3B-UD-IQ4_XS-00001-of-00002.gguf', engine: 'llama' }; } });
    const asked = [];
    const switched = [];
    const { def, thread } = pinDef(labDir, { needModel: async (o) => { asked.push(o.reason); return { ok: true, note: 'waiting for the card: local-rocm1 is running x' }; }, onSwitch: (o) => switched.push(o) });
    m.pin('lab', def);
    const a = await m.openPinned({ key: 'lab', owner: 'o', backend: 'claude' });
    await m.prompt(a.id, 'hello');
    await until(() => !m.get(a.id).state.busy);
    const s = await m.switchBackend(a.id, 'opencode');
    assert.strictEqual(s.backend, 'opencode');
    assert.deepStrictEqual(asked, ['switch']);
    assert.deepStrictEqual(switched, [{ from: 'claude', to: 'opencode' }]);
    assert.ok(thread.some((r) => r.role === 'note' && /switched to the local model \(opencode\): waiting for the card: local-rocm1 is running x/.test(r.text)), 'one note says what it waits for');
    const r = await m.prompt(a.id, 'are you there?');
    assert.strictEqual(r.queued, true, 'the message waits for the model');
    assert.strictEqual(thread.filter((x) => x.role === 'note').length, 1, 'the same wait is not noted twice');
    assert.deepStrictEqual((await m.readyPinned('lab')).delivered, false, 'not before the model is up');
    up = true;
    const before = FakeServe.all.length;
    assert.deepStrictEqual(await m.readyPinned('lab'), { delivered: true });
    await until(() => FakeServe.all.length > before && FakeServe.all[FakeServe.all.length - 1].calls.length);
    const oc = FakeServe.all[FakeServe.all.length - 1];
    assert.strictEqual(oc.calls[0][2], 'are you there?');
    assert.strictEqual(oc.calls[0][3], 'SEED(opencode)', 'the new session is seeded');
    await until(() => !m.get(a.id).state.busy);
    assert.strictEqual(await m.backendPinned('lab'), 'opencode');
    // a plugin without the hook: the switch fails as before (no silent wait)
    const { mk: mk2, labDir: l2 } = setup();
    const m2 = mk2({ target: async () => { throw new Error('no model is running (stopped): launch one first'); } });
    m2.pin('lab', pinDef(l2).def);
    const b = await m2.openPinned({ key: 'lab', owner: 'o', backend: 'claude' });
    await assert.rejects(() => m2.switchBackend(b.id, 'opencode'), /no model is running/);
    // the plugin cannot get one: the switch fails with its reason
    const { mk: mk3, labDir: l3 } = setup();
    const m3 = mk3({ target: async () => { throw new Error('no model is running (stopped): launch one first'); } });
    m3.pin('lab', pinDef(l3, { needModel: async () => ({ ok: false, reason: 'no lane is set for the local model' }) }).def);
    const c3 = await m3.openPinned({ key: 'lab', owner: 'o', backend: 'claude' });
    await assert.rejects(() => m3.switchBackend(c3.id, 'opencode'), /no model is running.*: no lane is set/);
    assert.strictEqual(m3.get(c3.id).backend, 'claude', 'it stays on its agent');
});

// 12-08 (Kyle, 9 PM): two ways to send, and usage limits greyed out
test('"Leave for check-in": on local with no model the message waits for the next check-in, nothing is borrowed', async () => {
    const { mk, labDir } = setup();
    const m = mk({ target: async () => { throw new Error('no model is running (stopped): launch one first'); } });
    const asked = [];
    const { def, thread } = pinDef(labDir, { needModel: async (o) => { asked.push(o.reason); return { ok: true, note: 'taking the card over now' }; } });
    m.pin('lab', def);
    const a = await m.openPinned({ key: 'lab', owner: 'o', backend: 'claude' });
    await m.switchBackend(a.id, 'opencode');
    assert.deepStrictEqual(asked, ['switch']);
    const r = await m.prompt(a.id, 'look at this when you next wake', null, { later: true });
    assert.strictEqual(r.queued, true);
    assert.deepStrictEqual(asked, ['switch'], 'no card asked for');
    assert.ok(thread.some((x) => x.role === 'note' && /left for the next check-in/.test(x.text)));
    await m.prompt(a.id, 'now please');
    assert.deepStrictEqual(asked, ['switch', 'message'], 'Chat now asks for the card');
});

test('usage limits: the reset time is read from the error, the backend cannot be switched to, a message waits, a wake is not delivered', async () => {
    const { mk, labDir } = setup();
    let t = Date.parse('2026-12-09T03:00:00Z');
    const m = mk({ now: () => t, timeZone: () => 'America/Denver' });
    const { def, thread } = pinDef(labDir);
    m.pin('lab', def);
    await m.noteLimit('claude', 'Claude AI usage limit reached|1796796000');
    assert.strictEqual(m.limitOf('claude').until, 1796796000 * 1000);
    await m.noteLimit('agy', "You've hit your limit · resets 11pm (America/Denver)");
    assert.strictEqual(new Date(m.limitOf('agy').until).toISOString(), '2026-12-09T06:00:00.000Z', '11 PM Denver');
    assert.strictEqual(m.limitClock(m.limitOf('agy')), '11:00 PM');
    await m.noteLimit('claude', 'some other error');
    const a = await m.openPinned({ key: 'lab', owner: 'o', backend: 'opencode' });
    await assert.rejects(() => m.switchBackend(a.id, 'claude'), /Claude Code is at its usage limit until 11:00 PM: pick another agent/);
    assert.strictEqual(m.get(a.id).backend, 'opencode', 'it stays on its agent');
    t = Date.parse('2026-12-09T06:01:00Z');
    await m.switchBackend(a.id, 'claude');
    // on an agent that hits its limit: Kyle's message waits (with a note), a wake is not delivered, the chat is not live
    await m.noteLimit('claude', 'Claude AI usage limit reached|1796800000');
    const r = await m.prompt(a.id, 'are you there?');
    assert.strictEqual(r.queued, true);
    assert.ok(thread.some((x) => x.role === 'note' && /Claude Code is at its usage limit until .*: your message waits for it/.test(x.text)));
    assert.strictEqual((await m.deliverPinned('lab', '[lab event, automated] x')).delivered, false, 'a wake is not delivered (it stays unread)');
    assert.strictEqual((await m.livePinned('lab')).live, false);
    await m.noteLimit('opencode', 'usage limit');
    assert.strictEqual(m.limitOf('opencode'), null, 'a local model has no usage limit');
    t = Date.parse('2026-12-09T06:30:00Z');
    assert.strictEqual(m.limitOf('agy'), null, 'the limit passed');
    assert.ok(thread);
});

// 12-08 9:24 PM: Kyle switched to Gemini while the local check-in ran ("it is working": refused), and his message went to
// the old agent's in-memory queue. Now: the switch waits for the turn's end and says so, his messages go to the new agent,
// and the queue is saved with the chat (a restart never loses it).
test('a switch during a turn waits for its end, then the waiting messages go to the new agent; the queue survives a restart', async () => {
    const { mk, labDir, claude } = setup();
    const m = mk();
    const { def, thread } = pinDef(labDir);
    m.pin('lab', def);
    const a = await m.openPinned({ key: 'lab', owner: 'o', backend: 'opencode' });
    FakeServe.hold = true;                       // the check-in turn runs on
    await m.prompt(a.id, '[lab event, automated] 103 events', null, { automated: true });
    const r = await m.switchBackend(a.id, 'claude');
    assert.strictEqual(r.pendingBackend, 'claude');
    assert.match(r.note, /switching to Claude Code when the current turn ends .*your messages wait and go to Claude Code then\. Stop ends the current turn now/);
    assert.ok(thread.some((x) => x.role === 'note' && /switching to Claude Code when the current turn ends/.test(x.text)));
    const q = await m.prompt(a.id, 'Kyle: are you there?');
    assert.strictEqual(q.queued, true);
    // a restart now: the waiting message and the switch are on disk
    const m2 = mk();
    m2.pin('lab', def);
    const back = await m2.load(a.id);
    assert.deepStrictEqual(back.queue.map((x) => x.text), ['Kyle: are you there?']);
    assert.strictEqual(back.pendingBackend, 'claude');
    // the turn ends (on the first manager): the switch happens, then the message goes to Claude Code
    FakeServe.hold = false;
    const oc = FakeServe.all.find((f) => f.calls.some((c) => /103 events/.test(c[2])));
    for (const l of oc.listeners) l({ type: 'session.idle', properties: { sessionID: m.get(a.id).sessionID } });
    await until(() => m.get(a.id).backend === 'claude' && claude.length && FakeServe.all[FakeServe.all.length - 1].calls.length);
    const cl = FakeServe.all[FakeServe.all.length - 1];
    assert.strictEqual(cl.calls[0][2], 'Kyle: are you there?');
    await until(() => !m.get(a.id).state.busy);
});

test('a gate pass that asks for an agent it cannot switch to still opens the chat (the reason in it), never the plain web chat', async () => {
    const { mk, labDir } = setup();
    const m = mk();
    const { def, thread } = pinDef(labDir);
    m.pin('lab', def);
    await m.openPinned({ key: 'lab', owner: 'o', backend: 'opencode' });
    await m.noteLimit('claude', 'Claude AI usage limit reached|1999999999');
    const c = await m.openPinned({ key: 'lab', owner: 'o2', backend: 'claude' });
    assert.strictEqual(c.backend, 'opencode');
    assert.match(c.note, /could not switch to Claude Code: Claude Code is at its usage limit/);
    assert.ok(thread.some((x) => x.role === 'note' && /could not switch to Claude Code/.test(x.text)));
});

test('a scheduled switch can be cancelled (picking the current agent); a turn says who started it', async () => {
    const { mk, labDir } = setup();
    const m = mk();
    const { def, thread } = pinDef(labDir, { turnLabel: ({ text }) => (/^\[lab event/.test(text) ? 'a check-in (lane events)' : null) });
    m.pin('lab', def);
    const a = await m.openPinned({ key: 'lab', owner: 'o', backend: 'opencode' });
    FakeServe.hold = true;
    await m.prompt(a.id, '[lab event, automated] cancel-test events', null, { automated: true });
    assert.strictEqual(m.get(a.id).state.turnBy, 'a check-in (lane events)');
    assert.ok(m.get(a.id).state.turnStartedAt > 0);
    await m.switchBackend(a.id, 'claude');
    assert.strictEqual(m.get(a.id).pendingBackend, 'claude');
    const r = await m.switchBackend(a.id, 'opencode');
    assert.match(r.note, /the switch to Claude Code is cancelled: the local model \(opencode\) stays in charge/);
    assert.strictEqual(m.get(a.id).pendingBackend, null);
    assert.ok(thread.some((x) => x.role === 'note' && /is cancelled/.test(x.text)));
    FakeServe.hold = false;
    const oc = FakeServe.all.find((f) => f.calls.some((c) => /cancel-test events/.test(c[2])));
    for (const l of oc.listeners) l({ type: 'session.idle', properties: { sessionID: m.get(a.id).sessionID } });
    await until(() => !m.get(a.id).state.busy);
    assert.strictEqual(m.get(a.id).backend, 'opencode', 'no switch happened');
});


test('Kyle\'s message is never blocked when no model can be had now: it waits in the queue with the reason in the chat', async () => {
    const { mk, labDir } = setup();
    const m = mk({ target: async () => { throw new Error('no model is running (stopped): launch one first'); } });
    let ok = true;
    const { def, thread } = pinDef(labDir, { needModel: async () => (ok ? { ok: true, note: 'waiting' } : { ok: false, reason: 'local-rocm1 is paused (dashboard)' }) });
    m.pin('lab', def);
    const a = await m.openPinned({ key: 'lab', owner: 'o', backend: 'claude' });
    await m.switchBackend(a.id, 'opencode');
    ok = false;
    const r = await m.prompt(a.id, 'are you there?');
    assert.strictEqual(r.queued, true);
    assert.ok(thread.some((x) => x.role === 'note' && /your message waits for a model: local-rocm1 is paused/.test(x.text)));
});

// 12-09: a check-in sat silent for minutes while the engine read a 176K-token prompt. While an opencode turn runs, the
// model server's /slots is read every 2 s and the chat gets lldash.progress: reading done / total, then writing tokens.
test('progress from the model server: reading (cache + processed / total), then writing, on the chat state and as events', async () => {
    let slot = { is_processing: true, n_prompt_tokens: 176000, n_prompt_tokens_cache: 95000, n_prompt_tokens_processed: 1000, next_token: [{ n_decoded: 0 }] };
    const srv = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify([slot])); });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const port = srv.address().port;
    try {
        const { mk, labDir } = setup();
        const m = mk({ target: async () => ({ baseURL: `http://127.0.0.1:${port}/v1`, port, ctx: 262144, model: '/m/Qwen3.8-Flash-Next-Avalon-IQ3KS.gguf', engine: 'llama' }) });
        m.pin('lab', pinDef(labDir).def);
        const a = await m.openPinned({ key: 'lab', owner: 'o', backend: 'opencode' });
        const seen = [];
        m.subscribe(a.id, (e) => { if (e.type === 'lldash.progress') seen.push(e.progress); });
        FakeServe.hold = true;
        await m.prompt(a.id, 'update please');
        await until(() => seen.length >= 1);
        assert.deepStrictEqual([seen[0].state, seen[0].done, seen[0].total, seen[0].model], ['reading', 96000, 176000, 'Qwen3.8-Flash-Next-Avalon-IQ3KS']);
        slot = { ...slot, n_prompt_tokens_processed: 81000, next_token: [{ n_decoded: 40 }] };
        await until(() => seen.some((p) => p.state === 'writing'), 5000);
        assert.strictEqual(seen.find((p) => p.state === 'writing').tokens, 40);
        assert.ok(m.get(a.id).state.progress, 'on the chat state (a reopened page gets it in the snapshot)');
        FakeServe.hold = false;
        const oc = FakeServe.all.find((f) => f.calls.some((c) => c[2] === 'update please'));
        for (const l of oc.listeners) l({ type: 'session.idle', properties: { sessionID: m.get(a.id).sessionID } });
        await until(() => !m.get(a.id).state.busy);
        assert.strictEqual(m.get(a.id).state.progress, null, 'cleared when the turn ends');
    } finally { srv.close(); FakeServe.hold = false; }
});
