'use strict';
// REMEMBERED DEVICES (2026-12-09, Kyle approved: keep agent / Lab chats unlocked on a trusted device instead of asking on
// every reopen). After a successful first-message check the browser gets a device cookie (oc_device: 32 random bytes,
// HttpOnly, SameSite=Strict, Secure over https, Path=/api/oc/, 30 days). This file keeps only its sha256, with when it was
// made, when it ends and a short label (the browser), in a private file (mode 600) beside the gate's. A valid cookie only
// skips the re-entry: it never reveals or replaces the phrase, and the check itself is unchanged. Revocable one by one
// ("Forget this device" in the chat's settings menu; tools/oc-devices.js list / revoke <id> / revoke-all). Nothing here
// logs a token.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const COOKIE = 'oc_device';
const TTL_MS = 30 * 24 * 60 * 60 * 1000;

function defaultFile(home = os.homedir()) { return path.join(home, '.config', 'ai-dashboard', 'opencode-devices.json'); }
const hashOf = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');

function createDevices({ file = null, home = os.homedir(), now = Date.now, ttlMs = TTL_MS } = {}) {
    const f = file ? String(file).replace(/^~(?=\/|$)/, home) : defaultFile(home);
    const read = () => { try { const j = JSON.parse(fs.readFileSync(f, 'utf8')); return Array.isArray(j.devices) ? j.devices : []; } catch { return []; } };
    const write = (list) => {
        fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
        const tmp = `${f}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, `${JSON.stringify({ devices: list }, null, 1)}\n`, { mode: 0o600 });
        fs.renameSync(tmp, f);
        try { fs.chmodSync(f, 0o600); } catch { /* best effort */ }
    };
    const live = (list) => list.filter((d) => d && d.hash && Date.parse(d.expires) > now());
    // a new device token -> the token (only its hash is kept)
    function mint(label = '') {
        const token = crypto.randomBytes(32).toString('base64url');
        const t = now();
        const list = live(read());
        list.push({ id: crypto.randomBytes(4).toString('hex'), hash: hashOf(token), created: new Date(t).toISOString(), expires: new Date(t + ttlMs).toISOString(), label: String(label || '').slice(0, 80) });
        write(list.slice(-50));
        return token;
    }
    // the record of a valid (known, unexpired) token, or null
    function valid(token) {
        if (!token || !/^[A-Za-z0-9_-]{20,128}$/.test(token)) return null;
        const h = Buffer.from(hashOf(token));
        for (const d of live(read())) {
            const b = Buffer.from(String(d.hash));
            if (b.length === h.length && crypto.timingSafeEqual(b, h)) return { id: d.id, created: d.created, expires: d.expires, label: d.label };
        }
        return null;
    }
    function revoke(token) {
        if (!token) return false;
        const h = hashOf(token);
        const list = read();
        const keep = list.filter((d) => d.hash !== h);
        if (keep.length !== list.length) { write(keep); return true; }
        return false;
    }
    function revokeId(id) { const list = read(); const keep = list.filter((d) => d.id !== id); if (keep.length !== list.length) { write(keep); return true; } return false; }
    function revokeAll() { write([]); return true; }
    const list = () => live(read()).map((d) => ({ id: d.id, created: d.created, expires: d.expires, label: d.label }));
    return { mint, valid, revoke, revokeId, revokeAll, list, file: f };
}

function cookieValue(req) {
    const m = new RegExp(`(?:^|;\\s*)${COOKIE}=([A-Za-z0-9_-]{20,128})`).exec(String((req.headers && req.headers.cookie) || ''));
    return m ? m[1] : null;
}
function cookie(token, secure, maxAgeS = Math.floor(TTL_MS / 1000)) {
    return `${COOKIE}=${token || ''}; HttpOnly; SameSite=Strict; Path=/api/oc/; Max-Age=${token ? maxAgeS : 0}${secure ? '; Secure' : ''}`;
}

module.exports = { createDevices, cookieValue, cookie, defaultFile, COOKIE, TTL_MS };
