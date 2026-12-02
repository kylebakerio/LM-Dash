'use strict';
// The setup wizard's Tailscale step (2026-12-02): remote use with no domain and no open port -- the dashboard is reached
// at http://<this machine's tailnet name>:<port> from the user's other devices on their tailnet, and still asks for the
// dashboard password. Installing Tailscale needs sudo, so the wizard shows the command (INSTALL_COMMAND) for the user to
// run; `tailscale up` prints a login link, passed on as soon as it appears.
const { execFile, spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const INSTALL_COMMAND = 'curl -fsSL https://tailscale.com/install.sh | sh';

function which(env = process.env) {
    for (const d of String(env.PATH || '').split(path.delimiter).concat(['/usr/bin', '/usr/local/bin'])) {
        if (!d) continue;
        const f = path.join(d, 'tailscale');
        try { fs.accessSync(f, fs.constants.X_OK); return f; } catch { /* next */ }
    }
    return null;
}

const runFile = (bin, args) => new Promise((resolve, reject) => execFile(bin, args, { timeout: 15000 }, (err, out) => (err ? reject(err) : resolve(out))));

async function status({ bin = which(), run = runFile } = {}) {
    if (!bin) return { installed: false, running: false, dnsName: null, ip: null };
    let j = {};
    try { j = JSON.parse(await run(bin, ['status', '--json'])); } catch { return { installed: true, running: false, dnsName: null, ip: null }; }
    const self = j.Self || {};
    return { installed: true, running: j.BackendState === 'Running', dnsName: self.DNSName ? String(self.DNSName).replace(/\.$/, '') : null,
        ip: (self.TailscaleIPs || []).find((x) => /^\d+\.\d+\.\d+\.\d+$/.test(x)) || null };
}

function dashboardUrl(s, port) { return s && (s.dnsName || s.ip) ? `http://${s.dnsName || s.ip}:${port}` : null; }

// `tailscale up`: onUrl(link) when it prints its login link. -> {ok} or {ok: false, run: the command to run instead}
function up({ bin = which(), spawnImpl = spawn, onUrl = () => {}, user = os.userInfo().username } = {}) {
    return new Promise((resolve) => {
        if (!bin) { resolve({ ok: false, run: INSTALL_COMMAND }); return; }
        const c = spawnImpl(bin, ['up'], { stdio: ['ignore', 'pipe', 'pipe'] });
        let out = '';
        const seen = new Set();
        const take = (d) => {
            out += String(d);
            for (const m of out.matchAll(/https:\/\/login\.tailscale\.com\/\S+/g)) if (!seen.has(m[0])) { seen.add(m[0]); onUrl(m[0]); }
        };
        c.stdout.on('data', take); c.stderr.on('data', take);
        c.on('error', () => resolve({ ok: false, run: `sudo tailscale up --operator=${user}` }));
        c.on('exit', (code) => {
            if (code === 0) resolve({ ok: true });
            else if (/access denied|sudo|operator|permission/i.test(out)) resolve({ ok: false, run: `sudo tailscale up --operator=${user}` });
            else resolve({ ok: false, run: 'tailscale up', error: out.trim().split('\n').slice(-1)[0] || `exit ${code}` });
        });
    });
}

// After the dashboard restarted on the tailnet: does it answer at its tailnet address, ask for its password there, and
// take it? (GET /api/tunnel: 401 without the password, 200 with it.) Any other answer (421: the Host check refused the
// name; a redirect, never followed; 5xx) comes back as `unexpected`, said as it is. The password is sent, never returned.
async function checkDashboard({ url, password, fetchImpl = globalThis.fetch }) {
    const get = (headers) => fetchImpl(`${url}/api/tunnel`, { headers, redirect: 'manual', signal: AbortSignal.timeout(5000) });
    let a;
    try { a = await get({}); } catch (e) {
        return { reachable: false, why: `no answer at ${url} (${e.message}): restart the dashboard so it listens on the tailnet, then check again` };
    }
    if (a.status !== 401 && a.status !== 200) return { reachable: true, asksPassword: false, passwordWorks: false, unexpected: `${url} answered HTTP ${a.status} (expected 401 without the password)` };
    const b = await get({ Authorization: `Bearer ${password}` });
    const r = { reachable: true, asksPassword: a.status === 401, passwordWorks: b.status === 200 };
    if (b.status !== 200 && b.status !== 401) r.unexpected = `${url} answered HTTP ${b.status} with the password (expected 200)`;
    return r;
}

module.exports = { status, up, which, dashboardUrl, checkDashboard, INSTALL_COMMAND };
