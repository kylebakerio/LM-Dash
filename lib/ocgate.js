'use strict';
// The opencode chat's second gate (Kyle 2026-12-01; hardened 2026-12-02 after a security review). The GUI's opencode
// chats are a shell on this machine reachable through the tunnel, so past the tunnel's password one more thing is asked,
// and asked without saying so: in opencode mode a chat's FIRST message must be the owner's passphrase (exactly as
// chosen; surrounding whitespace is trimmed). It matches -> that chat becomes an opencode chat and the message is
// consumed. It does not -> nothing is said: the chat goes on as the plain chat it would have been.
//
// Only a salted scrypt hash is kept, in a private file outside the repo (default ~/.config/ai-dashboard/
// opencode-gate.json, mode 600; the repo is public), set on the machine with tools/oc-passphrase.js, never from the
// browser. The compare is constant time. Nothing here logs the text it was given -- only counts.
//
// attempt(text, client) -> {result}:
//   'match'  the phrase                      'miss'  anything else, AND no gate file (after the same scrypt work, so a
//                                                    miss and an unset gate look the same from outside)
//   'later'  this client (or everyone) is waiting out misses; NOT checked, and never answered as a miss: a miss sends
//            the message on to the model as a plain chat, and this may be the owner's right phrase. {retryAfterMs}
//   'busy'   too many checks queued (the route answers 503)
// Misses escalate per client: from the 5th a wait of 2 min after each, from the 10th 30 min, from the 20th 6 h; a match
// clears the client's count. Globally, past `globalLimit` misses in an hour, everyone waits 10 min after the last one.
// Checks run one at a time; at most `maxQueue` wait.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const PARAMS = { N: 16384, r: 8, p: 1, keylen: 32 };
const DUMMY_SALT = Buffer.alloc(16, 7);
const MIN = 60 * 1000;
const STEPS = [[20, 6 * 60 * MIN], [10, 30 * MIN], [5, 2 * MIN]];

function defaultFile(home = os.homedir()) { return path.join(home, '.config', 'ai-dashboard', 'opencode-gate.json'); }

function derive(phrase, salt, prm = PARAMS) {
    return crypto.scryptSync(Buffer.from(String(phrase).trim(), 'utf8'), salt, prm.keylen, { N: prm.N, r: prm.r, p: prm.p, maxmem: 64 * 1024 * 1024 });
}

// Warnings for a weak phrase (tools/oc-passphrase.js prints them; nothing is refused but an empty one: the owner chooses).
function strengthWarnings(phrase) {
    const p = String(phrase || '').trim();
    const out = [];
    if (p.length < 16) out.push(`it is short (${p.length} characters): 16 or more resists guessing much longer`);
    if (new Set(p.toLowerCase()).size < 10) out.push('it uses few different characters');
    if (p.split(/\s+/).filter(Boolean).length < 4 && !/[^a-z\s.,'!?]/i.test(p)) out.push('it is a few plain words: a guesser tries phrases like it first');
    return out;
}

function setPassphrase(file, phrase) {
    const p = String(phrase || '').trim();
    if (!p) throw new Error('the passphrase is empty');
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

function createGate({ file: fileIn = null, home = os.homedir(), now = Date.now, log = () => {}, globalLimit = 30, maxQueue = 16, derive: deriveImpl = derive } = {}) {
    // dashboard.config.json may name it "~/..." (as the wizard writes paths)
    const file = fileIn ? String(fileIn).replace(/^~(?=\/|$)/, home) : defaultFile(home);
    const clients = new Map();   // client -> { misses, lastMissAt }
    let globalMisses = [];
    let chain = Promise.resolve();
    let queued = 0;

    function waitFor(client, t) {
        const c = clients.get(client);
        let until = 0;
        if (c) for (const [n, ms] of STEPS) if (c.misses >= n) { until = c.lastMissAt + ms; break; }
        globalMisses = globalMisses.filter((x) => t - x < 60 * MIN);
        if (globalMisses.length >= globalLimit) until = Math.max(until, globalMisses[globalMisses.length - 1] + 10 * MIN);
        return Math.max(0, until - t);
    }

    async function check(text, client) {
        const t = now();
        const wait = waitFor(client, t);
        if (wait > 0) return { result: 'later', retryAfterMs: wait };
        const rec = load(file);
        const phrase = typeof text === 'string' ? text : '';
        let ok = false;
        try {
            const got = await deriveImpl(phrase || ' ', rec ? rec.salt : DUMMY_SALT, rec ? rec.prm : PARAMS);
            ok = !!rec && !!phrase.trim() && got.length === rec.hash.length && crypto.timingSafeEqual(got, rec.hash);
        } catch { ok = false; }
        if (ok) { clients.delete(client); return { result: 'match' }; }
        const c = clients.get(client) || { misses: 0, lastMissAt: 0 };
        c.misses += 1; c.lastMissAt = now();
        clients.set(client, c);
        globalMisses.push(c.lastMissAt);
        const next = waitFor(client, c.lastMissAt);
        log(`[opencode] first-message check: miss #${c.misses} from ${client}${next ? ` (next check in ${Math.ceil(next / 1000)} s)` : ''}; ${globalMisses.length} in the last hour`);
        return { result: 'miss' };
    }

    return {
        file,
        configured: () => !!load(file),
        // A remembered device's first message (lib/ocdevices.js, 2026-12-09): is it the phrase anyway (then it is consumed,
        // never sent on to the agent)? -> true / false. Not a gate attempt: no miss is counted, nothing is logged.
        verify(text) {
            if (queued >= maxQueue) return Promise.resolve(false);
            queued += 1;
            const p = chain.then(async () => {
                const rec = load(file);
                const phrase = typeof text === 'string' ? text : '';
                if (!rec || !phrase.trim()) return false;
                try { const got = await deriveImpl(phrase, rec.salt, rec.prm); return got.length === rec.hash.length && crypto.timingSafeEqual(got, rec.hash); } catch { return false; }
            }).finally(() => { queued -= 1; });
            chain = p.catch(() => null);
            return p;
        },
        attempt(text, client = 'local') {
            if (queued >= maxQueue) return Promise.resolve({ result: 'busy' });
            queued += 1;
            const p = chain.then(() => check(text, String(client))).finally(() => { queued -= 1; });
            chain = p.catch(() => null);
            return p;
        },
    };
}

module.exports = { createGate, setPassphrase, defaultFile, derive, strengthWarnings, PARAMS };
