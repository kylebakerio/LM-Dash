'use strict';
// The first-run setup page's routes (lib/setup/routes.js + lib/setup/wizard.js, 2026-12-02): this machine only --
// loopback socket, no proxy header (the tunnel and `tailscale serve` connect from loopback too), addressed to localhost;
// the password (typed or generated, shown once), remote access, agent chats and the passphrase written to the owner's
// files (mode 600 for secrets); no secret in any answer or log. Fake Cloudflare / Tailscale.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const R = require('../lib/setup/routes.js');

const req = (ra, headers = {}) => ({ socket: { remoteAddress: ra }, headers: { host: '127.0.0.1:3000', ...headers } });

test('localOnly: a loopback socket addressed to localhost, with no proxy header; everything else refused', () => {
    assert.strictEqual(R.localOnly(req('127.0.0.1')), null);
    assert.strictEqual(R.localOnly(req('::1', { host: 'localhost:3000' })), null);
    assert.strictEqual(R.localOnly(req('::ffff:127.0.0.1')), null);
    assert.match(R.localOnly(req('192.168.1.9')), /only on this machine/);
    assert.match(R.localOnly(req('100.64.0.2', { host: 'laptop.tail1234.ts.net:3000' })), /only on this machine/, 'the tailnet');
    for (const h of ['via', 'tailscale-user-login', 'cf-ray', 'forwarded', 'cf-connecting-ip', 'x-real-ip'])
        assert.match(R.localOnly(req('127.0.0.1', { [h]: 'x' })), /not through a tunnel or proxy/, h);
    assert.match(R.localOnly(req('127.0.0.1', { host: 'dash.example.dev' })), /127\.0\.0\.1/, 'the tunnel\'s own Host');
});

function world() {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'setuproutes-'));
    const dashDir = path.join(home, 'dashboard'); fs.mkdirSync(dashDir);
    fs.writeFileSync(path.join(dashDir, 'dashboard.config.json'), JSON.stringify({ llamaServerBuilds: [{ id: 'b', path: '/x/llama-server' }] }));
    fs.mkdirSync(path.join(home, 'code'));
    const calls = { cf: [], ts: [], pw: 0, changed: 0 };
    const cloudflare = {
        tokenTemplateUrl: () => 'https://dash.cloudflare.com/profile/api-tokens?x', PERMISSIONS: ['Zone > DNS: Edit'], readState: () => ({}),
        apply: async (o) => { calls.cf.push({ ...o, token: o.token ? '<given>' : null }); return { hostname: o.hostname, configFile: path.join(home, '.config', 'ai-dashboard', 'cloudflared', 'config.yml'), plan: ['create tunnel: x'] }; },
        undo: async () => true,
    };
    const tailscale = { INSTALL_COMMAND: 'curl -fsSL https://tailscale.com/install.sh | sh', status: async () => ({ installed: true, running: true, dnsName: 'box.tail1.ts.net', ip: '100.64.0.9' }),
        dashboardUrl: (s, p) => `http://${s.dnsName}:${p}`, up: async ({ onUrl }) => { calls.ts.push('up'); onUrl('https://login.tailscale.com/a/xyz'); return { ok: true }; },
        checkDashboard: async ({ url, password }) => { calls.ts.push(['check', url, password]); return { reachable: true, asksPassword: true, passwordWorks: true }; } };
    const parseBody = (r) => new Promise((resolve) => { let b = ''; r.on('data', (c) => { b += c; }); r.on('end', () => resolve(b)); });
    const routes = R.createSetupRoutes({ dashDir, home, env: { PATH: '' }, port: 3000, parseBody, cloudflare, tailscale,
        onPasswordSet: async () => { calls.pw += 1; return { 'Set-Cookie': 'mc_session=s1.test; HttpOnly' }; }, onConfigChanged: async () => { calls.changed += 1; } });
    const srv = http.createServer(async (rq, rs) => { if (!(await routes.handle(rq, rs))) { rs.writeHead(404); rs.end(); } });
    return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ home, dashDir, calls, srv, base: `http://127.0.0.1:${srv.address().port}` })));
}
const post = (u, b, h = {}) => fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json', ...h }, body: JSON.stringify(b) });
const cfg = (w) => JSON.parse(fs.readFileSync(path.join(w.dashDir, 'dashboard.config.json'), 'utf8'));

