'use strict';
// The dashboard's opencode chat routes (lib/ocroutes.js, Kyle 2026-12-01; hardened 12-02 after a security review). Lab
// dashboard only; same-origin only; a chat's first message must be the passphrase, and a wrong one is answered exactly
// like "not an opencode chat" with nothing opened. Each agent chat belongs to the browser that passed the gate: an
// HttpOnly, SameSite=Strict cookie minted then; every call on the chat needs it. No gate file: the feature is not there
// (config 404) and nothing opens. A fake manager and a real gate file with a test-only phrase.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const G = require('../lib/ocgate.js');
const R = require('../lib/ocroutes.js');

const FAKE = 'open sesame, test only.';
const ID = 'a'.repeat(32);

function fakeManager() {
    const calls = [];
    const subs = new Set();
    const chats = new Map();
    return {
        calls, chats,
        roots: () => ['/home/u/code'],
        async open(o) {
            calls.push(['open', { dir: o.dir, settings: o.settings }]);
            if (o.dir === '/bad') throw new Error('/bad is not under the allowed directories');
            chats.set(ID, { id: ID, owner: o.owner });
            return { id: ID, dir: o.dir, title: 'x', settings: o.settings };
        },
        async load(id) { return chats.get(id) || null; },
        get(id) { return chats.get(id) || null; },
        subscribe(id, fn) { subs.add(fn); fn({ type: 'lldash.snapshot', chat: { id }, state: { messages: [] } }); return () => subs.delete(fn); },
        push(e) { for (const f of subs) f(e); },
        statuses(ids, owner) { return ids.filter((i) => chats.has(i) && chats.get(i).owner === owner).map((id) => ({ id, busy: false })); },
        async prompt(id, text, variant, o) { calls.push(o && o.images ? ['prompt', id, text, variant, o.images] : ['prompt', id, text, variant]); },
        async abort(id) { calls.push(['abort', id]); },
        async reply(id, r, a) { calls.push(['reply', id, r, a]); },
        async update(id, s) { calls.push(['update', id, s]); return { id, settings: s }; },
        async close(id) { calls.push(['close', id]); return true; },
        async tasks() { return { tasks: [{ id: 1, title: 't', status: 'open' }] }; },
        rebound: [],
        rebind(from, to) { this.rebound.push([from, to]); for (const c of chats.values()) if (c.owner === from) c.owner = to; },
    };
}

function parseBody(req) { return new Promise((resolve) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => resolve(b)); }); }

