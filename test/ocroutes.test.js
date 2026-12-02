'use strict';
// The dashboard's opencode chat routes (lib/ocroutes.js, Kyle 2026-12-01). Lab dashboard only; same-origin only (the
// dashboard's other routes answer any origin -- these never do); a chat's first message must be the passphrase, and a
// wrong one is answered exactly like "not an opencode chat" with nothing opened. A fake manager and a real gate file with
// a test-only phrase.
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
    return {
        calls,
        roots: () => ['/home/u/code'],
        async open(o) { calls.push(['open', o]); if (o.dir === '/bad') throw new Error('/bad is not under the allowed directories'); return { id: ID, dir: o.dir, title: 'x', settings: o.settings }; },
        async load(id) { return id === ID ? { id } : null; },
        get(id) { return id === ID ? { id } : null; },
        subscribe(id, fn) { subs.add(fn); fn({ type: 'lldash.snapshot', chat: { id }, state: { messages: [] } }); return () => subs.delete(fn); },
        push(e) { for (const f of subs) f(e); },
        statuses(ids) { return ids.filter((i) => i === ID).map((id) => ({ id, busy: false })); },
        async prompt(id, text, variant) { calls.push(['prompt', id, text, variant]); },
        async abort(id) { calls.push(['abort', id]); },
        async reply(id, r, a) { calls.push(['reply', id, r, a]); },
        async update(id, s) { calls.push(['update', id, s]); return { id, settings: s }; },
        async close(id) { calls.push(['close', id]); return true; },
        async tasks(id) { return { tasks: [{ id: 1, title: 't', status: 'open' }] }; },
    };
}

function parseBody(req) { return new Promise((resolve) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => resolve(b)); }); }

async function serverWith(manager, gateFile) {
    const routes = R.createRoutes({ manager, gate: G.createGate({ file: gateFile }), parseBody, backends: () => [{ id: 'opencode', available: true }, { id: 'claude', available: false }], ownStatus: () => ({ state: 'ready', model: '/m/q.gguf' }), target: async () => ({ ctx: 65536, model: '/m/q.gguf', engine: 'llama', port: 8095 }) });
    const srv = http.createServer(async (req, res) => {
        res.setHeader('Access-Control-Allow-Origin', '*');      // as server4.js does for every response
        if (await routes.handle(req, res)) return;
        res.writeHead(404); res.end('not mine');
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    return { srv, base: `http://127.0.0.1:${srv.address().port}` };
}

function gateFile() { const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ocroutes-')), 'gate.json'); G.setPassphrase(f, FAKE); return f; }
const post = (u, body, headers = {}) => fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

test('first message: the passphrase opens an opencode chat (the message is consumed); anything else is {plain:true} and opens nothing', async (t) => {
    const m = fakeManager();
    const { srv, base } = await serverWith(m, gateFile());
    t.after(() => srv.close());
    const wrong = await post(`${base}/api/oc/first`, { text: 'hello there', settings: { dir: '/home/u/code/p' } });
    assert.strictEqual(wrong.status, 200);
    assert.deepStrictEqual(await wrong.json(), { plain: true });
    assert.strictEqual(m.calls.length, 0);
    const right = await post(`${base}/api/oc/first`, { text: `  ${FAKE} `, settings: { dir: '/home/u/code/p', thinking: 'low' } });
    const j = await right.json();
    assert.strictEqual(j.opencode, true);
    assert.strictEqual(j.chat.id, ID);
    assert.deepStrictEqual(m.calls[0], ['open', { dir: '/home/u/code/p', settings: { thinking: 'low' } }]);
    assert.ok(!JSON.stringify(j).includes('sesame'), 'never echoed');
    const bad = await (await post(`${base}/api/oc/first`, { text: FAKE, settings: { dir: '/bad' } })).json();
    assert.strictEqual(bad.opencode, true);
    assert.match(bad.error, /not under/);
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

test('a chat\'s calls: prompt (with its thinking variant), abort, permission, settings, close; an unknown id is 404', async (t) => {
    const m = fakeManager();
    const { srv, base } = await serverWith(m, gateFile());
    t.after(() => srv.close());
    assert.strictEqual((await post(`${base}/api/oc/chats/${ID}/prompt`, { text: 'do it', variant: 'medium' })).status, 200);
    assert.strictEqual((await post(`${base}/api/oc/chats/${ID}/abort`, {})).status, 200);
    assert.strictEqual((await post(`${base}/api/oc/chats/${ID}/permission`, { requestId: 'per_1', reply: 'once' })).status, 200);
    assert.strictEqual((await post(`${base}/api/oc/chats/${ID}/settings`, { settings: { permissions: 'ask' } })).status, 200);
    assert.strictEqual((await fetch(`${base}/api/oc/chats/${ID}`, { method: 'DELETE' })).status, 200);
    assert.deepStrictEqual(m.calls, [['prompt', ID, 'do it', 'medium'], ['abort', ID], ['reply', ID, 'per_1', 'once'], ['update', ID, { permissions: 'ask' }], ['close', ID]]);
    assert.deepStrictEqual(await (await fetch(`${base}/api/oc/chats/${ID}/tasks`)).json(), { tasks: [{ id: 1, title: 't', status: 'open' }] });
    assert.strictEqual((await post(`${base}/api/oc/chats/${'b'.repeat(32)}/prompt`, { text: 'x' })).status, 404);
    assert.strictEqual((await post(`${base}/api/oc/chats/not-an-id/prompt`, { text: 'x' })).status, 404);
    assert.strictEqual((await post(`${base}/api/oc/nothing`, {})).status, 404);
    const st = await (await post(`${base}/api/oc/chats/status`, { ids: [ID, 'c'.repeat(32)] })).json();
    assert.deepStrictEqual(st.chats.map((c) => c.id), [ID]);
});

test('the event stream: the snapshot first, then the chat\'s events', async (t) => {
    const m = fakeManager();
    const { srv, base } = await serverWith(m, gateFile());
    t.after(() => srv.close());
    const ac = new AbortController();
    const res = await fetch(`${base}/api/oc/chats/${ID}/events`, { signal: ac.signal });
    assert.match(res.headers.get('content-type'), /event-stream/);
    const reader = res.body.getReader();
    let text = '';
    setTimeout(() => m.push({ type: 'session.idle', properties: { sessionID: 's' } }), 30);
    while (!text.includes('session.idle')) { const { value } = await reader.read(); text += new TextDecoder().decode(value); }
    ac.abort();
    const types = text.split('\n').filter((l) => l.startsWith('data:')).map((l) => JSON.parse(l.slice(5)).type);
    assert.deepStrictEqual(types, ['lldash.snapshot', 'session.idle']);
    assert.strictEqual((await fetch(`${base}/api/oc/chats/${'b'.repeat(32)}/events`)).status, 404);
});

test('config: what the GUI settings show -- the lab defaults (yolo), the allowed roots, the model; nothing about the gate', async (t) => {
    const m = fakeManager();
    const { srv, base } = await serverWith(m, gateFile());
    t.after(() => srv.close());
    const j = await (await fetch(`${base}/api/oc/config`)).json();
    assert.strictEqual(j.defaults.permissions, 'allow');
    assert.strictEqual(j.defaults.reserved, 22528);
    assert.deepStrictEqual(j.roots, ['/home/u/code']);
    assert.strictEqual(j.model.ctx, 65536);
    assert.ok(Array.isArray(j.thinkLevels));
    assert.deepStrictEqual(j.backends.map((b) => b.id), ['opencode', 'claude']);
    assert.ok(!/gate|pass/i.test(JSON.stringify(j)));
});