test('the page and its state on this machine; refused through a proxy', async (t) => {
    const w = await world(); t.after(() => w.srv.close());
    const page = await fetch(`${w.base}/setup`);
    assert.match(await page.text(), /\/ui\/setup\/index\.js/);
    const st = await (await fetch(`${w.base}/api/setup/state`)).json();
    assert.strictEqual(st.passwordSet, false);
    assert.deepStrictEqual(st.suggestedAgentDirs, ['~/code']);
    assert.strictEqual(st.tailscale.url, 'http://box.tail1.ts.net:3000');
    assert.match(st.tailscale.install, /tailscale\.com\/install\.sh/);
    assert.strictEqual((await fetch(`${w.base}/api/setup/state`, { headers: { 'X-Forwarded-For': '203.0.113.1' } })).status, 403);
    assert.strictEqual((await post(`${w.base}/api/setup/password`, { generate: true }, { 'CF-Connecting-IP': '203.0.113.1' })).status, 403);
    assert.strictEqual(fs.existsSync(path.join(w.home, '.config', 'ai-dashboard', 'tunnel-password')), false);
});

test('password: generated (returned once, never again), mode 600, named in the config; the gate armed and this browser logged in', async (t) => {
    const w = await world(); t.after(() => w.srv.close());
    const r = await post(`${w.base}/api/setup/password`, { generate: true });
    const j = await r.json();
    assert.match(j.generated, /^[a-z0-9]{5}(-[a-z0-9]{5}){3}$/);
    assert.match(r.headers.get('set-cookie'), /mc_session=/);
    assert.strictEqual(w.calls.pw, 1);
    const f = path.join(w.home, '.config', 'ai-dashboard', 'tunnel-password');
    assert.strictEqual(fs.readFileSync(f, 'utf8'), j.generated);
    assert.strictEqual(fs.statSync(f).mode & 0o777, 0o600);
    assert.strictEqual(cfg(w).remoteAccess.passwordFile, '~/.config/ai-dashboard/tunnel-password');
    const st = await (await fetch(`${w.base}/api/setup/state`)).text();
    assert.ok(!st.includes(j.generated), 'the state never carries it');
    assert.match((await (await post(`${w.base}/api/setup/password`, { password: 'short' })).json()).error, /8 characters/);
    const typed = await (await post(`${w.base}/api/setup/password`, { password: 'my own password 42' })).json();
    assert.strictEqual(typed.generated, null, 'a typed one is not echoed');
});

test('remote: Tailscale needs the password first, then listens beyond loopback; none goes back to 127.0.0.1', async (t) => {
    const w = await world(); t.after(() => w.srv.close());
    assert.match((await (await post(`${w.base}/api/setup/remote`, { mode: 'tailscale' })).json()).error, /password first/);
    await post(`${w.base}/api/setup/password`, { generate: true });
    assert.strictEqual((await (await post(`${w.base}/api/setup/remote`, { mode: 'tailscale' })).json()).restart, true);
    assert.strictEqual(cfg(w).listenHost, '0.0.0.0');
    const up = await (await post(`${w.base}/api/setup/tailscale/up`, {})).json();
    assert.strictEqual(up.loginUrl, 'https://login.tailscale.com/a/xyz');
    assert.deepStrictEqual(cfg(w).allowedHosts, ['box.tail1.ts.net'], 'its tailnet name passes the Host check even when it differs from the hostname');
    await post(`${w.base}/api/setup/remote`, { mode: 'tailscale' });
    assert.deepStrictEqual(cfg(w).allowedHosts, ['box.tail1.ts.net'], 'once');
    const pw = fs.readFileSync(path.join(w.home, '.config', 'ai-dashboard', 'tunnel-password'), 'utf8');
    const chk = await post(`${w.base}/api/setup/tailscale/check`, {});
    const ct = await chk.text();
    assert.deepStrictEqual(JSON.parse(ct), { reachable: true, asksPassword: true, passwordWorks: true, url: 'http://box.tail1.ts.net:3000' });
    assert.deepStrictEqual(w.calls.ts.at(-1), ['check', 'http://box.tail1.ts.net:3000', pw], 'checked with the password from its file');
    assert.ok(!ct.includes(pw), 'the password never comes back');
    await post(`${w.base}/api/setup/remote`, { mode: 'none' });
    assert.strictEqual(cfg(w).listenHost, '127.0.0.1');
});

