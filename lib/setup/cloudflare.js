'use strict';
// The setup wizard's Cloudflare step (2026-12-02, Kyle: "a script that does it with prompts and just have her just
// generate the key and enter it"). With an API token the user makes (tokenTemplateUrl pre-fills its permissions;
// PERMISSIONS is the same list to tick by hand), for a hostname on a domain the user has on Cloudflare:
//
//   1. one-time PIN login (Zero Trust identity provider; reused if there is one)
//   2. an Allow policy for the user's email                      3. the Access app (self-hosted, that hostname)
//   4. a named tunnel (config from this machine)                 5. cloudflared's config + credentials (mode 600)
//   6. the hostname's DNS: a proxied CNAME to the tunnel
//
// Access is in place BEFORE the hostname points anywhere, so it is never public without it. Everything is read first
// and nothing is written if a step cannot be done (no Zero Trust organization yet; a DNS record for the hostname that is
// not this tunnel's; an Access app for it made by someone else). Re-running reuses what it finds (by id from the state
// file, else by name); a dry run lists the plan and writes nothing; undo() deletes only what a run CREATED (the state
// file, ~/.config/ai-dashboard/setup-state.json, mode 600, holds ids only). The token is used for these calls and never
// written, logged or put in an error; the tunnel then runs on its own credentials, and the token can be revoked.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const F = require('./files');

const API = 'https://api.cloudflare.com/client/v4';
const APP_NAME = 'LM-Dash';
const PIN_TYPE = 'onetimepin';

// Cloudflare's template URL for a user API token (developers.cloudflare.com/fundamentals/api/how-to/account-owned-token-
// template/): the token page opens with these permissions ticked; the user picks the zone and creates it.
const PERMISSION_KEYS = [
    { key: 'argotunnel', type: 'edit' }, { key: 'access', type: 'edit' }, { key: 'access_acct', type: 'edit' },
    { key: 'dns', type: 'edit' }, { key: 'zone', type: 'read' }, { key: 'account_settings', type: 'read' },
];
const PERMISSIONS = [
    'Account > Cloudflare Tunnel: Edit',
    'Account > Access: Apps and Policies: Edit',
    'Account > Access: Organizations, Identity Providers, and Groups: Edit',
    'Account > Account Settings: Read',
    'Zone > DNS: Edit (your domain)',
    'Zone > Zone: Read (your domain)',
];
function tokenTemplateUrl(name = 'LM-Dash setup') {
    const q = new URLSearchParams({ permissionGroupKeys: JSON.stringify(PERMISSION_KEYS), accountId: '*', zoneId: 'all', name });
    return `https://dash.cloudflare.com/profile/api-tokens?${q.toString()}`;
}

class CfError extends Error {}

