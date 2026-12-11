'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const CB = require('../lib/chatbotsessions.js');
const R = require('../lib/ocroutes.js');

const DASH = path.resolve(__dirname, '..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'chatbot-'));

test('createChatbotStore stores non-private sessions atomically (mode 600), strips media, rejects private/oc', () => {
    let t = 1000;
    const dir = tmp();
    const store = CB.createChatbotStore({ file: path.join(dir, 'sessions.json'), now: () => ++t, maxSessions: 3 });

    const saved = store.put({
        id: '1700000000001',
        updatedAt: 100,
        messages: [
            { role: 'user', content: 'hi', media: [{ kind: 'image', dataUrl: 'data:image/png;base64,AAA' }], images: ['x'] },
            { role: 'assistant', content: 'hello' },
        ],
    });
    assert.strictEqual(fs.statSync(store.file).mode & 0o777, 0o600);
    assert.strictEqual(saved.messages[0].media, undefined);
    assert.strictEqual(saved.messages[0].images, undefined);
    assert.strictEqual(store.list().length, 1);

    assert.throws(() => store.put({ id: 'priv1', private: true, messages: [{ role: 'user', content: 'secret' }] }), /private/);
    assert.throws(() => store.put({ id: 'oc1', oc: { id: 'a'.repeat(32) }, messages: [] }), /agent/);
    assert.strictEqual(store.get('priv1'), null);

    // Ordering (newest updatedAt first) & maxSessions cap
    store.put({ id: '1700000000002', updatedAt: 50, messages: [{ role: 'user', content: 'older' }] });
    store.put({ id: '1700000000003', updatedAt: 300, messages: [{ role: 'user', content: 'newest' }] });
    store.put({ id: '1700000000004', updatedAt: 200, messages: [{ role: 'user', content: 'middle' }] });
    const list = store.list();
    assert.strictEqual(list.length, 3);
    assert.deepStrictEqual(list.map((s) => s.id), ['1700000000003', '1700000000004', '1700000000001']);

    assert.strictEqual(store.remove('1700000000004'), true);
    assert.strictEqual(store.get('1700000000004'), null);
    assert.strictEqual(store.clear(), true);
    assert.deepStrictEqual(store.list(), []);
});

function parseBody(req) {
    return new Promise((resolve) => {
        let b = '';
        req.on('data', (c) => { b += c; });
        req.on('end', () => resolve(b));
    });
}

test('createChatbotRoutes supports cross-device CRUD, refuses private sessions & cross-origin calls, sets no-store', async () => {
    const dir = tmp();
    const store = CB.createChatbotStore({ file: path.join(dir, 'sessions.json') });
    const routes = CB.createChatbotRoutes({ store, parseBody, crossOrigin: R.crossOrigin });
    const srv = http.createServer(async (req, res) => {
        res.setHeader('Access-Control-Allow-Origin', '*');
        if (await routes.handle(req, res)) return;
        res.writeHead(404); res.end();
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${srv.address().port}`;
    try {
        // Cross-origin blocked
        const xorg = await fetch(`${base}/api/chatbot/sessions`, { headers: { 'Sec-Fetch-Site': 'cross-site' } });
        assert.strictEqual(xorg.status, 403);

        // Save from Device A
        const putRes = await fetch(`${base}/api/chatbot/sessions/sessA`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ updatedAt: 5000, messages: [{ role: 'user', content: 'from desktop' }] }),
        });
        assert.strictEqual(putRes.status, 200);
        assert.strictEqual(putRes.headers.get('cache-control'), 'no-store');
        assert.strictEqual(putRes.headers.get('access-control-allow-origin'), null);

        // Private refused (400) and never stored
        const privRes = await fetch(`${base}/api/chatbot/sessions/sessPriv`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ private: true, messages: [{ role: 'user', content: 'secret' }] }),
        });
        assert.strictEqual(privRes.status, 400);

        // Device B fetches list and gets sessA only
        const listRes = await fetch(`${base}/api/chatbot/sessions`);
        assert.strictEqual(listRes.status, 200);
        const listed = await listRes.json();
        assert.strictEqual(listed.sessions.length, 1);
        assert.strictEqual(listed.sessions[0].id, 'sessA');
        assert.strictEqual(listed.sessions[0].messages[0].content, 'from desktop');

        // Delete one session (e.g. toggled to private)
        const delOne = await fetch(`${base}/api/chatbot/sessions/sessA`, { method: 'DELETE' });
        assert.deepStrictEqual(await delOne.json(), { ok: true });
        assert.deepStrictEqual((await (await fetch(`${base}/api/chatbot/sessions`)).json()).sessions, []);

        // Save then clear all
        await fetch(`${base}/api/chatbot/sessions/sessB`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }),
        });
        await fetch(`${base}/api/chatbot/sessions`, { method: 'DELETE' });
        assert.deepStrictEqual((await (await fetch(`${base}/api/chatbot/sessions`)).json()).sessions, []);
    } finally {
        srv.close();
    }
});

test('dashboard UI wires #chat-private checkbox, server sync, and agent-mode hiding', () => {
    const html = fs.readFileSync(path.join(DASH, 'index.html'), 'utf8');
    const js = fs.readFileSync(path.join(DASH, 'script.js'), 'utf8');
    const srv = fs.readFileSync(path.join(DASH, 'server4.js'), 'utf8');
    assert.match(html, /id="chat-private-chip"[\s\S]*id="chat-private"/);
    assert.match(js, /syncChatbotSessionToServer/);
    assert.match(js, /syncChatbotSessionsFromServer/);
    assert.match(js, /deleteChatbotSessionOnServer/);
    assert.match(js, /privChip\.classList\.toggle\('hidden', isAgentOn\)/);
    assert.match(srv, /\/api\/chatbot\//);
});
