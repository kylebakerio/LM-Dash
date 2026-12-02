'use strict';
// The setup wizard's steps (2026-12-02), shared by `lldash-cli setup` (terminal) and the dashboard's first-run page
// (/setup, this machine only): (a) remote access -- none or Tailscale (the path); Cloudflare is advanced: the guide's
// steps by hand, or lib/setup/cloudflare.js, EXPERIMENTAL (not yet tested against a real Cloudflare account);
// (b) the dashboard password -- typed or generated (shown once), kept in a mode-600 file the config names; (c) agent chats
// -- the folders agents may work in (agentDirs), the agent CLIs found, the passphrase, "allow everything" or "ask first".
// Everything goes to the owner's config (dashboard.config.json, merged) and secret files (mode 600); nothing is printed or
// logged by these functions -- a generated password is RETURNED once, for the caller to show once.
const fs = require('fs');
const os = require('os');
const path = require('path');
const F = require('./files');
const G = require('../ocgate');

const tilde = (p, home) => (p && p.startsWith(home + path.sep) ? '~' + p.slice(home.length) : p);
const expand = (p, home) => String(p).replace(/^~(?=\/|$)/, home);
const isFile = (f) => { try { return fs.statSync(f).isFile(); } catch { return false; } };
const isDir = (f) => { try { return fs.statSync(f).isDirectory(); } catch { return false; } };

function which(bin, env = process.env, home = os.homedir()) {
    for (const d of String(env.PATH || '').split(path.delimiter).concat([path.join(home, '.local', 'bin'), path.join(home, '.opencode', 'bin')])) {
        if (!d) continue;
        const f = path.join(d, bin);
        try { fs.accessSync(f, fs.constants.X_OK); return f; } catch { /* next */ }
    }
    return null;
}

function config(dashDir) { return F.readJson(path.join(dashDir, 'dashboard.config.json'), {}); }

function gateFile(dashDir, home) {
    const c = config(dashDir);
    const f = c.opencode && typeof c.opencode.gateFile === 'string' && c.opencode.gateFile.trim();
    return f ? expand(f, home) : G.defaultFile(home);
}

// What is set up (no secret in it).
function state({ dashDir, home = os.homedir(), env = process.env }) {
    const c = config(dashDir);
    const ra = c.remoteAccess || {};
    const pw = ra.passwordFile ? expand(ra.passwordFile, home) : null;
    const st = F.readJson(F.stateFile(home), {});
    const remote = ra.tunnelConfig && ra.autoStart ? 'cloudflare' : (st.remote === 'tailscale' ? 'tailscale' : 'none');
    return {
        passwordSet: !!pw && isFile(pw),
        listenHost: c.listenHost || null,
        remote, url: remote === 'cloudflare' ? ra.url || null : null,
        agentDirs: Array.isArray(c.agentDirs) ? c.agentDirs : [],
        agentPermissions: (c.opencode && c.opencode.permissions) || 'allow',
        passphraseSet: isFile(gateFile(dashDir, home)),
        agents: { opencode: !!which('opencode', env, home), claude: !!which('claude', env, home), agy: !!which('agy', env, home) },
        suggestedAgentDirs: isDir(path.join(home, 'code')) ? ['~/code'] : [],
        cloudflared: !!which('cloudflared', env, home),
    };
}

// (b) The dashboard password. -> { generated: <the password, to show once> | null }
function setPassword({ dashDir, home = os.homedir(), password = null }) {
    const p = password == null ? F.generatePassword() : String(password);
    if (p.trim().length < 8) throw new Error('the dashboard password needs at least 8 characters');
    const file = F.passwordFile(home);
    F.writeSecret(file, p.trim());
    F.updateConfig(dashDir, { remoteAccess: { passwordFile: tilde(file, home) } });
    return { generated: password == null ? p : null };
}

function needPassword(dashDir, home) {
    if (!state({ dashDir, home }).passwordSet) throw new Error('set the dashboard password first: remote access needs it');
}

// (a) Remote access.
function setRemoteNone({ dashDir, home = os.homedir() }) {
    F.updateConfig(dashDir, { listenHost: '127.0.0.1', remoteAccess: { autoStart: null, tunnelConfig: null, url: null } });
    const st = F.readJson(F.stateFile(home), {}); delete st.remote;
    if (Object.keys(st).length) F.writeSecret(F.stateFile(home), JSON.stringify(st, null, 2)); else try { fs.rmSync(F.stateFile(home)); } catch { /* none */ }
}
function setTailscale({ dashDir, home = os.homedir(), dnsName = null }) {
    needPassword(dashDir, home);
    // the dashboard then answers on every interface (the tailnet's among them) -- and asks for its password on all of them.
    // Its tailnet name goes into allowedHosts: the Host check (lib/hostallow.js) knows hostname.<tailnet>.ts.net, but
    // Tailscale may name the machine otherwise (renamed, or "-1" for a second machine of the same name).
    const patch = { listenHost: '0.0.0.0', remoteAccess: { autoStart: null, tunnelConfig: null, url: null } };
    const name = String(dnsName || '').trim().toLowerCase().replace(/\.$/, '');
    if (name) {
        const have = Array.isArray(config(dashDir).allowedHosts) ? config(dashDir).allowedHosts : [];
        if (!have.map((h) => String(h).toLowerCase()).includes(name)) patch.allowedHosts = [...have, name];
    }
    F.updateConfig(dashDir, patch);
    F.writeSecret(F.stateFile(home), JSON.stringify({ ...F.readJson(F.stateFile(home), {}), remote: 'tailscale' }, null, 2));
}
function setCloudflare({ dashDir, home = os.homedir(), result }) {
    needPassword(dashDir, home);
    // cloudflared reaches the dashboard on 127.0.0.1: nothing else needs to listen beyond this machine
    F.updateConfig(dashDir, { listenHost: '127.0.0.1', remoteAccess: { tunnelConfig: tilde(result.configFile, home), url: `https://${result.hostname}`, autoStart: true } });
}

// (c) Agent chats.
function setAgents({ dashDir, home = os.homedir(), agentDirs = [], permissions = 'allow' }) {
    if (!['allow', 'ask'].includes(permissions)) throw new Error('permissions: allow or ask');
    const dirs = (agentDirs || []).map((d) => String(d).trim()).filter(Boolean);
    for (const d of dirs) if (!isDir(expand(d, home))) throw new Error(`${d} is not a folder`);
    F.updateConfig(dashDir, { agentDirs: dirs, opencode: { permissions } });
}
function setPassphrase({ dashDir, home = os.homedir(), phrase, again }) {
    if (!String(phrase || '').trim()) throw new Error('the passphrase is empty');
    if (phrase !== again) throw new Error('the two entries differ');
    G.setPassphrase(gateFile(dashDir, home), phrase);
    return { warnings: G.strengthWarnings(phrase) };
}

// The dashboard password, for the tailnet check only (sent to the dashboard's own address; never returned or logged).
function readPassword({ dashDir, home = os.homedir() }) {
    const ra = config(dashDir).remoteAccess || {};
    try { return fs.readFileSync(ra.passwordFile ? expand(ra.passwordFile, home) : F.passwordFile(home), 'utf8').trim(); } catch { return ''; }
}

module.exports = { state, setPassword, setRemoteNone, setTailscale, setCloudflare, setAgents, setPassphrase, gateFile, readPassword, which };
