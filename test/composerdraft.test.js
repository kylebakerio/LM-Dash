'use strict';
// 2026-12-10 Kyle:
// 1) Draft messages in #user-prompt must persist in localStorage per chat and restore across PWA kills / reloads.
// 2) Owned agent chats must reappear in the left chat bar after reload / PWA kill / restart (using HttpOnly oc_owner
//    cookie via POST /api/oc/chats/status { owned: true }, never storing agent chat metadata in localStorage).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { parseHTML } = require('linkedom');

const CD = require('../ui/shared/composerdraft.js');
const S = require('../lib/ocsessions');
const R = require('../lib/ocroutes');
const { createGate, setPassphrase } = require('../lib/ocgate');

function memStorage({ maxChars = Infinity } = {}) {
    const m = new Map();
    return {
        _map: m,
        getItem: (k) => (m.has(k) ? m.get(k) : null),
        setItem: (k, v) => {
            if (String(v).length > maxChars) { const e = new Error('quota'); e.name = 'QuotaExceededError'; throw e; }
            m.set(k, String(v));
        },
        removeItem: (k) => { m.delete(k); },
    };
}

function fakeAltServe() {
    let n = 0;
    return () => ({
        async start() { return 'ok'; },
        async stop() {},
        killNow() {},
        async createSession() { return { id: `alt-${++n}` }; },
        subscribe() { return () => {}; },
        async messages() { return []; },
        async abort() {},
        async prompt() {},
    });
}

test('index.html loads composerdraft.js before script.js', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const a = html.indexOf('src="./ui/shared/composerdraft.js"');
    const b = html.indexOf('src="./script.js"');
    assert.ok(a > 0 && a < b, 'composerdraft.js must load before script.js');
});

test('ComposerDraft saves on input/pagehide/visibilitychange, restores on reload, isolates per chat scope, and clears on send', () => {
    const storage = memStorage();
    const { window, document } = parseHTML('<!doctype html><html><body><textarea id="user-prompt"></textarea></body></html>');
    const input = document.getElementById('user-prompt');
    let scope = 'new';
    let restored = 0;
    let clock = 1000;
    const ctrl = CD.create({ input, getScope: () => scope, onRestore: () => { restored += 1; }, storage, win: window, doc: document, now: () => ++clock });

    // Type a huge draft in a new chat
    input.value = 'Huge unsent message with\nmultiple lines';
    input.dispatchEvent(new window.Event('input'));
    assert.strictEqual(CD.get('new', storage), 'Huge unsent message with\nmultiple lines');
    assert.strictEqual(CD.has('new', storage), true);

    // Switch to an agent chat: new-chat draft stays saved, box clears for agent chat
    scope = 'oc:cb2b49679ff90b48e6078bfedcc686cd';
    ctrl.switchTo(scope);
    assert.strictEqual(input.value, '');
    assert.strictEqual(CD.get('new', storage), 'Huge unsent message with\nmultiple lines');

    // Type in agent chat and simulate PWA kill (pagehide) without sending
    input.value = 'Agent follow-up draft before tablet kill';
    window.dispatchEvent(new window.Event('pagehide'));
    assert.strictEqual(CD.get('oc:cb2b49679ff90b48e6078bfedcc686cd', storage), 'Agent follow-up draft before tablet kill');
    ctrl.destroy();

    // Simulate brand-new page load after PWA kill: 'new' draft restores immediately
    const { window: w2, document: d2 } = parseHTML('<!doctype html><html><body><textarea id="user-prompt"></textarea></body></html>');
    const input2 = d2.getElementById('user-prompt');
    let restored2 = 0;
    const ctrl2 = CD.create({ input: input2, getScope: () => 'new', onRestore: () => { restored2 += 1; }, storage, win: w2, doc: d2, now: () => ++clock });
    assert.strictEqual(input2.value, 'Huge unsent message with\nmultiple lines');
    assert.strictEqual(restored2, 1);

    // Click the agent chat in the sidebar: its exact draft restores!
    ctrl2.switchTo('oc:cb2b49679ff90b48e6078bfedcc686cd');
    assert.strictEqual(input2.value, 'Agent follow-up draft before tablet kill');
    assert.strictEqual(restored2, 2);

    // Clearing on send removes it from localStorage
    input2.value = '';
    ctrl2.clearCurrent();
    assert.strictEqual(CD.has('oc:cb2b49679ff90b48e6078bfedcc686cd', storage), false);

    // Rebinding a new web chat migrates in-progress text without clobbering input
    ctrl2.switchTo('new');
    input2.value = 'Follow-up typed while streaming';
    ctrl2.rebind('web:1796951000000');
    assert.strictEqual(input2.value, 'Follow-up typed while streaming');
    assert.strictEqual(CD.has('new', storage), false);
    assert.strictEqual(CD.get('web:1796951000000', storage), 'Follow-up typed while streaming');
    ctrl2.destroy();
});

