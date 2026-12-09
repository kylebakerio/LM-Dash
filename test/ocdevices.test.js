'use strict';
// Remembered devices (lib/ocdevices.js, 2026-12-09, Kyle approved): after the first-message check passes, the browser gets
// an HttpOnly device cookie and its next first message is a message, not a check -- unless it is the phrase anyway (then it
// is consumed as always). Only a hash is kept; expired or forgotten devices fall back to today's behaviour; nothing logs it.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const G = require('../lib/ocgate.js');
const R = require('../lib/ocroutes.js');
const D = require('../lib/ocdevices.js');

const FAKE = 'open sesame, test only.';
const ID = 'b'.repeat(32);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ocdevices-'));

test('the store keeps only a hash (file mode 600); valid until it expires or is revoked; the list never shows the hash', () => {
    let t = Date.parse('2026-12-09T23:00:00Z');
    const dir = tmp();
    const d = D.createDevices({ file: path.join(dir, 'devices.json'), now: () => t });
    const tok = d.mint('iPad Safari');
    const raw = fs.readFileSync(d.file, 'utf8');
    assert.ok(!raw.includes(tok), 'the token itself is never written');
    assert.strictEqual(fs.statSync(d.file).mode & 0o777, 0o600);
    assert.strictEqual(d.valid(tok).label, 'iPad Safari');
    assert.strictEqual(d.valid('x'.repeat(43)), null);
    assert.deepStrictEqual(Object.keys(d.list()[0]).sort(), ['created', 'expires', 'id', 'label']);
    t += 31 * 24 * 3600 * 1000;
    assert.strictEqual(d.valid(tok), null, 'expired after 30 days');
    t -= 31 * 24 * 3600 * 1000;
    const t2 = d.mint('Android Chrome');
    assert.ok(d.revoke(t2));
    assert.strictEqual(d.valid(t2), null, 'revoked');
    const t3 = d.mint('x');
    assert.ok(d.revokeId(d.list().find((x) => x.label === 'x').id));
    assert.strictEqual(d.valid(t3), null);
    assert.match(D.cookie(tok, true), /^oc_device=[A-Za-z0-9_-]+; HttpOnly; SameSite=Strict; Path=\/api\/oc\/; Max-Age=2592000; Secure$/);
});

function fakeManager() {
    const calls = []; const chats = new Map();
    return {
        calls, chats, roots: () => ['/home/u/code'],
        async open(o) { calls.push(['open']); chats.set(ID, { id: ID, owner: o.owner }); return { id: ID, dir: o.dir, title: 'x', settings: o.settings }; },
        async openPinned(o) { calls.push(['openPinned', o.key]); chats.set(ID, { id: ID, owner: o.owner }); return { id: ID, pinned: o.key }; },
        async load(id) { return chats.get(id) || null; }, get(id) { return chats.get(id) || null; },
        async prompt(id, text) { calls.push(['prompt', id, text]); },
        rebind() {}, statuses: () => [],
    };
}
function parseBody(req) { return new Promise((resolve) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => resolve(b)); }); }
async function server(manager, devices, logs) {
    const gf = path.join(tmp(), 'gate.json'); G.setPassphrase(gf, FAKE);
    const routes = R.createRoutes({ manager, gate: G.createGate({ file: gf, log: (m) => logs.push(m) }), parseBody, backends: () => [{ id: 'opencode', available: true }], target: async () => ({ ctx: 65536, model: '/m/q.gguf', engine: 'llama' }), devices });
    const srv = http.createServer(async (req, res) => { if (await routes.handle(req, res)) return; res.writeHead(404); res.end(); });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    return { srv, base: `http://127.0.0.1:${srv.address().port}` };
}
const post = (u, body, headers = {}) => fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

test('the phrase remembers the browser; its next first message goes to the chat (no greeting, no miss counted); forgotten or expired = as before', async () => {
    let t = Date.now();
    const devices = D.createDevices({ file: path.join(tmp(), 'devices.json'), now: () => t });
    const m = fakeManager(); const logs = [];
    const { srv, base } = await server(m, devices, logs);
    try {
        // no device: a plain message stays plain (today's behaviour)
        assert.deepStrictEqual(await (await post(`${base}/api/oc/first`, { text: 'hello', settings: { pinned: 'lab' } })).json(), { plain: true });
        // the phrase: greeting, owner cookie AND a device cookie (HttpOnly: never readable by page JS)
        const r = await post(`${base}/api/oc/first`, { text: FAKE, settings: { pinned: 'lab' } });
        const j = await r.json();
        assert.strictEqual(j.greeting, 'hi admin.');
        const set = r.headers.getSetCookie();
        const dev = set.find((c) => c.startsWith('oc_device='));
        assert.ok(dev && /HttpOnly/.test(dev) && /SameSite=Strict/.test(dev) && /Path=\/api\/oc\//.test(dev) && /Max-Age=2592000/.test(dev), dev);
        const devCookie = dev.split(';')[0];
        // a reopen: the first message is a message, sent to the chat; many in a row never count as misses
        logs.length = 0;
        for (let i = 0; i < 7; i += 1) {
            const k = await (await post(`${base}/api/oc/first`, { text: `are you there ${i}?`, settings: { pinned: 'lab' } }, { Cookie: devCookie })).json();
            assert.strictEqual(k.opencode, true); assert.strictEqual(k.greeting, undefined, 'no greeting: nothing was entered');
        }
        assert.deepStrictEqual(m.calls.filter((c) => c[0] === 'prompt').map((c) => c[2]).slice(0, 2), ['are you there 0?', 'are you there 1?']);
        assert.ok(!logs.some((l) => /miss/.test(l)), 'no miss counted for a remembered device');
        // the phrase typed anyway on a remembered device: consumed, never sent on
        const again = await (await post(`${base}/api/oc/first`, { text: FAKE, settings: { pinned: 'lab' } }, { Cookie: devCookie })).json();
        assert.strictEqual(again.greeting, 'hi admin.');
        assert.ok(!m.calls.some((c) => c[0] === 'prompt' && c[2] === FAKE), 'the phrase never reaches the chat');
        // nothing logs a token
        assert.ok(!logs.some((l) => l.includes(devCookie.split('=')[1])));
        // forgotten: as before
        const tok2 = devices.mint('x'); const c2 = `oc_device=${tok2}`;
        const fr = await post(`${base}/api/oc/device/forget`, {}, { Cookie: c2 });
        assert.match(fr.headers.getSetCookie().find((c) => c.startsWith('oc_device=')), /Max-Age=0/);
        assert.deepStrictEqual(await (await post(`${base}/api/oc/first`, { text: 'hello', settings: { pinned: 'lab' } }, { Cookie: c2 })).json(), { plain: true });
        // expired: as before
        const tok3 = devices.mint('y');
        t += 31 * 24 * 3600 * 1000;
        assert.deepStrictEqual(await (await post(`${base}/api/oc/first`, { text: 'hello', settings: { pinned: 'lab' } }, { Cookie: `oc_device=${tok3}` })).json(), { plain: true });
    } finally { srv.close(); }
});
