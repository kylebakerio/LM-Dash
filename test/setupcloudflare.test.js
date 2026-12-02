'use strict';
// The setup wizard's Cloudflare step (lib/setup/cloudflare.js, 2026-12-02): with the user's API token, a named tunnel to
// this dashboard behind Cloudflare Access (One-time PIN to the user's email), its DNS, cloudflared's config and
// credentials (mode 600). Access comes up before DNS, so the hostname is never public without it. Re-running reuses what
// is there; a dry run writes nothing; undo deletes only what it created. A fake Cloudflare API here -- never the real one.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const CF = require('../lib/setup/cloudflare.js');

const TOKEN = 'cf-test-token-0123456789abcdef';

function fakeCloudflare({ org = true, dnsTaken = false } = {}) {
    let n = 0;
    const id = (p) => `${p}${++n}`;
    const db = { zones: [{ id: 'zone1', name: 'example.dev', account: { id: 'acc1' } }], idps: [], policies: [], apps: [], tunnels: [], dns: [] };
    if (dnsTaken) db.dns.push({ id: 'dnsX', type: 'A', name: 'ai.example.dev', content: '203.0.113.5' });
    const calls = [];
    const ok = (result) => ({ ok: true, status: 200, json: async () => ({ success: true, errors: [], result }) });
    const bad = (status, message) => ({ ok: false, status, json: async () => ({ success: false, errors: [{ code: status, message }] }) });
    const fetchImpl = async (url, o = {}) => {
        const u = new URL(url);
        const p = u.pathname.replace('/client/v4', '');
        const m = (o.method || 'GET').toUpperCase();
        const body = o.body ? JSON.parse(o.body) : null;
        calls.push([m, p + u.search, body]);
        if (o.headers.Authorization !== `Bearer ${TOKEN}`) return bad(401, 'Invalid API Token');
        if (p === '/user/tokens/verify') return ok({ status: 'active' });
        if (p === '/zones' && m === 'GET') return ok(db.zones);
        let r;
        if ((r = /^\/accounts\/acc1\/access\/organizations$/.exec(p))) return org ? ok({ name: 'team', auth_domain: 'team.cloudflareaccess.com' }) : bad(404, 'access.api.error.not_found');
        const list = (k, pfx) => {
            if (m === 'GET') return ok(db[k]);
            if (m === 'POST') { const x = { id: id(pfx), ...body }; db[k].push(x); return ok(x); }
            return bad(405, 'method');
        };
        const one = (k, i) => { if (m === 'DELETE') { db[k] = db[k].filter((x) => x.id !== i); return ok({ id: i }); } if (m === 'PUT') { const x = db[k].find((y) => y.id === i); Object.assign(x, body); return ok(x); } return ok(db[k].find((x) => x.id === i)); };
        if (p === '/accounts/acc1/access/identity_providers') return list('idps', 'idp');
        if ((r = /^\/accounts\/acc1\/access\/identity_providers\/(.+)$/.exec(p))) return one('idps', r[1]);
        if (p === '/accounts/acc1/access/policies') return list('policies', 'pol');
        if ((r = /^\/accounts\/acc1\/access\/policies\/(.+)$/.exec(p))) return one('policies', r[1]);
        if (p === '/accounts/acc1/access/apps') return list('apps', 'app');
        if ((r = /^\/accounts\/acc1\/access\/apps\/(.+)$/.exec(p))) return one('apps', r[1]);
        if (p === '/accounts/acc1/cfd_tunnel') {
            if (m === 'GET') return ok(db.tunnels.filter((t) => !u.searchParams.get('name') || t.name === u.searchParams.get('name')));
            return list('tunnels', 'tun');
        }
        if ((r = /^\/accounts\/acc1\/cfd_tunnel\/([^/]+)\/connections$/.exec(p))) return ok(null);
        if ((r = /^\/accounts\/acc1\/cfd_tunnel\/([^/]+)\/token$/.exec(p))) { const t = db.tunnels.find((x) => x.id === r[1]); return ok(Buffer.from(JSON.stringify({ a: 'acc1', t: t.id, s: t.tunnel_secret })).toString('base64')); }
        if ((r = /^\/accounts\/acc1\/cfd_tunnel\/([^/]+)$/.exec(p))) return one('tunnels', r[1]);
        if (p === '/zones/zone1/dns_records') {
            if (m === 'GET') return ok(db.dns.filter((d) => !u.searchParams.get('name') || d.name === u.searchParams.get('name')));
            return list('dns', 'dns');
        }
        if ((r = /^\/zones\/zone1\/dns_records\/(.+)$/.exec(p))) return one('dns', r[1]);
        return bad(404, `no route ${m} ${p}`);
    };
    return { db, calls, fetchImpl, writes: () => calls.filter((c) => c[0] !== 'GET') };
}

