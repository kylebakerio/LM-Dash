'use strict';
// The setup wizard's Tailscale step (lib/setup/tailscale.js): is it installed and up, the command to install it (the user
// runs it: it needs sudo), `tailscale up` with its login link passed on as it appears, and the dashboard's tailnet
// address. Fake tailscale here.
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const { PassThrough } = require('stream');
const T = require('../lib/setup/tailscale.js');

const STATUS = { BackendState: 'Running', Self: { DNSName: 'laptop.tail1234.ts.net.', HostName: 'laptop', TailscaleIPs: ['100.64.0.7', 'fd7a::7'] } };

test('status: running, the machine\'s tailnet name and address; not installed / logged out said plainly', async () => {
    const run = async (bin, args) => { assert.deepStrictEqual(args, ['status', '--json']); return JSON.stringify(STATUS); };
    const s = await T.status({ bin: '/usr/bin/tailscale', run });
    assert.deepStrictEqual(s, { installed: true, running: true, dnsName: 'laptop.tail1234.ts.net', ip: '100.64.0.7' });
    assert.strictEqual(T.dashboardUrl(s, 3000), 'http://laptop.tail1234.ts.net:3000');
    assert.deepStrictEqual(await T.status({ bin: null }), { installed: false, running: false, dnsName: null, ip: null });
    const off = await T.status({ bin: '/x', run: async () => JSON.stringify({ BackendState: 'NeedsLogin', Self: {} }) });
    assert.strictEqual(off.running, false);
    assert.match(T.INSTALL_COMMAND, /^curl -fsSL https:\/\/tailscale\.com\/install\.sh \| sh$/);
});

test('up: the login link is handed on as soon as tailscale prints it; "needs sudo" comes back as the command to run', async () => {
    const spawnImpl = () => {
        const c = new EventEmitter(); c.stdout = new PassThrough(); c.stderr = new PassThrough();
        setTimeout(() => { c.stderr.write('\nTo authenticate, visit:\n\n\thttps://login.tailscale.com/a/abc123def\n\n'); setTimeout(() => c.emit('exit', 0), 10); }, 5);
        return c;
    };
    const urls = [];
    const r = await T.up({ bin: '/x', spawnImpl, onUrl: (u) => urls.push(u) });
    assert.deepStrictEqual(urls, ['https://login.tailscale.com/a/abc123def']);
    assert.strictEqual(r.ok, true);
    const denied = () => {
        const c = new EventEmitter(); c.stdout = new PassThrough(); c.stderr = new PassThrough();
        setTimeout(() => { c.stderr.write('Access denied: checkprefs access denied\nUse \'sudo tailscale up\'\n'); c.emit('exit', 1); }, 5);
        return c;
    };
    const d = await T.up({ bin: '/x', spawnImpl: denied, onUrl: () => {} });
    assert.strictEqual(d.ok, false);
    assert.match(d.run, /^sudo tailscale up --operator=\S+$/);
});

test('check: the dashboard answers on the tailnet address, asks for its password there, and takes it', async () => {
    const PW = 'pw-for-check-123';
    const calls = [];
    const fetchImpl = async (u, o) => { calls.push([u, o.headers.Authorization ? 'with' : 'without']); return { status: o.headers.Authorization === `Bearer ${PW}` ? 200 : 401 }; };
    const r = await T.checkDashboard({ url: 'http://box.tail1.ts.net:3000', password: PW, fetchImpl });
    assert.deepStrictEqual(r, { reachable: true, asksPassword: true, passwordWorks: true });
    assert.deepStrictEqual(calls, [['http://box.tail1.ts.net:3000/api/tunnel', 'without'], ['http://box.tail1.ts.net:3000/api/tunnel', 'with']]);
    const open = await T.checkDashboard({ url: 'http://x:3000', password: PW, fetchImpl: async () => ({ status: 200 }) });
    assert.strictEqual(open.asksPassword, false, 'answering without the password is reported, not passed');
    const down = await T.checkDashboard({ url: 'http://x:3000', password: PW, fetchImpl: async () => { throw new Error('ECONNREFUSED'); } });
    assert.strictEqual(down.reachable, false);
    assert.match(down.why, /restart/);
    assert.ok(!JSON.stringify([r, open, down]).includes(PW));
    // anything but 401-then-200 is said as it is, never as "answers without the password"
    const seen = [];
    const refused = await T.checkDashboard({ url: 'http://x:3000', password: PW, fetchImpl: async (u, o) => { seen.push(o.redirect); return { status: 421 }; } });
    assert.strictEqual(refused.reachable, true);
    assert.match(refused.unexpected, /421/);
    assert.ok(seen.every((m) => m === 'manual'), 'a redirect is not followed');
    const moved = await T.checkDashboard({ url: 'http://x:3000', password: PW, fetchImpl: async () => ({ status: 302 }) });
    assert.match(moved.unexpected, /302/);
});