function client(token, fetchImpl = globalThis.fetch) {
    async function call(method, p, body) {
        let res;
        try {
            res = await fetchImpl(API + p, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
        } catch (e) { throw new CfError(`Cloudflare could not be reached (${e.message})`); }
        let j = {};
        try { j = await res.json(); } catch { /* not JSON */ }
        if (!res.ok || j.success === false) {
            const msg = (j.errors || []).map((e) => e.message).filter(Boolean).join('; ') || `HTTP ${res.status}`;
            if (res.status === 401 || res.status === 403) throw new CfError(`the API token was refused for ${method} ${p.split('?')[0]} (${msg}): check its permissions (${PERMISSIONS.join(', ')})`);
            const e = new CfError(`${method} ${p.split('?')[0]}: ${msg}`); e.status = res.status; throw e;
        }
        return j.result;
    }
    return { get: (p) => call('GET', p), post: (p, b) => call('POST', p, b), put: (p, b) => call('PUT', p, b), del: (p) => call('DELETE', p) };
}

function readState(home) { return F.readJson(F.stateFile(home), {}); }
function writeState(home, st) {
    if (!st || !Object.keys(st).length) { try { fs.rmSync(F.stateFile(home)); } catch { /* none */ } return; }
    F.writeSecret(F.stateFile(home), JSON.stringify(st, null, 2));
}

const tunnelNameFor = (host) => `lmdash-${String(host).replace(/[^a-z0-9-]+/gi, '-').toLowerCase()}`.slice(0, 60);

function filesFor(home, tunnelId) {
    const dir = path.join(F.privateDir(home), 'cloudflared');
    return { dir, configFile: path.join(dir, 'config.yml'), credentialsFile: path.join(dir, `${tunnelId}.json`) };
}

function configYml({ tunnelId, credentialsFile, hostname, port }) {
    return `# LM-Dash's tunnel (written by the setup wizard). The dashboard starts cloudflared with it (remoteAccess.tunnelConfig).\n`
        + `tunnel: ${tunnelId}\ncredentials-file: ${credentialsFile}\ningress:\n  - hostname: ${hostname}\n    service: http://127.0.0.1:${port}\n  - service: http_status:404\n`;
}

// -> the new state's cloudflare part: {accountId, zoneId, hostname, email, tunnelId, ..., created: {...}, plan}
async function apply({ token, hostname, email, port = 3000, tunnelName = null, home = os.homedir(), fetchImpl, dryRun = false, log = () => {} }) {
    const host = String(hostname || '').trim().toLowerCase();
    if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(host)) throw new CfError(`"${hostname}" is not a hostname (e.g. dash.example.com)`);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(email || ''))) throw new CfError('the email that may sign in is needed');
    const api = client(token, fetchImpl);
    const all = readState(home);
    const prev = all.cloudflare && all.cloudflare.hostname === host ? all.cloudflare : {};
    const created = { idp: false, policy: false, app: false, tunnel: false, dns: false, files: false, ...(prev.created || {}) };
    const plan = [];
    const say = (s) => { plan.push(s); log(s); };

    // ---- read everything first
    const v = await api.get('/user/tokens/verify');
    if (!v || v.status !== 'active') throw new CfError('the API token is not active');
    const zones = await api.get('/zones?per_page=50');
    const zone = (zones || []).filter((z) => host === z.name || host.endsWith(`.${z.name}`)).sort((a, b) => b.name.length - a.name.length)[0];
    if (!zone) throw new CfError(`no domain in this Cloudflare account covers ${host}: the domain must be on Cloudflare (or the token needs Zone: Read for it)`);
    const acc = zone.account.id;
    try { await api.get(`/accounts/${acc}/access/organizations`); } catch (e) {
        if (e.status === 404) throw new CfError('Zero Trust is not set up on this Cloudflare account yet: open https://one.dash.cloudflare.com/ once, pick a team name and the Free plan, then run this again');
        throw e;
    }
    const idps = await api.get(`/accounts/${acc}/access/identity_providers`);
    const pin = (idps || []).find((x) => x.id === prev.idpId) || (idps || []).find((x) => x.type === PIN_TYPE);
    const policyName = `${APP_NAME}: ${email}`;
    const policies = await api.get(`/accounts/${acc}/access/policies`);
    const policy = (policies || []).find((x) => x.id === prev.policyId) || (policies || []).find((x) => x.name === policyName);
    const apps = await api.get(`/accounts/${acc}/access/apps`);
    const app = (apps || []).find((x) => x.domain === host);
    if (app && app.id !== prev.appId && app.name !== APP_NAME) throw new CfError(`an Access app for ${host} exists already ("${app.name}", made elsewhere): use another hostname, or remove that app first`);
    const tName = tunnelName || prev.tunnelName || tunnelNameFor(host);
    const tunnels = await api.get(`/accounts/${acc}/cfd_tunnel?name=${encodeURIComponent(tName)}&is_deleted=false`);
    const tunnel = (tunnels || []).find((x) => x.id === prev.tunnelId) || (tunnels || [])[0] || null;
    const recs = await api.get(`/zones/${zone.id}/dns_records?name=${encodeURIComponent(host)}`);
    const rec = (recs || [])[0] || null;
    if (rec && !(rec.id === prev.dnsId || (tunnel && rec.type === 'CNAME' && rec.content === `${tunnel.id}.cfargotunnel.com`))) {
        throw new CfError(`${host} already has a DNS record (${rec.type} ${rec.content}) that is not this tunnel's: pick another hostname, or remove that record first`);
    }

    // ---- then write, Access first
    const st = { accountId: acc, zoneId: zone.id, hostname: host, email, tunnelName: tName, port, created };
    if (pin) { st.idpId = pin.id; say(`reuse one-time PIN login: ${pin.name || pin.id}`); }
    else { say('create one-time PIN login: email codes for sign-in'); if (!dryRun) { st.idpId = (await api.post(`/accounts/${acc}/access/identity_providers`, { name: 'One-time PIN', type: PIN_TYPE, config: {} })).id; created.idp = true; } }
    if (policy) { st.policyId = policy.id; say(`reuse policy: ${policy.name}`); }
    else { say(`create policy: allow ${email}`); if (!dryRun) { st.policyId = (await api.post(`/accounts/${acc}/access/policies`, { name: policyName, decision: 'allow', include: [{ email: { email } }], exclude: [], require: [] })).id; created.policy = true; } }
    if (app) { st.appId = app.id; say(`reuse Access app: ${app.name} (${host})`); }
    else {
        say(`create Access app: ${APP_NAME} on ${host}, one-time PIN, the policy above`);
        if (!dryRun) {
            st.appId = (await api.post(`/accounts/${acc}/access/apps`, { name: APP_NAME, domain: host, type: 'self_hosted', session_duration: '24h',
                allowed_idps: [st.idpId], auto_redirect_to_identity: true, policies: [{ id: st.policyId, precedence: 1 }] })).id;
            created.app = true;
        }
    }
    let secret = null;
    if (tunnel) { st.tunnelId = tunnel.id; say(`reuse tunnel: ${tName}`); }
    else {
        say(`create tunnel: ${tName}`);
        if (!dryRun) {
            secret = crypto.randomBytes(32).toString('base64');
            st.tunnelId = (await api.post(`/accounts/${acc}/cfd_tunnel`, { name: tName, tunnel_secret: secret, config_src: 'local' })).id;
            created.tunnel = true;
        }
    }
    const files = filesFor(home, st.tunnelId || 'new');
    Object.assign(st, { configFile: files.configFile, credentialsFile: files.credentialsFile });
    say(`write cloudflared config: ${files.configFile} (+ its credentials, mode 600)`);
    if (!dryRun) {
        if (!fs.existsSync(files.credentialsFile)) {
            if (!secret) {   // a reused tunnel: its secret from its token (GET .../token: base64 JSON {a, t, s})
                const t = await api.get(`/accounts/${acc}/cfd_tunnel/${st.tunnelId}/token`);
                secret = JSON.parse(Buffer.from(String(t), 'base64').toString('utf8')).s;
            }
            F.writeSecret(files.credentialsFile, JSON.stringify({ AccountTag: acc, TunnelSecret: secret, TunnelID: st.tunnelId }));
            created.files = true;
        }
        F.writeSecret(files.configFile, configYml({ tunnelId: st.tunnelId, credentialsFile: files.credentialsFile, hostname: host, port }));
    }
    if (rec) { st.dnsId = rec.id; say(`reuse DNS: ${host} -> the tunnel`); }
    else { say(`create DNS: ${host} CNAME to the tunnel (proxied)`); if (!dryRun) { st.dnsId = (await api.post(`/zones/${zone.id}/dns_records`, { type: 'CNAME', name: host, content: `${st.tunnelId}.cfargotunnel.com`, proxied: true, comment: 'LM-Dash tunnel (setup wizard)' })).id; created.dns = true; } }
    secret = null;
    if (dryRun) return { ...st, plan, dryRun: true };
    writeState(home, { ...all, cloudflare: st });
    return { ...st, plan };
}