function home() { return fs.mkdtempSync(path.join(os.tmpdir(), 'setupcf-')); }
const OPTS = { hostname: 'ai.example.dev', email: 'me@example.dev', port: 3000 };

test('apply: Access (One-time PIN, an Allow policy for the email, the app) BEFORE the tunnel and DNS; files mode 600; state of what it made', async () => {
    const cf = fakeCloudflare(); const h = home(); const log = [];
    const st = await CF.apply({ token: TOKEN, fetchImpl: cf.fetchImpl, home: h, ...OPTS, log: (l) => log.push(l) });
    const posts = cf.writes().map((c) => c[1].replace(/\?.*/, ''));
    assert.deepStrictEqual(posts, ['/accounts/acc1/access/identity_providers', '/accounts/acc1/access/policies', '/accounts/acc1/access/apps', '/accounts/acc1/cfd_tunnel', '/zones/zone1/dns_records']);
    const app = cf.db.apps[0];
    assert.strictEqual(app.domain, 'ai.example.dev'); assert.strictEqual(app.type, 'self_hosted');
    assert.deepStrictEqual(app.allowed_idps, [cf.db.idps[0].id]);
    assert.deepStrictEqual(cf.db.policies[0].include, [{ email: { email: 'me@example.dev' } }]);
    assert.strictEqual(cf.db.policies[0].decision, 'allow');
    assert.strictEqual(cf.db.dns[0].type, 'CNAME'); assert.strictEqual(cf.db.dns[0].content, `${st.tunnelId}.cfargotunnel.com`); assert.strictEqual(cf.db.dns[0].proxied, true);
    const cred = JSON.parse(fs.readFileSync(st.credentialsFile, 'utf8'));
    assert.strictEqual(cred.TunnelID, st.tunnelId); assert.strictEqual(cred.AccountTag, 'acc1');
    for (const f of [st.credentialsFile, st.configFile]) assert.strictEqual(fs.statSync(f).mode & 0o777, 0o600, f);
    const yml = fs.readFileSync(st.configFile, 'utf8');
    assert.match(yml, /hostname: ai\.example\.dev\n\s+service: http:\/\/127\.0\.0\.1:3000/);
    assert.match(yml, /service: http_status:404/);
    assert.deepStrictEqual(Object.keys(st.created).filter((k) => st.created[k]).sort(), ['app', 'dns', 'files', 'idp', 'policy', 'tunnel']);
    const saved = JSON.parse(fs.readFileSync(path.join(h, '.config', 'ai-dashboard', 'setup-state.json'), 'utf8'));
    assert.strictEqual(fs.statSync(path.join(h, '.config', 'ai-dashboard', 'setup-state.json')).mode & 0o777, 0o600);
    const all = JSON.stringify(saved) + log.join('\n');
    assert.ok(!all.includes(TOKEN) && !all.includes(cred.TunnelSecret), 'no token or tunnel secret in the state or the log');
});

test('re-run: everything reused, nothing created twice; the credentials it wrote are kept', async () => {
    const cf = fakeCloudflare(); const h = home();
    const a = await CF.apply({ token: TOKEN, fetchImpl: cf.fetchImpl, home: h, ...OPTS, log: () => {} });
    const before = cf.writes().length;
    const b = await CF.apply({ token: TOKEN, fetchImpl: cf.fetchImpl, home: h, ...OPTS, log: () => {} });
    assert.strictEqual(cf.writes().length, before, 'no write on the second run');
    assert.strictEqual(b.tunnelId, a.tunnelId);
    assert.ok(b.created.tunnel && b.created.app, 'what the first run created is still its to undo');
});

test('a reused tunnel without local credentials gets them from its token (GET .../token)', async () => {
    const cf = fakeCloudflare(); const h1 = home(); const h2 = home();
    const a = await CF.apply({ token: TOKEN, fetchImpl: cf.fetchImpl, home: h1, ...OPTS, log: () => {} });
    const b = await CF.apply({ token: TOKEN, fetchImpl: cf.fetchImpl, home: h2, ...OPTS, log: () => {} });
    assert.strictEqual(b.tunnelId, a.tunnelId);
    assert.ok(cf.calls.some((c) => /\/token$/.test(c[1])));
    assert.strictEqual(JSON.parse(fs.readFileSync(b.credentialsFile, 'utf8')).TunnelSecret, JSON.parse(fs.readFileSync(a.credentialsFile, 'utf8')).TunnelSecret);
});