test('the state says the Cloudflare automation is experimental, and where the guide is', async (t) => {
    const w = await world(); t.after(() => w.srv.close());
    const st = await (await fetch(`${w.base}/api/setup/state`)).json();
    assert.strictEqual(st.cloudflare.experimental, true);
    assert.match(st.cloudflare.guide, /REMOTE-ACCESS-AND-AGENTS\.md/);
});

test('/setup/guide: the guide itself, as plain text, on this machine only', async (t) => {
    const w = await world(); t.after(() => w.srv.close());
    const r = await fetch(`${w.base}/setup/guide`);
    assert.strictEqual(r.status, 200);
    assert.match(r.headers.get('content-type'), /^text\/plain/);
    assert.match(await r.text(), /## 4\. Advanced, optional: Cloudflare/);
    const far = await fetch(`${w.base}/setup/guide`, { headers: { 'X-Forwarded-For': '203.0.113.9' } });
    assert.strictEqual(far.status, 403);
});

test('Cloudflare: the token goes to the step and nowhere else (not the config, not the answer); the config gets the tunnel', async (t) => {
    const w = await world(); t.after(() => w.srv.close());
    await post(`${w.base}/api/setup/password`, { generate: true });
    const TOKEN = 'cf-token-must-not-leak-123';
    const dry = await (await post(`${w.base}/api/setup/cloudflare`, { token: TOKEN, hostname: 'dash.example.dev', email: 'me@example.dev', dryRun: true })).json();
    assert.deepStrictEqual(dry.plan, ['create tunnel: x']);
    assert.strictEqual(cfg(w).remoteAccess.autoStart, undefined, 'a dry run changes nothing');
    const r = await post(`${w.base}/api/setup/cloudflare`, { token: TOKEN, hostname: 'dash.example.dev', email: 'me@example.dev' });
    const text = await r.text();
    assert.ok(!text.includes(TOKEN));
    assert.strictEqual(w.calls.cf[1].dryRun, false);
    const c = cfg(w);
    assert.deepStrictEqual(c.remoteAccess, { passwordFile: '~/.config/ai-dashboard/tunnel-password', tunnelConfig: '~/.config/ai-dashboard/cloudflared/config.yml', url: 'https://dash.example.dev', autoStart: true });
    assert.strictEqual(c.listenHost, '127.0.0.1');
    assert.ok(!JSON.stringify(c).includes(TOKEN));
});

test('agent chats: folders (must exist), allow or ask; the passphrase twice, hashed, mode 600', async (t) => {
    const w = await world(); t.after(() => w.srv.close());
    assert.match((await (await post(`${w.base}/api/setup/agents`, { agentDirs: ['~/nope'] })).json()).error, /not a folder/);
    await post(`${w.base}/api/setup/agents`, { agentDirs: ['~/code'], permissions: 'ask' });
    assert.deepStrictEqual(cfg(w).agentDirs, ['~/code']);
    assert.strictEqual(cfg(w).opencode.permissions, 'ask');
    assert.match((await (await post(`${w.base}/api/setup/passphrase`, { phrase: 'a b c d', again: 'a b c x' })).json()).error, /differ/);
    const ok = await post(`${w.base}/api/setup/passphrase`, { phrase: 'open sesame, test only.', again: 'open sesame, test only.' });
    assert.ok(!(await ok.text()).includes('sesame'));
    const f = path.join(w.home, '.config', 'ai-dashboard', 'opencode-gate.json');
    assert.strictEqual(fs.statSync(f).mode & 0o777, 0o600);
    assert.ok(!fs.readFileSync(f, 'utf8').includes('sesame'));
    assert.strictEqual((await (await fetch(`${w.base}/api/setup/state`)).json()).passphraseSet, true);
});

test('nothing the steps are given is logged', async (t) => {
    const w = await world(); t.after(() => w.srv.close());
    const seen = [];
    const orig = { log: console.log, error: console.error, warn: console.warn };
    for (const k of Object.keys(orig)) console[k] = (...a) => seen.push(a.join(' '));
    try {
        await post(`${w.base}/api/setup/password`, { password: 'secret-pass-777' });
        await post(`${w.base}/api/setup/cloudflare`, { token: 'tok-secret-888', hostname: 'dash.example.dev', email: 'me@example.dev' });
        await post(`${w.base}/api/setup/passphrase`, { phrase: 'phrase-secret-999', again: 'phrase-secret-999' });
    } finally { Object.assign(console, orig); }
    assert.ok(!seen.join('\n').match(/secret-pass-777|tok-secret-888|phrase-secret-999/));
});
