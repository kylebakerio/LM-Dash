'use strict';
// The names this dashboard answers to (lib/hostallow.js, 2026-12-02 security review): a DNS-rebinding page (evil.example
// resolving to 127.0.0.1) reaches the dashboard with its own name in Host, so a request for a name not on the list is
// refused. The list cannot lock Kyle out: localhost and loopback always, every address of this machine's interfaces
// (LAN, tailnet), its hostname (+ .local, + a tailnet *.ts.net), the tunnel's hostname (remoteAccess.url, a running
// quick tunnel's), and dashboard.config.json allowedHosts ("*" turns the check off).
const test = require('node:test');
const assert = require('node:assert');
const H = require('../lib/hostallow.js');

const IFACES = { lo: [{ address: '127.0.0.1' }, { address: '::1' }], eno1: [{ address: '192.168.1.20' }], tailscale0: [{ address: '100.101.102.103' }, { address: 'fd7a:115c:a1e0::1' }] };
function allow(over = {}) {
    return H.createHostAllow({ hostname: () => 'desktop', interfaces: () => IFACES, config: () => ({ remoteAccess: { url: 'https://ai.example.dev' }, ...over }), tunnelUrl: () => over.tunnel || null });
}

test('this machine\'s own names and addresses, any port', () => {
    const a = allow();
    for (const h of ['localhost:3000', '127.0.0.1:3000', '[::1]:3000', 'localhost', '192.168.1.20:3000', '100.101.102.103:3000', '[fd7a:115c:a1e0::1]:3000',
        'desktop:3000', 'desktop.local:3000', 'desktop.tail1234.ts.net', 'ai.example.dev', 'AI.Example.Dev:443', '0.0.0.0:3000']) assert.strictEqual(a.ok(h), true, h);
});

test('another name is refused (a rebinding page), and so is another tailnet machine\'s', () => {
    const a = allow();
    for (const h of ['evil.example', 'evil.example:3000', 'laptop.tail1234.ts.net', '10.0.0.5:3000', 'ai.example.dev.evil.example', 'desktop.evil']) assert.strictEqual(a.ok(h), false, h);
});

test('no Host header (an HTTP/1.0 tool) passes: rebinding needs a browser, which always sends one', () => {
    assert.strictEqual(allow().ok(undefined), true);
    assert.strictEqual(allow().ok(''), true);
});

test('allowedHosts adds names (and "*" turns the check off); a running quick tunnel\'s name is allowed', () => {
    assert.strictEqual(allow({ allowedHosts: ['dash.home.arpa'] }).ok('dash.home.arpa:3000'), true);
    assert.strictEqual(allow({ allowedHosts: ['*'] }).ok('anything.example'), true);
    assert.strictEqual(allow({ tunnel: 'https://abc-def.trycloudflare.com' }).ok('abc-def.trycloudflare.com'), true);
    assert.strictEqual(allow().ok('abc-def.trycloudflare.com'), false);
});

test('allowIps (the tailnet clients the gate lets in) are hosts too', () => {
    assert.strictEqual(allow({ remoteAccess: { url: 'https://ai.example.dev', allowIps: ['100.110.67.55'] } }).ok('100.110.67.55:3000'), true);
});

test('server4.js: every request is checked for its Host, and a state-changing one from another site is refused, before anything else answers', () => {
    const fs = require('fs');
    const path = require('path');
    const src = fs.readFileSync(path.join(__dirname, '..', 'server4.js'), 'utf8');
    const top = src.slice(src.indexOf('const server = http.createServer(async (req, res) => {'));
    const iHost = top.indexOf('hostAllow.ok(req.headers.host)');
    const iCross = top.indexOf('ocRoutesModel.crossOrigin(req)');
    const iOptions = top.indexOf("if (req.method === 'OPTIONS') { res.writeHead(200)");
    const iGate = top.indexOf('if (tunnelGateActive()) {');
    assert.ok(iHost > 0 && iHost < iOptions && iHost < iGate, 'Host first');
    assert.ok(iCross > 0 && iCross < iGate, 'cross-site state changes before the gate and every route');
    assert.match(top.slice(iCross - 200, iCross + 50), /req\.method !== 'GET' && req\.method !== 'HEAD' && req\.method !== 'OPTIONS'/);
});

test('the named tunnel\'s own config: every hostname it routes to this port passes, and its httpHostHeader', () => {
    const yml = `tunnel: x\ningress:\n  - hostname: lab.example.dev\n    service: http://127.0.0.1:3100\n  - hostname: ai2.example.dev\n    service: http://127.0.0.1:3000\n    originRequest:\n      httpHostHeader: dash.internal\n  - hostname: live.example.dev\n    service: http://localhost:3000\n  - service: http_status:404\n`;
    assert.deepStrictEqual(H.tunnelHostnames(yml, 3000).sort(), ['ai2.example.dev', 'dash.internal', 'live.example.dev']);
    const a = H.createHostAllow({ hostname: () => 'desktop', interfaces: () => ({}), config: () => ({}), tunnelHosts: () => H.tunnelHostnames(yml, 3000) });
    assert.strictEqual(a.ok('ai2.example.dev'), true);
    assert.strictEqual(a.ok('lab.example.dev'), false, 'routed to another port: not this server');
});
