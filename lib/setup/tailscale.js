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

module.exports = { status, up, which, dashboardUrl, INSTALL_COMMAND };