test('dry run: the plan, no write to Cloudflare and no file', async () => {
    const cf = fakeCloudflare(); const h = home(); const log = [];
    const r = await CF.apply({ token: TOKEN, fetchImpl: cf.fetchImpl, home: h, ...OPTS, dryRun: true, log: (l) => log.push(l) });
    assert.strictEqual(cf.writes().length, 0);
    assert.ok(!fs.existsSync(path.join(h, '.config', 'ai-dashboard')));
    assert.deepStrictEqual(r.plan.map((x) => x.split(':')[0]), ['create one-time PIN login', 'create policy', 'create Access app', 'create tunnel', 'write cloudflared config', 'create DNS']);
});

test('no Zero Trust organization yet: stops before creating anything, and says how to make one', async () => {
    const cf = fakeCloudflare({ org: false });
    await assert.rejects(CF.apply({ token: TOKEN, fetchImpl: cf.fetchImpl, home: home(), ...OPTS, log: () => {} }), /Zero Trust.*one\.dash\.cloudflare\.com/s);
    assert.strictEqual(cf.writes().length, 0);
});

test('the hostname already has another DNS record: refused, nothing clobbered (before anything is created)', async () => {
    const cf = fakeCloudflare({ dnsTaken: true });
    await assert.rejects(CF.apply({ token: TOKEN, fetchImpl: cf.fetchImpl, home: home(), ...OPTS, log: () => {} }), /already has a DNS record/);
    assert.strictEqual(cf.writes().length, 0);
});

test('undo: deletes what it created (DNS, tunnel, app, policy, login) and its files; leaves what it found', async () => {
    const cf = fakeCloudflare(); const h = home();
    cf.db.idps.push({ id: 'idpOld', type: 'onetimepin', name: 'One-time PIN' });   // there before: reused, not deleted
    const st = await CF.apply({ token: TOKEN, fetchImpl: cf.fetchImpl, home: h, ...OPTS, log: () => {} });
    assert.strictEqual(st.created.idp, false);
    await CF.undo({ token: TOKEN, fetchImpl: cf.fetchImpl, home: h, log: () => {} });
    assert.deepStrictEqual([cf.db.dns.length, cf.db.tunnels.length, cf.db.apps.length, cf.db.policies.length], [0, 0, 0, 0]);
    assert.deepStrictEqual(cf.db.idps.map((x) => x.id), ['idpOld']);
    assert.ok(!fs.existsSync(st.credentialsFile) && !fs.existsSync(st.configFile));
    const order = cf.writes().filter((c) => c[0] === 'DELETE').map((c) => c[1].split('/')[3] === 'dns_records' ? 'dns' : c[1].split('/')[3]);
    assert.deepStrictEqual(order.slice(0, 2), ['dns', 'cfd_tunnel'], 'DNS first: the hostname stops pointing at the tunnel before anything else goes');
    assert.ok(!fs.existsSync(path.join(h, '.config', 'ai-dashboard', 'setup-state.json')) || !JSON.parse(fs.readFileSync(path.join(h, '.config', 'ai-dashboard', 'setup-state.json'), 'utf8')).cloudflare);
});

test('a bad token: the error says so and never contains the token', async () => {
    const cf = fakeCloudflare();
    await assert.rejects(CF.apply({ token: 'wrong-token-zzz', fetchImpl: cf.fetchImpl, home: home(), ...OPTS, log: () => {} }), (e) => /token/i.test(e.message) && !e.message.includes('wrong-token-zzz'));
});

test('the token page link pre-fills the permissions (Cloudflare\'s template URL), and the list to tick by hand is given too', () => {
    const u = new URL(CF.tokenTemplateUrl());
    assert.strictEqual(u.origin + u.pathname, 'https://dash.cloudflare.com/profile/api-tokens');
    const keys = JSON.parse(u.searchParams.get('permissionGroupKeys'));
    assert.deepStrictEqual(keys.map((k) => `${k.key}:${k.type}`).sort(), ['access:edit', 'access_acct:edit', 'account_settings:read', 'argotunnel:edit', 'dns:edit', 'zone:read']);
    assert.strictEqual(u.searchParams.get('accountId'), '*');
    assert.strictEqual(u.searchParams.get('zoneId'), 'all');
    assert.ok(CF.PERMISSIONS.some((p) => /Cloudflare Tunnel: Edit/.test(p)) && CF.PERMISSIONS.some((p) => /DNS: Edit/.test(p)));
});