test('ComposerDraft trims oldest scopes cleanly on QuotaExceededError', () => {
    const storage = memStorage({ maxChars: 120 });
    CD.save('oc:a', 'old draft text that is moderately long', storage, () => 100);
    CD.save('oc:b', 'newest draft text kept', storage, () => 200);
    assert.strictEqual(CD.get('oc:b', storage), 'newest draft text kept');
});

test('manager.ownedStatuses and POST /api/oc/chats/status { owned: true } restore owned chats across restarts and hide them without cookie', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-owned-'));
    const dir = path.join(tmp, 'home');
    fs.mkdirSync(dir, { recursive: true });
    const gateFile = path.join(tmp, 'gate.json');
    setPassphrase(gateFile, 'alpha beta gamma delta');
    const gate = createGate({ file: gateFile });
    const parseBody = (req) => new Promise((res) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => res(b)); });

    const startServer = async (mgr) => {
        const routes = R.createRoutes({ manager: mgr, gate, parseBody, target: async () => { throw new Error('none'); } });
        const srv = http.createServer((req, res) => { routes.handle(req, res); });
        await new Promise((res) => srv.listen(0, '127.0.0.1', res));
        return { srv, port: srv.address().port };
    };
    const reqJson = (port, method, p, body, cookie = '') => new Promise((resolve, reject) => {
        const data = body ? JSON.stringify(body) : '';
        const r = http.request({
            host: '127.0.0.1', port, path: p, method,
            headers: { ...(cookie ? { Cookie: cookie } : {}), ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) },
        }, (resp) => {
            let out = ''; resp.on('data', (c) => { out += c; }); resp.on('end', () => resolve({ status: resp.statusCode, headers: resp.headers, body: JSON.parse(out || '{}') }));
        });
        r.on('error', reject);
        if (data) r.write(data);
        r.end();
    });

    let srv1 = null, srv2 = null;
    try {
        const mgr1 = S.createManager({ home: tmp, allowRoots: [tmp], sweepMs: 0, altBackends: { agy: fakeAltServe() } });
        ({ srv: srv1 } = await startServer(mgr1));
        const port1 = srv1.address().port;

        const r1 = await reqJson(port1, 'POST', '/api/oc/first', { text: 'alpha beta gamma delta', settings: { dir, backend: 'agy' } });
        assert.strictEqual(r1.status, 200);
        const cookie1 = (r1.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');
        const cid1 = r1.body.chat.id;

        // Different browser gets its own owner cookie
        const r2 = await reqJson(port1, 'POST', '/api/oc/first', { text: 'alpha beta gamma delta', settings: { dir, backend: 'agy' } });
        const cookie2 = (r2.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');
        const cid2 = r2.body.chat.id;
        assert.notStrictEqual(cid1, cid2);

        // Simulate dashboard restart (fresh manager reading chats.json from disk, empty in-memory chats Map)
        srv1.close(); srv1 = null;
        const mgr2 = S.createManager({ home: tmp, allowRoots: [tmp], sweepMs: 0, altBackends: { agy: fakeAltServe() } });
        ({ srv: srv2 } = await startServer(mgr2));
        const port2 = srv2.address().port;

        // No cookie -> []
        const anon = await reqJson(port2, 'POST', '/api/oc/chats/status', { ids: [], owned: true });
        assert.deepStrictEqual(anon.body.chats, []);

        // Browser 1 -> gets ONLY cid1 even with ids: [] (localStorage never kept agent chats)
        const own1 = await reqJson(port2, 'POST', '/api/oc/chats/status', { ids: [], owned: true }, cookie1);
        assert.deepStrictEqual(own1.body.chats.map((c) => c.id), [cid1]);

        // Browser 2 -> gets ONLY cid2
        const own2 = await reqJson(port2, 'POST', '/api/oc/chats/status', { ids: [], owned: true }, cookie2);
        assert.deepStrictEqual(own2.body.chats.map((c) => c.id), [cid2]);
    } finally {
        if (srv1) srv1.close();
        if (srv2) srv2.close();
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

test('occhat boot restores owned chats into empty sidebar and supports ?oc=<id> direct reconnect', async () => {
    const cid = 'cb2b49679ff90b48e6078bfedcc686cd';
    const { window, document } = parseHTML('<!doctype html><html><body><div id="composer-card"><div id="composer-drawer" hidden><div id="composer-agent-slot"></div></div><textarea id="user-prompt"></textarea><div id="composer-mode-slot"></div><label><select id="chat-thinking"><option value="low" selected>low</option></select></label></div><div id="chat-container"></div><div id="history-list"></div></body></html>');
    Object.defineProperty(window, 'location', { value: { search: `?oc=${cid}`, hash: '#interactive', href: `http://localhost:3000/?oc=${cid}#interactive` }, configurable: true });
    const store = new Map();
    const restored = [];
    const seenBodies = [];
    const openedStreams = [];
    class ES {
        constructor(u) { this.url = u; openedStreams.push(u); }
        close() {}
    }
    globalThis.OcChatModel = require('../ui/occhat/model.js');
    globalThis.ChatLive = require('../ui/shared/chatlive.js');
    globalThis.PageDiet = require('../ui/shared/pagediet.js');
    Object.assign(globalThis, {
        window, document,
        localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, v) },
        requestAnimationFrame: (f) => setTimeout(f, 0),
        EventSource: ES,
        fetch: async (u, o) => {
            const url = String(u);
            if (url === '/api/oc/status') return { ok: true, status: 200, json: async () => ({ enabled: true, hint: null, backends: [{ id: 'agy', name: 'Gemini (agy)', available: true }] }) };
            if (url === '/api/oc/chats/status') {
                const body = JSON.parse(o.body);
                seenBodies.push(body);
                return { ok: true, status: 200, json: async () => ({ chats: [{ id: cid, dir: '/home', title: 'test', backend: 'agy', updatedAt: 1796950220805 }] }) };
            }
            if (url === `/api/oc/chats/${cid}/config`) return { ok: true, status: 200, json: async () => ({ backends: [{ id: 'agy', name: 'Gemini (agy)', available: true }], defaults: {} }) };
            return { ok: true, status: 200, json: async () => ({}) };
        },
    });
    window.ChatHost = {
        isNewChat: () => true,
        isModelLoaded: () => false,
        ocIds: () => [],  // empty because persistChatHistory strips s.oc from localStorage!
        restoreOc: (list) => { restored.push(...list); },
        adoptOc() {}, updateOc() {}, forgetOc() {}, newChat() {}, syncComposer() {}, syncDraft() {},
    };
    await import(`../ui/occhat/index.js?restore=${Math.random()}`);
    await new Promise((r) => setTimeout(r, 40));

    assert.ok(seenBodies.some((b) => b.owned === true && Array.isArray(b.ids) && b.ids.includes(cid)), 'POST /api/oc/chats/status sent owned:true and url ?oc id even when localStorage ocIds was empty');
    assert.strictEqual(window.OcChat.isOcUnlocked({ id: cid }), true, 'returned owned chat is unlocked');
    assert.strictEqual(window.OcChat.isOcUnlocked({ id: 'f'.repeat(32) }), false, 'unowned chat stays locked');
    assert.deepStrictEqual(restored.map((c) => c.id), [cid], 'restored chat pushed to sidebar via ChatHost.restoreOc');
    assert.strictEqual(window.OcChat.activeId(), cid, '?oc=<id> directly opens the reconnected session');
    assert.ok(openedStreams.includes(`/api/oc/chats/${cid}/events`), 'SSE stream opened for reconnected session');
});