async function serverWith(manager, gateFile, gateOpts = {}, backends = [{ id: 'opencode', available: true }, { id: 'claude', available: false }]) {
    const routes = R.createRoutes({ manager, gate: G.createGate({ file: gateFile, ...gateOpts }), parseBody, backends: () => backends, target: async () => ({ ctx: 65536, model: '/m/q.gguf', engine: 'llama', port: 8095 }) });
    const srv = http.createServer(async (req, res) => {
        res.setHeader('Access-Control-Allow-Origin', '*');      // as server4.js does for every response
        if (await routes.handle(req, res)) return;
        res.writeHead(404); res.end('not mine');
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    return { srv, base: `http://127.0.0.1:${srv.address().port}` };
}

function gateFile(set = true) { const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ocroutes-')), 'gate.json'); if (set) G.setPassphrase(f, FAKE); return f; }
const post = (u, body, headers = {}) => fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
const cookieOf = (res) => (res.headers.get('set-cookie') || '').split(';')[0];

async function opened(base) {
    const r = await post(`${base}/api/oc/first`, { text: FAKE, settings: { dir: '/home/u/code/p' } });
    return { res: r, json: await r.json(), cookie: cookieOf(r) };
}

test('first message: the passphrase opens a chat and binds it to this browser (HttpOnly, SameSite=Strict cookie); anything else is {plain:true}, no cookie', async (t) => {
    const m = fakeManager();
    const { srv, base } = await serverWith(m, gateFile());
    t.after(() => srv.close());
    const wrong = await post(`${base}/api/oc/first`, { text: 'hello there', settings: { dir: '/home/u/code/p' } });
    assert.strictEqual(wrong.status, 200);
    assert.deepStrictEqual(await wrong.json(), { plain: true });
    assert.strictEqual(wrong.headers.get('set-cookie'), null);
    assert.strictEqual(m.calls.length, 0);
    const right = await post(`${base}/api/oc/first`, { text: `  ${FAKE} `, settings: { dir: '/home/u/code/p', thinking: 'low' } });
    const j = await right.json();
    assert.strictEqual(j.opencode, true);
    assert.strictEqual(j.chat.id, ID);
    assert.deepStrictEqual(m.calls[0], ['open', { dir: '/home/u/code/p', settings: { thinking: 'low' } }]);
    const sc = right.headers.get('set-cookie');
    assert.match(sc, /^oc_owner=[A-Za-z0-9_-]{40,};/);
    assert.match(sc, /HttpOnly/); assert.match(sc, /SameSite=Strict/); assert.match(sc, /Path=\/api\/oc\//); assert.match(sc, /Max-Age=43200/);
    assert.doesNotMatch(sc, /Secure/, 'plain http: a browser may drop a Secure cookie there, and the chat would 404 at once');
    assert.strictEqual(m.chats.get(ID).owner.length, 64, 'the chat keeps a hash of the cookie, not the cookie');
    assert.ok(!JSON.stringify(j).includes('sesame'), 'never echoed');
    const bad = await (await post(`${base}/api/oc/first`, { text: FAKE, settings: { dir: '/bad' } })).json();
    assert.strictEqual(bad.opencode, true);
    assert.match(bad.error, /not under/);
});

test('a chat answers only the browser that opened it: without its cookie (or with another) every call is 404', async (t) => {
    const m = fakeManager();
    const { srv, base } = await serverWith(m, gateFile());
    t.after(() => srv.close());
    const { cookie } = await opened(base);
    for (const h of [{}, { Cookie: 'oc_owner=someone-else-entirely-0123456789abcdef0123456789' }]) {
        assert.strictEqual((await post(`${base}/api/oc/chats/${ID}/prompt`, { text: 'x' }, h)).status, 404);
        assert.strictEqual((await fetch(`${base}/api/oc/chats/${ID}/events`, { headers: h })).status, 404);
        assert.deepStrictEqual((await (await post(`${base}/api/oc/chats/status`, { ids: [ID] }, h)).json()).chats, []);
    }
    assert.ok(!m.calls.some((c) => c[0] === 'prompt'));
    const ok = await post(`${base}/api/oc/chats/${ID}/prompt`, { text: 'do it', variant: 'medium' }, { Cookie: cookie });
    assert.strictEqual(ok.status, 200);
    assert.match(ok.headers.get('set-cookie') || '', /Max-Age=43200/, 'used: its 12 hours start again');
    const again = await post(`${base}/api/oc/first`, { text: FAKE, settings: { dir: '/home/u/code/p' } }, { Cookie: cookie });
    const fresh = cookieOf(again);
    assert.match(fresh, /^oc_owner=/);
    assert.notStrictEqual(fresh, cookie, 'every gate pass mints a fresh key (a planted cookie is never adopted)');
    assert.deepStrictEqual(m.rebound, [[require('../lib/ocroutes.js').ownerHash(cookie.split('=')[1]), require('../lib/ocroutes.js').ownerHash(fresh.split('=')[1])]], 'this browser\'s earlier chats move to the new key');
});

test('same origin only: a request from another site is refused, and no route here carries the any-origin CORS header', async (t) => {
    const m = fakeManager();
    const { srv, base } = await serverWith(m, gateFile());
    t.after(() => srv.close());
    const x = await post(`${base}/api/oc/first`, { text: FAKE, settings: { dir: '/home/u/code/p' } }, { Origin: 'https://evil.example' });
    assert.strictEqual(x.status, 403);
    assert.strictEqual(x.headers.get('access-control-allow-origin'), null);
    assert.strictEqual(m.calls.length, 0);
    const site = await post(`${base}/api/oc/chats/status`, { ids: [ID] }, { 'Sec-Fetch-Site': 'cross-site' });
    assert.strictEqual(site.status, 403);
    const viaTunnel = await post(`${base}/api/oc/chats/status`, { ids: [ID] }, { 'Sec-Fetch-Site': 'same-origin', Origin: 'https://ai.example.dev' });
    assert.strictEqual(viaTunnel.status, 200, 'the browser says same-origin: a proxy\'s Host does not matter');
    const same = await post(`${base}/api/oc/chats/status`, { ids: [ID] }, { Origin: base });
    assert.strictEqual(same.status, 200);
    assert.strictEqual(same.headers.get('access-control-allow-origin'), null);
    const opt = await fetch(`${base}/api/oc/first`, { method: 'OPTIONS', headers: { Origin: 'https://evil.example' } });
    assert.strictEqual(opt.status, 403, 'no preflight pass either');
});

test('a chat\'s calls with its cookie: prompt (thinking variant), abort, permission, settings, tasks, close; an unknown id is 404', async (t) => {
    const m = fakeManager();
    const { srv, base } = await serverWith(m, gateFile());
    t.after(() => srv.close());
    const { cookie } = await opened(base);
    const H = { Cookie: cookie };
    m.calls.length = 0;
    assert.strictEqual((await post(`${base}/api/oc/chats/${ID}/prompt`, { text: 'do it', variant: 'medium' }, H)).status, 200);
    assert.strictEqual((await post(`${base}/api/oc/chats/${ID}/abort`, {}, H)).status, 200);
    assert.strictEqual((await post(`${base}/api/oc/chats/${ID}/permission`, { requestId: 'per_1', reply: 'once' }, H)).status, 200);
    assert.strictEqual((await post(`${base}/api/oc/chats/${ID}/settings`, { settings: { permissions: 'ask' } }, H)).status, 200);
    assert.deepStrictEqual(await (await fetch(`${base}/api/oc/chats/${ID}/tasks`, { headers: H })).json(), { tasks: [{ id: 1, title: 't', status: 'open' }] });
    assert.strictEqual((await fetch(`${base}/api/oc/chats/${ID}`, { method: 'DELETE', headers: H })).status, 200);
    assert.deepStrictEqual(m.calls, [['prompt', ID, 'do it', 'medium'], ['abort', ID], ['reply', ID, 'per_1', 'once'], ['update', ID, { permissions: 'ask' }], ['close', ID]]);
    assert.strictEqual((await post(`${base}/api/oc/chats/${'b'.repeat(32)}/prompt`, { text: 'x' }, H)).status, 404);
    assert.strictEqual((await post(`${base}/api/oc/chats/not-an-id/prompt`, { text: 'x' }, H)).status, 404);
    assert.strictEqual((await post(`${base}/api/oc/nothing`, {}, H)).status, 404);
    const st = await (await post(`${base}/api/oc/chats/status`, { ids: [ID, 'c'.repeat(32)] }, H)).json();
    assert.deepStrictEqual(st.chats.map((c) => c.id), [ID]);
});

test('the event stream: the snapshot first, then the chat\'s events', async (t) => {
    const m = fakeManager();
    const { srv, base } = await serverWith(m, gateFile());
    t.after(() => srv.close());
    const { cookie } = await opened(base);
    const ac = new AbortController();
    const res = await fetch(`${base}/api/oc/chats/${ID}/events`, { signal: ac.signal, headers: { Cookie: cookie } });
    assert.match(res.headers.get('content-type'), /event-stream/);
    const reader = res.body.getReader();
    let text = '';
    setTimeout(() => m.push({ type: 'session.idle', properties: { sessionID: 's' } }), 30);
    while (!text.includes('session.idle')) { const { value } = await reader.read(); text += new TextDecoder().decode(value); }
    ac.abort();
    const types = text.split('\n').filter((l) => l.startsWith('data:')).map((l) => JSON.parse(l.slice(5)).type);
    assert.deepStrictEqual(types, ['lldash.snapshot', 'session.idle']);
});

test('the settings data (defaults, roots, model, backends) is a chat\'s, behind its cookie; /api/oc/config answers 404 whether or not a gate is set', async (t) => {
    const m = fakeManager();
    const { srv, base } = await serverWith(m, gateFile());
    t.after(() => srv.close());
    const unset = await serverWith(fakeManager(), gateFile(false));
    t.after(() => unset.srv.close());
    const a = await fetch(`${base}/api/oc/config`); const b = await fetch(`${unset.base}/api/oc/config`);
    assert.deepStrictEqual([a.status, await a.text()], [b.status, await b.text()], 'the same answer: nothing says whether a gate file exists');
    assert.strictEqual(a.status, 404);
    const { cookie } = await opened(base);
    const j = await (await fetch(`${base}/api/oc/chats/${ID}/config`, { headers: { Cookie: cookie } })).json();
    assert.strictEqual(j.defaults.permissions, 'allow');
    assert.strictEqual(j.defaults.reserved, 22528);
    assert.deepStrictEqual(j.roots, ['/home/u/code']);
    assert.strictEqual(j.model.ctx, 65536);
    assert.deepStrictEqual(j.backends.map((x) => x.id), ['opencode', 'claude']);
    assert.ok(!/gate|pass/i.test(JSON.stringify(j)));
    assert.strictEqual((await fetch(`${base}/api/oc/chats/${ID}/config`)).status, 404, 'no cookie: nothing');
});

test('no gate file: the first message is answered {plain:true} like any miss, and nothing opens', async (t) => {
    const m = fakeManager();
    const { srv, base } = await serverWith(m, gateFile(false));
    t.after(() => srv.close());
    const r = await post(`${base}/api/oc/first`, { text: FAKE, settings: { dir: '/home/u/code/p' } });
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(await r.json(), { plain: true });
    assert.strictEqual(m.calls.length, 0);
});

test('throttled: 429 with Retry-After (the page keeps the message unsent); the queue full: 503', async (t) => {
    const m = fakeManager();
    const { srv, base } = await serverWith(m, gateFile(), { globalLimit: 1000 });
    t.after(() => srv.close());
    for (let i = 0; i < 5; i++) await post(`${base}/api/oc/first`, { text: `wrong ${i}`, settings: {} });
    const r = await post(`${base}/api/oc/first`, { text: FAKE, settings: { dir: '/home/u/code/p' } });
    assert.strictEqual(r.status, 429);
    assert.ok(Number(r.headers.get('retry-after')) > 0);
    assert.strictEqual(m.calls.length, 0);
    const busy = await serverWith(fakeManager(), gateFile(), { maxQueue: 0 });
    t.after(() => busy.srv.close());
    assert.strictEqual((await post(`${busy.base}/api/oc/first`, { text: FAKE, settings: {} })).status, 503);
});

test('the client a miss is counted against: the tunnel\'s visitor (CF-Connecting-IP) when the request comes through cloudflared on loopback', () => {
    assert.strictEqual(R.clientOf({ socket: { remoteAddress: '127.0.0.1' }, headers: { 'cf-connecting-ip': '203.0.113.9' } }), '203.0.113.9');
    assert.strictEqual(R.clientOf({ socket: { remoteAddress: '192.168.1.5' }, headers: { 'cf-connecting-ip': '203.0.113.9' } }), '192.168.1.5', 'not from loopback: the header is not trusted');
    assert.strictEqual(R.clientOf({ socket: { remoteAddress: '::ffff:127.0.0.1' }, headers: {} }), '127.0.0.1');
});

test('over https (the tunnel: X-Forwarded-Proto / CF-Visitor) the owner cookie is Secure', async (t) => {
    const m = fakeManager();
    const { srv, base } = await serverWith(m, gateFile());
    t.after(() => srv.close());
    for (const h of [{ 'X-Forwarded-Proto': 'https' }, { 'CF-Visitor': '{"scheme":"https"}' }]) {
        const r = await post(`${base}/api/oc/first`, { text: FAKE, settings: { dir: '/home/u/code/p' } }, h);
        assert.match(r.headers.get('set-cookie'), /; Secure/);
    }
});

test('the gate file removed: every agent chat route answers 404 at once, cookie or not (a kill switch)', async (t) => {
    const m = fakeManager();
    const f = gateFile();
    const { srv, base } = await serverWith(m, f);
    t.after(() => srv.close());
    const { cookie } = await opened(base);
    fs.rmSync(f);
    assert.strictEqual((await post(`${base}/api/oc/chats/${ID}/prompt`, { text: 'x' }, { Cookie: cookie })).status, 404);
    assert.strictEqual((await fetch(`${base}/api/oc/chats/${ID}/events`, { headers: { Cookie: cookie } })).status, 404);
    assert.deepStrictEqual(await (await post(`${base}/api/oc/chats/status`, { ids: [ID] }, { Cookie: cookie })).json(), { error: 'not found' });
    assert.deepStrictEqual(await (await post(`${base}/api/oc/first`, { text: FAKE, settings: {} })).json(), { plain: true });
});

test('status: whether agent chats are set up here (folders + opencode), with the steps when they are not -- the same with or without a passphrase', async (t) => {
    const ready = await serverWith(fakeManager(), gateFile());
    t.after(() => ready.srv.close());
    const a = await (await fetch(`${ready.base}/api/oc/status`)).json();
    assert.strictEqual(a.enabled, true);
    assert.strictEqual(a.hint, null);
    const noGate = await serverWith(fakeManager(), gateFile(false));
    t.after(() => noGate.srv.close());
    assert.deepStrictEqual(await (await fetch(`${noGate.base}/api/oc/status`)).json(), a, 'nothing about the passphrase');
    const noDirs = fakeManager(); noDirs.roots = () => [];
    const off = await serverWith(noDirs, gateFile());
    t.after(() => off.srv.close());
    const b = await (await fetch(`${off.base}/api/oc/status`)).json();
    assert.strictEqual(b.enabled, false);
    assert.match(b.hint.join('\n'), /agentDirs/);
    assert.match(b.hint.join('\n'), /agent-passphrase/);
    assert.match(b.hint.join('\n'), /REMOTE-ACCESS-AND-AGENTS\.md/);
    const noOc = await serverWith(fakeManager(), gateFile(), {}, [{ id: 'opencode', available: false, installed: false }]);
    t.after(() => noOc.srv.close());
    const c = await (await fetch(`${noOc.base}/api/oc/status`)).json();
    assert.strictEqual(c.enabled, false);
    assert.match(c.hint.join('\n'), /opencode/);
});

// 2026-12-04 (Kyle: "when I type the right passphrase, it should give me the response, 'hi admin.' without going to a model, as my way of
// seeing it was accepted"): a match answers greeting "hi admin." from the dashboard itself (the passphrase goes to no model: the manager is
// only asked to open the chat); a miss stays {plain:true}, nothing else.
test('first message: the passphrase is answered "hi admin." by the dashboard (no model asked); a miss is still plain', async (t) => {
    const m = fakeManager();
    const { srv, base } = await serverWith(m, gateFile());
    t.after(() => srv.close());
    const miss = await post(`${base}/api/oc/first`, { text: 'not it', settings: { dir: '/home/u/code/p' } });
    assert.deepStrictEqual(await miss.json(), { plain: true });
    const { json } = await opened(base);
    assert.strictEqual(json.opencode, true);
    assert.strictEqual(json.greeting, 'hi admin.');
    assert.ok(!JSON.stringify(m.calls).includes(FAKE), 'the passphrase is handed to nothing');
});

// 12-04 (Kyle: pictures attached in the chat must reach Claude): the prompt route passes the composer's images on (data:image/ URLs only)
test('prompt with images: the pictures go to the manager; anything not a data:image URL is dropped', async (t) => {
    const m = fakeManager();
    const { srv, base } = await serverWith(m, gateFile());
    t.after(() => srv.close());
    const { cookie } = await opened(base);
    m.calls.length = 0;
    const png = 'data:image/png;base64,iVBORw0KGgo=';
    assert.strictEqual((await post(`${base}/api/oc/chats/${ID}/prompt`, { text: 'what is this', images: [{ dataUrl: png, name: 'a.png' }, { dataUrl: 'https://x/y.png' }, 'junk'] }, { Cookie: cookie })).status, 200);
    assert.deepStrictEqual(m.calls, [['prompt', ID, 'what is this', null, [{ dataUrl: png }]]]);
});

// 2026-12-07: a queued message's Edit and Delete -- the owner's cookie only, a well-formed id only; the manager's 409 ("already
// sent") reaches the page as 409
test('POST /api/oc/chats/:id/queue: edit {id, text}, delete {id, delete: true}; its owner only; 409 once it went in', async (t) => {
    const m = fakeManager();
    m.editQueued = async (id, qid, text) => { m.calls.push(['editQueued', id, qid, text]); if (qid === 'ffffffffffff') { const e = new Error('that message was already sent (or removed): it is no longer queued'); e.status = 409; throw e; } return [{ id: qid, text }]; };
    m.removeQueued = async (id, qid) => { m.calls.push(['removeQueued', id, qid]); return []; };
    const { srv, base } = await serverWith(m, gateFile());
    t.after(() => srv.close());
    const { cookie } = await opened(base);
    const edit = await post(`${base}/api/oc/chats/${ID}/queue`, { id: '0123456789ab', text: 'fixed' }, { Cookie: cookie });
    assert.strictEqual(edit.status, 200);
    assert.deepStrictEqual(await edit.json(), { queued: [{ id: '0123456789ab', text: 'fixed' }] });
    const del = await post(`${base}/api/oc/chats/${ID}/queue`, { id: '0123456789ab', delete: true }, { Cookie: cookie });
    assert.deepStrictEqual(await del.json(), { queued: [] });
    const late = await post(`${base}/api/oc/chats/${ID}/queue`, { id: 'ffffffffffff', text: 'x' }, { Cookie: cookie });
    assert.strictEqual(late.status, 409);
    assert.match((await late.json()).error, /already sent/);
    const bad = await post(`${base}/api/oc/chats/${ID}/queue`, { id: '../../x', text: 'x' }, { Cookie: cookie });
    assert.strictEqual(bad.status, 400);
    const stranger = await post(`${base}/api/oc/chats/${ID}/queue`, { id: '0123456789ab', delete: true });
    assert.strictEqual(stranger.status, 404, 'no cookie: not your chat');
    assert.deepStrictEqual(m.calls.filter((c) => /Queued$/.test(c[0])), [['editQueued', ID, '0123456789ab', 'fixed'], ['removeQueued', ID, '0123456789ab'], ['editQueued', ID, 'ffffffffffff', 'x']]);
});
