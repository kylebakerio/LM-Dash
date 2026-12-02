'use strict';
// The opencode chat's second gate (Kyle 2026-12-01). The GUI's opencode chats are a shell on this machine reachable
// through the tunnel, so past the tunnel's password one more thing is asked, and asked without saying so: in opencode
// mode a chat's FIRST message must be the owner's passphrase (exactly as chosen; surrounding whitespace is trimmed).
// It matches -> that chat becomes an opencode chat and the message is consumed. It does not -> nothing is said: the chat
// goes on as the plain chat it would have been (lib/ocroutes.js answers { plain: true } and the page sends the message to
// the model as usual).
//
// Only a salted scrypt hash is kept, in a private file outside the repo (default ~/.config/ai-dashboard/
// opencode-gate.json, mode 600; the repo is public). It is set on the machine with tools/oc-passphrase.js, never from
// the browser. The compare is constant time. Checks are rate limited (default 10 per minute, every caller together):
// past the limit every check is "no" until the window passes. Nothing here logs the text it was given.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const PARAMS = { N: 16384, r: 8, p: 1, keylen: 32 };

function defaultFile(home = os.homedir()) { return path.join(home, '.config', 'ai-dashboard', 'opencode-gate.json'); }

function derive(phrase, salt, prm = PARAMS) {
    return crypto.scryptSync(Buffer.from(String(phrase).trim(), 'utf8'), salt, prm.keylen, { N: prm.N, r: prm.r, p: prm.p, maxmem: 64 * 1024 * 1024 });
}

function setPassphrase(file, phrase) {
    const p = String(phrase || '').trim();
    if (p.length < 8) throw new Error('the passphrase must be at least 8 characters');
    const salt = crypto.randomBytes(16);
    const rec = { v: 1, algo: 'scrypt', ...PARAMS, salt: salt.toString('base64'), hash: derive(p, salt).toString('base64'), at: new Date().toISOString() };
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(rec, null, 2), { mode: 0o600 });
    fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, file);
}

function load(file) {
    try {
        const j = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (j.algo !== 'scrypt' || !j.salt || !j.hash) return null;
        return { salt: Buffer.from(j.salt, 'base64'), hash: Buffer.from(j.hash, 'base64'), prm: { N: j.N || PARAMS.N, r: j.r || PARAMS.r, p: j.p || PARAMS.p, keylen: Buffer.from(j.hash, 'base64').length } };
    } catch { return null; }
}

function createGate({ file = defaultFile(), limit = 10, windowMs = 60000, now = Date.now } = {}) {
    let windowStart = 0, used = 0;
    return {
        file,
        configured: () => !!load(file),
        check(text) {
            if (typeof text !== 'string' || !text.trim()) return false;
            const t = now();
            if (t - windowStart > windowMs) { windowStart = t; used = 0; }
            if (used >= limit) return false;
            used += 1;
            const rec = load(file);
            if (!rec) return false;
            let got;
            try { got = derive(text, rec.salt, rec.prm); } catch { return false; }
            const ok = got.length === rec.hash.length && crypto.timingSafeEqual(got, rec.hash);
            if (ok) used = Math.max(0, used - 1);    // the owner's own entry does not count against the limit
            return ok;
        },
    };
}

module.exports = { createGate, setPassphrase, defaultFile, PARAMS };