// Delete what apply() created, newest first (DNS before the tunnel, so the hostname stops pointing at it first).
async function undo({ token, home = os.homedir(), fetchImpl, log = () => {} }) {
    const all = readState(home);
    const st = all.cloudflare;
    if (!st) { log('nothing to undo: no Cloudflare setup recorded on this machine'); return false; }
    const api = client(token, fetchImpl);
    const c = st.created || {};
    const gone = async (what, fn) => { try { await fn(); log(`deleted ${what}`); } catch (e) { if (e.status === 404) log(`${what}: already gone`); else throw e; } };
    if (c.dns && st.dnsId) await gone('the DNS record', () => api.del(`/zones/${st.zoneId}/dns_records/${st.dnsId}`));
    if (c.tunnel && st.tunnelId) {
        await gone('the tunnel\'s connections', () => api.del(`/accounts/${st.accountId}/cfd_tunnel/${st.tunnelId}/connections`));
        await gone('the tunnel', () => api.del(`/accounts/${st.accountId}/cfd_tunnel/${st.tunnelId}`));
    }
    if (c.app && st.appId) await gone('the Access app', () => api.del(`/accounts/${st.accountId}/access/apps/${st.appId}`));
    if (c.policy && st.policyId) await gone('the Access policy', () => api.del(`/accounts/${st.accountId}/access/policies/${st.policyId}`));
    if (c.idp && st.idpId) await gone('the one-time PIN login', () => api.del(`/accounts/${st.accountId}/access/identity_providers/${st.idpId}`));
    for (const f of [st.configFile, st.credentialsFile]) if (f) { try { fs.rmSync(f); log(`removed ${f}`); } catch { /* gone */ } }
    const rest = { ...all };
    delete rest.cloudflare;
    writeState(home, rest);
    return true;
}

module.exports = { apply, undo, tokenTemplateUrl, PERMISSIONS, PERMISSION_KEYS, CfError, configYml, tunnelNameFor, readState };
