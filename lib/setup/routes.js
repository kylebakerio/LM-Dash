'use strict';
// The dashboard's first-run setup page (2026-12-02): GET /setup and /api/setup/*, for THIS MACHINE ONLY -- the steps write
// the dashboard's password, its remote access and its agent settings. localOnly() below refuses anything else; the public
// site never serves this (test/ocpublic.test.js).
const os = require('os');
const fs = require('fs');
const path = require('path');
const W = require('./wizard');
const CF = require('./cloudflare');
const TS = require('./tailscale');

// This machine only. The socket must be loopback -- but the tunnel (cloudflared) and `tailscale serve` connect from
// loopback too, so a request carrying any proxy header (Cloudflare's, Tailscale's, X-Forwarded-*) is refused as well:
// those are added by the proxy, a remote client cannot take them off. And it must be addressed to localhost by name.
const PROXY_HEADERS = ['cf-connecting-ip', 'cf-ray', 'cf-visitor', 'cdn-loop', 'cf-ipcountry', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-real-ip', 'forwarded', 'via', 'tailscale-user-login', 'tailscale-user-name', 'tailscale-funnel-request'];
function localOnly(req) {
    const ra = String((req.socket && req.socket.remoteAddress) || '').replace(/^::ffff:/, '');
    if (ra !== '127.0.0.1' && ra !== '::1') return 'the setup page answers only on this machine (http://127.0.0.1:<port>/setup)';
    for (const h of PROXY_HEADERS) if (req.headers && req.headers[h] != null) return 'the setup page answers only on this machine, not through a tunnel or proxy';
    const host = String((req.headers && req.headers.host) || '').toLowerCase().replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
    if (!['localhost', '127.0.0.1', '::1'].includes(host)) return 'open it as http://127.0.0.1:<port>/setup on this machine';
    return null;
}

const GUIDE = path.join(__dirname, '..', '..', 'docs', 'REMOTE-ACCESS-AND-AGENTS.md');
const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>LM-Dash setup</title><link rel="icon" href="/favicon.svg" type="image/svg+xml"><link rel="stylesheet" href="/ui/setup/setup.css"></head>
<body><main id="setup"><h1>LM-Dash setup</h1><p class="note">Loading...</p></main><script type="module" src="/ui/setup/index.js"></script></body></html>`;

function send(res, status, obj, headers = {}) {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers });
    res.end(JSON.stringify(obj));
}

function createSetupRoutes({ dashDir, home = os.homedir(), env = process.env, port = 3000, parseBody, fetchImpl = globalThis.fetch,
    tailscale = TS, cloudflare = CF, onPasswordSet = async () => ({}), onConfigChanged = async () => {} }) {
    async function body(req) { try { return JSON.parse((await parseBody(req, 64 * 1024)) || '{}') || {}; } catch { return {}; } }

    async function handle(req, res) {
        const url = String(req.url || '').split('?')[0];
        if (url !== '/setup' && url !== '/setup/guide' && !url.startsWith('/api/setup/')) return false;
        const why = localOnly(req);
        if (why) { send(res, 403, { error: why }); return true; }
        try {
            if (url === '/setup' && req.method === 'GET') {
                res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
                res.end(PAGE);
                return true;
            }
            if (url === '/setup/guide' && req.method === 'GET') {   // the guide (Cloudflare by hand is its section 4)
                res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
                res.end(fs.readFileSync(GUIDE, 'utf8'));
                return true;
            }
            if (url === '/api/setup/state' && req.method === 'GET') {
                const ts = await tailscale.status();
                send(res, 200, { ...W.state({ dashDir, home, env }), port, tailscale: { ...ts, url: tailscale.dashboardUrl(ts, port), install: tailscale.INSTALL_COMMAND },
                    // Cloudflare: the guide's steps by hand are the way; the automated setup is EXPERIMENTAL (not yet tested
                    // against a real Cloudflare account; coordinator 2026-12-02) and never the default
                    cloudflare: { guide: 'docs/REMOTE-ACCESS-AND-AGENTS.md', guideUrl: '/setup/guide', experimental: true,
                        tokenUrl: cloudflare.tokenTemplateUrl(), permissions: cloudflare.PERMISSIONS, recorded: !!(cloudflare.readState(home).cloudflare) } });
                return true;
            }
            if (req.method !== 'POST') { send(res, 404, { error: 'not found' }); return true; }
            const b = await body(req);
            if (url === '/api/setup/password') {
                const r = W.setPassword({ dashDir, home, password: b.generate ? null : b.password });
                const headers = await onPasswordSet(req);   // arm the gate now, and log this browser in
                send(res, 200, { ok: true, generated: r.generated }, headers || {});
            } else if (url === '/api/setup/remote') {
                if (b.mode === 'none') W.setRemoteNone({ dashDir, home });
                else if (b.mode === 'tailscale') W.setTailscale({ dashDir, home, dnsName: (await tailscale.status()).dnsName });
                else throw new Error('mode: none or tailscale (Cloudflare has its own step)');
                await onConfigChanged();
                send(res, 200, { ok: true, restart: true });
            } else if (url === '/api/setup/tailscale/up') {
                let first = null;
                const r = await Promise.race([
                    tailscale.up({ onUrl: (u) => { first = first || u; } }),
                    new Promise((resolve) => { const t = setInterval(() => { if (first) { clearInterval(t); resolve({ ok: null, loginUrl: first }); } }, 200); setTimeout(() => { clearInterval(t); resolve({ ok: null, loginUrl: first }); }, 20000); }),
                ]);
                send(res, 200, { ...r, loginUrl: r.loginUrl || first });
            } else if (url === '/api/setup/tailscale/check') {
                // after the restart: does the dashboard answer at its tailnet address and ask for its password there?
                const ts = await tailscale.status();
                const u = tailscale.dashboardUrl(ts, port);
                if (!u) { send(res, 200, { reachable: false, why: 'Tailscale is not up here' }); return true; }
                const r = await tailscale.checkDashboard({ url: u, password: W.readPassword({ dashDir, home }), fetchImpl });
                send(res, 200, { ...r, url: u });
            } else if (url === '/api/setup/cloudflare') {
                const r = await cloudflare.apply({ token: String(b.token || ''), hostname: b.hostname, email: b.email, port, home, fetchImpl, dryRun: !!b.dryRun });
                if (!b.dryRun) { W.setCloudflare({ dashDir, home, result: r }); await onConfigChanged(); }
                send(res, 200, { ok: true, plan: r.plan, hostname: r.hostname, url: `https://${r.hostname}`, dryRun: !!b.dryRun, restart: !b.dryRun });
            } else if (url === '/api/setup/cloudflare/undo') {
                const log = [];
                await cloudflare.undo({ token: String(b.token || ''), home, fetchImpl, log: (l) => log.push(l) });
                W.setRemoteNone({ dashDir, home });
                await onConfigChanged();
                send(res, 200, { ok: true, log, restart: true });
            } else if (url === '/api/setup/agents') {
                W.setAgents({ dashDir, home, agentDirs: b.agentDirs, permissions: b.permissions || 'allow' });
                await onConfigChanged();
                send(res, 200, { ok: true, restart: true });
            } else if (url === '/api/setup/passphrase') {
                const r = W.setPassphrase({ dashDir, home, phrase: b.phrase, again: b.again });
                send(res, 200, { ok: true, warnings: r.warnings });
            } else send(res, 404, { error: 'not found' });
        } catch (e) {
            if (!res.headersSent) send(res, 400, { error: e.message });
        }
        return true;
    }
    return { handle, localOnly };
}

module.exports = { createSetupRoutes, localOnly, PROXY_HEADERS };
