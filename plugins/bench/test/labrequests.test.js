'use strict';
// REQUESTS FROM CLAUDE AGENTS TO THE LAB MANAGER (2026-12-08, Kyle approved; lib/labrequests.js): a Claude session asks
// the Lab manager to do lab work through a LOCAL file (sweeps/lab-manager/bin/ask-manager appends a line to
// logs/lab-manager/requests.jsonl; no HTTP route: the chat's route is behind Kyle's gate). The dashboard relays each
// request into the manager's thread as a message headed "[from Claude, automated] (agent: <name>, request <id>)", under
// the same wake policy as the lane events, and records the manager's reply against the request id in a local outbox
// (logs/lab-manager/replies.jsonl) for the requesting agent to read and check.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const L = require('../lib/labmanager.js');

const DASH = (process.env.LMDASH_DIR || process.env.LLDASH_DIR) ? path.resolve(process.env.LMDASH_DIR || process.env.LLDASH_DIR) : path.resolve(__dirname, '..', '..', '..');

function setup(cfgOver = {}, { root: given = null, laneManager = null } = {}) {
    const root = given || fs.mkdtempSync(path.join(os.tmpdir(), 'labreq-'));
    const dir = path.join(root, 'manager'); fs.mkdirSync(dir, { recursive: true });
    if (!fs.existsSync(path.join(dir, 'STATE.md'))) fs.writeFileSync(path.join(dir, 'STATE.md'), '# Lab manager state\n');
    const inbox = path.join(root, 'inbox.jsonl');
    const cfg = { dir, inbox, thread: path.join(root, 'thread.jsonl'), ...cfgOver };
    let t = 1e12;
    const chats = { state: { live: true, busy: false, fresh: false }, delivered: [],
        async live() { return this.state; },
        async deliver(key, text) { this.delivered.push(text); return { delivered: true }; },
        ask() { return new Promise(() => {}); } };
    const lm = L.createLabManager({ config: () => ({ labManager: cfg }), saveConfig: async () => {}, chats, logsDir: root, laneManager, now: () => t });
    const ev = (kind, text, at = '2026-12-08T08:00:00Z') => fs.appendFileSync(inbox, `${JSON.stringify({ at, kind, text })}\n`);
    // the line bin/ask-manager writes (its Python test pins the same shape)
    const req = (id, text, agent = 'ai-5b-helper') => fs.appendFileSync(path.join(root, 'requests.jsonl'), `${JSON.stringify({ id, at: '2026-12-08T08:10:00Z', from: 'claude', agent, text })}\n`);
    const outbox = () => { try { return fs.readFileSync(path.join(root, 'replies.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
    const thread = () => { try { return fs.readFileSync(cfg.thread, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
    return { root, dir, lm, chats, ev, req, outbox, thread, advance: (ms) => { t += ms; } };
}
const ASK = 'List the running queue items per lane with their names, and say which lane you\'d wake on.';

test('a request is relayed into the thread headed "[from Claude, automated] (agent, request id)", once; the outbox says delivered', async () => {
    const s = setup({ wake: 'between', wakeMinutes: 30 });
    s.ev('ended', 'ENDED 7425 done local-gpu official-v1-qwen4 (fail 1/1)');
    assert.strictEqual((await s.lm.tick()).delivered, true, 'the start\'s catch-up');
    s.advance(31 * 60000);
    s.req('req-1208-081000-ab12', ASK);
    assert.strictEqual((await s.lm.tick()).delivered, true, 'a request wakes the manager like an alert (no item had to end)');
    const msg = s.chats.delivered[1];
    assert.ok(msg.startsWith('[from Claude, automated] (agent: ai-5b-helper, request req-1208-081000-ab12)\n'), msg);
    assert.ok(msg.includes(ASK));
    assert.match(msg, /not from Kyle/, 'says it is not Kyle');
    assert.doesNotMatch(msg, /lab event/, 'no lane events were unread');
    assert.strictEqual((await s.lm.tick()).reason, 'no events', 'delivered once: the request cursor moved');
    const d = s.outbox().filter((r) => r.kind === 'delivered');
    assert.deepStrictEqual(d.map((r) => [r.id, r.agent]), [['req-1208-081000-ab12', 'ai-5b-helper']]);
});

test('the same wake policy: too soon waits, wake off waits, busy waits; a not-live manager borrows its lane for a request alone', async () => {
    const s = setup({ wake: 'between', wakeMinutes: 60 });
    s.ev('ended', 'ENDED 1 done local-gpu a');
    await s.lm.tick();
    s.req('req-a', 'one');
    assert.strictEqual((await s.lm.tick()).reason, 'too soon', 'at most once per wakeMinutes, like the events');
    s.chats.state = { live: true, busy: true };
    s.advance(61 * 60000);
    assert.strictEqual((await s.lm.tick()).reason, 'busy');
    s.chats.state = { live: true, busy: false, fresh: false };
    assert.strictEqual((await s.lm.tick()).delivered, true);

    const off = setup({ wake: 'off' });
    off.ev('ended', 'ENDED 2 done local-gpu b');
    await off.lm.tick();
    off.req('req-b', 'two');
    off.advance(24 * 3600 * 1000);
    assert.strictEqual((await off.lm.tick()).reason, 'wake off');

    let borrowed = 0;
    const lane = { phase: () => 'idle', maybeBorrow: async () => { borrowed += 1; return { borrowed: true, phase: 'waiting' }; }, advance: async () => ({}), cancelWait: () => {}, state: () => ({}) };
    const nl = setup({ wake: 'between', wakeMinutes: 30 }, { laneManager: lane });
    nl.chats.state = { live: false, reason: 'no model is running', backend: 'opencode' };
    nl.req('req-c', 'three');
    const r = await nl.lm.tick();
    assert.strictEqual(borrowed, 1, 'a request alone arms the between-runs borrow');
    assert.strictEqual(r.reason, 'lane-borrow:waiting');
    // the borrowed lane's delivery (deliverNow) takes requests even with no lane events
    const dn = await nl.lm.deliverNow();
    assert.strictEqual(dn.delivered, true);
    assert.ok(nl.chats.delivered[0].startsWith('[from Claude, automated] (agent: ai-5b-helper, request req-c)'));
});

test('requests and unread lane events go in as ONE message: the request(s) first, then the events block', async () => {
    const s = setup();
    s.req('req-1', 'first', 'ai-5b-helper');
    s.req('req-2', 'second', 'other-agent');
    s.ev('ended', 'ENDED 7426 done local-gpu official-v1-qwen4 (pass 1/1)');
    assert.strictEqual((await s.lm.tick()).delivered, true);
    const msg = s.chats.delivered[0];
    assert.ok(msg.startsWith('[from Claude, automated] (agent: ai-5b-helper, request req-1)\nfirst'), msg);
    assert.match(msg, /\n\[from Claude, automated\] \(agent: other-agent, request req-2\)\nsecond/);
    assert.match(msg, /\n\[lab event, automated\] catch-up: 1 event[\s\S]*7426/);
    assert.ok(msg.indexOf('req-2') < msg.indexOf('[lab event'), 'requests first');
});

test('labelling: the thread record of a request says source claude, the agent and the ids; the chat shows it as a follow-up, the seed as "Claude"', () => {
    const s = setup();
    const text = '[from Claude, automated] (agent: ai-5b-helper, request req-9)\nList the lanes.\n\n(note)';
    s.lm.def.record({ role: 'event', text, backend: 'opencode' });
    s.lm.def.record({ role: 'event', text: '[lab event, automated] 1 event from the lane feed', backend: 'opencode' });
    const [r, e] = s.thread();
    assert.strictEqual(r.source, 'claude');
    assert.strictEqual(r.agent, 'ai-5b-helper');
    assert.deepStrictEqual(r.requests, ['req-9']);
    assert.strictEqual(e.source, undefined, 'a lane event is not a request');
    const m = L.toMessages([r])[0];
    assert.strictEqual(m.info.role, 'user');
    assert.strictEqual(m.info.from, undefined, 'never shown as Kyle\'s own message');
    const seed = L.seedText({ recs: [r], stateText: '', threadFile: '/t', backend: 'opencode' });
    assert.match(seed, /### Claude \(agent ai-5b-helper\)/);
    assert.doesNotMatch(seed, /### lane feed/);
    // a header further down an event's text (not heading it) is not a request
    s.lm.def.record({ role: 'event', text: `[lab event, automated] x\n${text}` });
    assert.strictEqual(s.thread()[2].source, undefined);
});

test('Kyle\'s own message never carries a waiting request (each request gets its own automated turn)', () => {
    const s = setup();
    s.req('req-k', 'do a thing');
    assert.strictEqual(s.lm.def.prelude({ automated: false, fresh: false, backend: 'opencode' }), null);
});

test('reply capture: the manager\'s answer to a request turn lands in the outbox under the request id; the next turns do not', () => {
    const s = setup();
    const head = (id) => `[from Claude, automated] (agent: ai-5b-helper, request ${id})\nList the lanes.`;
    s.lm.def.record({ role: 'event', text: head('req-1'), backend: 'opencode' });
    s.lm.def.record({ role: 'assistant', text: 'local-gpu runs the hipfire B4 run (7834).', tools: ['bash: sqlite3 -> done'], backend: 'opencode' });
    let replies = s.outbox().filter((r) => r.kind === 'reply');
    assert.strictEqual(replies.length, 1);
    assert.strictEqual(replies[0].id, 'req-1');
    assert.strictEqual(replies[0].agent, 'ai-5b-helper');
    assert.match(replies[0].text, /hipfire B4 run \(7834\)/);
    assert.deepStrictEqual(replies[0].tools, ['bash: sqlite3 -> done']);
    s.lm.def.record({ role: 'owner', text: 'Kyle: how is it going?' });
    s.lm.def.record({ role: 'assistant', text: 'Fine.' });
    s.lm.def.record({ role: 'event', text: '[lab event, automated] 1 event' });
    s.lm.def.record({ role: 'assistant', text: 'nothing to do' });
    assert.strictEqual(s.outbox().filter((r) => r.kind === 'reply').length, 1, 'Kyle\'s turn and a lane wake are not replies');

    // a looped answer and the nudged continuation: both recorded, the last is the answer
    s.lm.def.record({ role: 'event', text: head('req-2') });
    s.lm.def.record({ role: 'assistant', text: 'loop loop', error: null });
    s.lm.def.record({ role: 'note', text: 'loop guard: the reply repeated ...' });
    s.lm.def.record({ role: 'event', text: 'Your last reply repeated the same text; stop, and take the next concrete step.', nudge: true });
    s.lm.def.record({ role: 'assistant', text: 'done: queued nothing' });
    replies = s.outbox().filter((r) => r.kind === 'reply' && r.id === 'req-2');
    assert.deepStrictEqual(replies.map((r) => r.text), ['loop loop', 'done: queued nothing']);

    // Kyle's message injected into the running request turn (Claude Code) does not cut the reply off
    s.lm.def.record({ role: 'event', text: head('req-3') });
    s.lm.def.record({ role: 'owner', text: 'also check laptop-3060', injected: true });
    s.lm.def.record({ role: 'assistant', text: 'both done' });
    assert.deepStrictEqual(s.outbox().filter((r) => r.kind === 'reply' && r.id === 'req-3').map((r) => r.text), ['both done']);

    // a turn that ended in an error is recorded as such (the agent sees it ended without an answer)
    s.lm.def.record({ role: 'event', text: head('req-4') });
    s.lm.def.record({ role: 'assistant', text: '', tools: [], error: 'model server went away' });
    const e = s.outbox().find((r) => r.kind === 'reply' && r.id === 'req-4');
    assert.strictEqual(e.error, 'model server went away');
});

test('reply capture survives a dashboard restart between the request and the answer (read from the thread, not memory)', () => {
    const a = setup();
    a.lm.def.record({ role: 'event', text: '[from Claude, automated] (agent: ai-5b-helper, request req-r)\nx' });
    const b = setup({}, { root: a.root });   // a new dashboard process: same files, fresh memory
    b.lm.def.record({ role: 'assistant', text: 'answer after restart' });
    assert.deepStrictEqual(b.outbox().filter((r) => r.kind === 'reply').map((r) => [r.id, r.text]), [['req-r', 'answer after restart']]);
});

test('with the core: a request goes through the pinned chat, the thread shows it from Claude, the reply reaches the outbox; an injected message is marked', async () => {
    const S = require(path.join(DASH, 'lib', 'ocsessions.js'));
    const C = require(path.join(DASH, 'lib', 'occonfig.js'));
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'labreq-core-'));
    let m = null;
    const chats = { deliver: (k, t, o) => m.deliverPinned(k, t, o), live: (k) => m.livePinned(k), ask: () => new Promise(() => {}) };
    const dir = path.join(root, 'manager'); fs.mkdirSync(dir);
    const cfg = { dir, inbox: path.join(root, 'inbox.jsonl'), thread: path.join(root, 'thread.jsonl'), localModel: 'm' };
    const lm = L.createLabManager({ config: () => ({ labManager: cfg }), saveConfig: async () => {}, chats, logsDir: root });
    let n = 0;
    class Fake {
        constructor(o) { this.o = o; this.ls = new Set(); this.busy = false; }
        async start() {} subscribe(d, fn) { this.ls.add(fn); return () => this.ls.delete(fn); }
        async createSession() { return { id: `ses_${Math.random().toString(36).slice(2)}` }; }
        inject() { return this.busy; }
        async prompt(sid) {
            n += 1; const k = n;
            const emit = (e) => { for (const l of this.ls) l(e); };
            this.busy = true;
            emit({ type: 'session.status', properties: { sessionID: sid, status: { type: 'busy' } } });
            setTimeout(() => {
                emit({ type: 'message.updated', properties: { info: { id: `a${k}`, sessionID: sid, role: 'assistant' } } });
                emit({ type: 'message.part.updated', properties: { part: { id: `a${k}:0`, sessionID: sid, messageID: `a${k}`, type: 'text', text: `answer ${k}` } } });
                this.busy = false;
                emit({ type: 'session.idle', properties: { sessionID: sid } });
            }, 40);
        }
        async abort() {} async messages() { return []; } async stop() {} killNow() {}
    }
    m = S.createManager({ home: root, paths: C.agentPaths(root, {}), allowRoots: [], ServeImpl: Fake, pins: new Map([['lab', lm.def]]), sweepMs: 0, env: { PATH: '/bin', HOME: root },
        target: async () => ({ baseURL: 'http://127.0.0.1:1/v1', port: 1, ctx: 65536, model: 'm', engine: 'llama' }), altBackends: { claude: (o) => new Fake(o) } });
    const until = async (fn) => { const t0 = Date.now(); while (!fn()) { if (Date.now() - t0 > 3000) throw new Error('timeout'); await new Promise((r) => setTimeout(r, 10)); } };
    const c = await m.openPinned({ key: 'lab', owner: 'o', backend: 'claude' });
    fs.appendFileSync(path.join(root, 'requests.jsonl'), `${JSON.stringify({ id: 'req-core-1', at: new Date().toISOString(), from: 'claude', agent: 'ai-5b-helper', text: ASK })}\n`);
    assert.strictEqual((await lm.tick()).delivered, true);
    // Kyle types while the request turn runs: Claude Code takes it into the running turn (inject)
    const inj = await m.prompt(c.id, 'and the laptops?');
    assert.strictEqual(inj.injected, true);
    await until(() => !m.get(c.id).state.busy && fs.existsSync(path.join(root, 'replies.jsonl')) && /"reply"/.test(fs.readFileSync(path.join(root, 'replies.jsonl'), 'utf8')));
    const thread = fs.readFileSync(path.join(root, 'thread.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.deepStrictEqual(thread.map((r) => [r.role, r.source || null]), [['event', 'claude'], ['owner', null], ['assistant', null]]);
    assert.ok(thread[0].text.startsWith('[from Claude, automated] (agent: ai-5b-helper, request req-core-1)'));
    assert.strictEqual(thread[1].injected, true, 'the core marks a message injected into a running turn');
    const out = fs.readFileSync(path.join(root, 'replies.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.deepStrictEqual(out.map((r) => [r.kind, r.id]), [['delivered', 'req-core-1'], ['reply', 'req-core-1']]);
    assert.strictEqual(out[1].text, 'answer 1');
    assert.strictEqual(fs.statSync(path.join(root, 'replies.jsonl')).mode & 0o777, 0o600, 'the outbox is private like the thread');
});

test('no HTTP route was added: the lab manager\'s routes are the same four, and the request channel is files only', () => {
    const routes = [];
    require('../routes/labmanager')({ route: (r) => routes.push(`${r.method} ${r.path}`) }, {});
    // (12-09: plus POST /api/lab-manager/local, the chat's "Load it now" through the take-over, and /return, the Lanes
    // list's "Return to the tests" -- neither is a request channel)
    assert.deepStrictEqual(routes.sort(), ['GET /api/lab-manager/ask', 'GET /api/lab-manager/mode', 'POST /api/lab-manager/ask', 'POST /api/lab-manager/local', 'POST /api/lab-manager/notify', 'POST /api/lab-manager/return']);
    // nowhere else in the dashboard names a lab-manager route
    const files = [path.join(DASH, 'server4.js'), ...fs.readdirSync(path.join(DASH, 'lib')).filter((f) => f.endsWith('.js')).map((f) => path.join(DASH, 'lib', f))];
    for (const p of fs.readdirSync(path.join(DASH, 'plugins'))) {
        for (const sub of ['', 'routes', 'lib']) {
            const d = path.join(DASH, 'plugins', p, sub);
            try { for (const f of fs.readdirSync(d)) if (f.endsWith('.js')) files.push(path.join(d, f)); } catch { /* none */ }
        }
    }
    const seen = new Set();
    for (const f of files) for (const x of fs.readFileSync(f, 'utf8').matchAll(/\/api\/lab-manager\/[a-z-]+/g)) seen.add(x[0]);
    assert.deepStrictEqual([...seen].sort(), ['/api/lab-manager/ask', '/api/lab-manager/local', '/api/lab-manager/mode', '/api/lab-manager/notify', '/api/lab-manager/return']);
    const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'labrequests.js'), 'utf8');
    assert.doesNotMatch(src, /\.route\s*\(|\bctx\b/, 'registers no route (it is never given the plugin context)');
    assert.doesNotMatch(src, /require\(['"](?:node:)?(?:https?|net|http2)['"]\)/, 'no network module');
});
