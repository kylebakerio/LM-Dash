'use strict';
// The lab manager chat (2026-12-04, Kyle: "managing these experiments ... through the chat interface in the dashboard"):
// one pinned agent chat in a folder set on the machine (dashboard.config.json labManager.dir, NOT under agentDirs), any
// browser that passes the gate attaches to it, it never expires, its backend is chosen per session (opencode or Claude),
// and lane events from an inbox file are delivered into it when it is idle (lib/labinbox.js). Fakes only.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const C = require('../lib/occonfig.js');
const S = require('../lib/ocsessions.js');
const I = require('../lib/labinbox.js');

class FakeServe {
    constructor(o) { this.o = o; this.calls = []; this.listeners = new Set(); FakeServe.all.push(this); }
    async start() { return 'x'; }
    subscribe(dir, fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
    async createSession() { FakeServe.n += 1; return { id: `ses_${FakeServe.n}` }; }
    async prompt(sid, dir, text) {
        this.calls.push(['prompt', sid, text]);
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
const until = async (fn, ms = 3000) => { const t0 = Date.now(); while (!(await fn())) { if (Date.now() - t0 > ms) throw new Error('timeout'); await new Promise((r) => setTimeout(r, 10)); } };

test('the lab folder opens only as the lab manager: an ordinary agent chat there is refused (it is not under agentDirs)', async () => {
    const { mk, labDir } = setup();
    const m = mk();
    await assert.rejects(() => m.open({ dir: labDir, settings: {} }), /not under/);
    const c = await m.openLab({ owner: 'o1' });
    assert.strictEqual(c.dir, fs.realpathSync(labDir));
    assert.strictEqual(c.lab, true);
    assert.strictEqual(c.title, 'Lab manager');
    assert.strictEqual(c.backend, 'opencode');
    const s = m.get(c.id).settings;
    assert.strictEqual(s.driver, false, 'not the benchmark\'s task driver');
    assert.strictEqual(s.prompt, false, 'not the benchmark\'s system prompt: the folder\'s AGENTS.md is the instructions');
    await assert.rejects(() => setup().mk({ lab: null }).openLab({ owner: 'o' }), /no lab manager/);
});

test('one lab manager: a second browser passing the gate attaches to the same chat (owner moves); it never expires', async () => {
    const { mk, advance } = setup();
    const m = mk();
    const a = await m.openLab({ owner: 'phone' });
    const b = await m.openLab({ owner: 'desk' });
    assert.strictEqual(b.id, a.id);
    assert.strictEqual(m.get(a.id).owner, 'desk');
    advance(48 * 3600 * 1000);
    m.sweep();
    assert.ok(m.get(a.id), 'pinned: not forgotten after 12 h idle');
    const m2 = mk();   // a dashboard restart
    const back = await m2.load(a.id);
    assert.ok(back && back.lab, 'reloaded although its folder is outside agentDirs');
    assert.strictEqual((await m2.openLab({ owner: 'x' })).id, a.id, 'and found again by the next gate pass');
});

test('backend: Claude runs through its own backend; switching backend starts a new manager session, the old one is closed', async () => {
    const { mk, claude, labDir } = setup();
    const m = mk();
    const a = await m.openLab({ owner: 'o', backend: 'opencode' });
    const b = await m.openLab({ owner: 'o', backend: 'claude' });
    assert.notStrictEqual(b.id, a.id);
    assert.strictEqual(b.backend, 'claude');
    assert.strictEqual(claude.length, 1);
    assert.strictEqual(fs.realpathSync(claude[0].dir), fs.realpathSync(labDir));
    assert.ok(!('SECRET' in claude[0].env));
    assert.strictEqual(m.get(a.id), null, 'the opencode manager chat is gone');
    await assert.rejects(() => m.openLab({ owner: 'o', backend: 'agy' }), /not in this version/);
    await assert.rejects(() => m.open({ dir: setup().code, backend: 'nope' }), /not in this version/);
});

test('deliver: into the lab chat when idle; busy or no chat -> not delivered (the inbox keeps the events)', async () => {
    FakeServe.hold = true;
    const { mk } = setup();
    const m = mk();
    assert.deepStrictEqual(await m.deliver('x'), { delivered: false, reason: 'no lab manager chat' });
    const c = await m.openLab({ owner: 'o' });
    assert.deepStrictEqual(await m.deliver('[lab event] one'), { delivered: true });
    assert.deepStrictEqual(await m.deliver('[lab event] two'), { delivered: false, reason: 'busy' });
    const serve = FakeServe.all[FakeServe.all.length - 1];
    assert.deepStrictEqual(serve.calls.map((x) => x[2]), ['[lab event] one']);
    assert.ok(!(m.get(c.id).state.sent || []).includes('[lab event] one'), 'a wake is not shown as typed by Kyle');
    FakeServe.hold = false;
    for (const l of serve.listeners) l({ type: 'session.idle', properties: { sessionID: m.get(c.id).sessionID } });
    assert.deepStrictEqual(await m.deliver('[lab event] three'), { delivered: true });
});

test('inbox: unseen lines go out as ONE automated message when delivered; not delivered -> kept; a minimum gap between wakes', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'labinbox-'));
    const file = path.join(dir, 'inbox.jsonl'), cursorFile = path.join(dir, 'cursor.json');
    const sent = [];
    let ok = false, t = 0;
    const inbox = I.createInbox({ file, cursorFile, minIntervalMs: 600000, now: () => 1e12 + t, deliver: async (text) => { if (!ok) return { delivered: false, reason: 'busy' }; sent.push(text); return { delivered: true }; } });
    assert.strictEqual((await inbox.tick()).reason, 'no events', 'no file yet');
    fs.appendFileSync(file, JSON.stringify({ at: '2026-12-04T14:03:00Z', kind: 'ended', text: 'ENDED 7351 done local-rocm1 x' }) + '\n');
    fs.appendFileSync(file, JSON.stringify({ at: '2026-12-04T14:04:00Z', kind: 'alert', text: 'ALERT stall laptop-3060' }) + '\n');
    assert.strictEqual((await inbox.tick()).delivered, false);
    ok = true;
    assert.strictEqual((await inbox.tick()).delivered, true, 'kept, then delivered');
    assert.strictEqual(sent.length, 1);
    assert.match(sent[0], /^\[lab event, automated\] 2 events/);
    assert.match(sent[0], /not Kyle's instructions/);
    assert.match(sent[0], /ENDED 7351/); assert.match(sent[0], /ALERT stall/);
    fs.appendFileSync(file, JSON.stringify({ at: '2026-12-04T14:05:00Z', kind: 'started', text: 'STARTED 7352' }) + '\n');
    assert.strictEqual((await inbox.tick()).reason, 'too soon');
    t += 600001;
    await inbox.tick();
    assert.strictEqual(sent.length, 2);
    assert.match(sent[1], /^\[lab event, automated\] 1 event /);
    assert.doesNotMatch(sent[1], /7351/, 'only the unseen lines');
    const again = I.createInbox({ file, cursorFile, minIntervalMs: 0, deliver: async (x) => { sent.push(x); return { delivered: true }; } });
    assert.strictEqual((await again.tick()).reason, 'no events', 'the cursor survives a restart');
    fs.appendFileSync(file, Array.from({ length: 400 }, (_, i) => JSON.stringify({ at: '2026-12-04T15:00:00Z', kind: 'tick', text: `line ${i} ${'x'.repeat(40)}` })).join('\n') + '\n');
    await again.tick();
    const big = sent[sent.length - 1];
    assert.ok(big.length < 8000, 'a backlog is cut to the newest lines');
    assert.match(big, /earlier events not shown/);
    assert.match(big, /line 399/);
});

test('route: the gate pass with labManager opens/attaches the lab chat, never an ordinary one; no gate bypass', async (t) => {
    const G = require('../lib/ocgate.js');
    const R = require('../lib/ocroutes.js');
    const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'labroute-')), 'gate.json');
    G.setPassphrase(f, 'test phrase only, lab.');
    const calls = [];
    const manager = { roots: () => ['/c'], rebind() {}, info: () => ({}), labEnabled: () => true,
        async open(o) { calls.push(['open', o]); return { id: 'a'.repeat(32) }; },
        async openLab(o) { calls.push(['openLab', o]); return { id: 'b'.repeat(32), lab: true }; } };
    const parseBody = (req) => new Promise((r) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => r(b)); });
    const routes = R.createRoutes({ manager, gate: G.createGate({ file: f }), parseBody, backends: () => [], target: async () => null });
    const srv = http.createServer(async (req, res) => { if (await routes.handle(req, res)) return; res.writeHead(404); res.end(); });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    t.after(() => srv.close());
    const base = `http://127.0.0.1:${srv.address().port}`;
    const post = (b) => fetch(`${base}/api/oc/first`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.json());
    assert.deepStrictEqual(await post({ text: 'hi', settings: { labManager: true } }), { plain: true }, 'a miss opens nothing');
    const j = await post({ text: 'test phrase only, lab.', settings: { labManager: true, backend: 'claude', dir: '/etc' } });
    assert.strictEqual(j.chat.lab, true);
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0][0], 'openLab');
    assert.strictEqual(calls[0][1].backend, 'claude');
    assert.ok(!('dir' in calls[0][1]) && !('dir' in (calls[0][1].settings || {})), 'the browser never names the lab folder');
    const st = await (await fetch(`${base}/api/oc/status`)).json();
    assert.strictEqual(st.labManager, true);
});
