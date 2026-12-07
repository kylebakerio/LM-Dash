'use strict';
// Zero-dependency Web Push (RFC 8291 aes128gcm + RFC 8292 VAPID ES256) using Node 20's built-in crypto + fetch.
// Stores the VAPID keypair and browser subscriptions in a 0600 JSON file outside the repo.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

function b64uEncode(buf) {
    return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function b64uDecode(str) {
    const s = String(str || '').replace(/-/g, '+').replace(/_/g, '/');
    const pad = s.length % 4 === 0 ? '' : '='.repeat(4 - (s.length % 4));
    return Buffer.from(s + pad, 'base64');
}

function defaultFile(home = os.homedir()) {
    return path.join(home, '.config', 'ai-dashboard', 'webpush.json');
}

function generateVapidKeys() {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const jwk = publicKey.export({ format: 'jwk' });
    const rawPub = Buffer.concat([Buffer.from([0x04]), b64uDecode(jwk.x), b64uDecode(jwk.y)]);
    const privPem = privateKey.export({ format: 'pem', type: 'pkcs8' });
    return { publicKey: b64uEncode(rawPub), privateKeyPem: privPem };
}

function vapidAuthHeader({ endpoint, subject, publicKey, privateKeyPem, nowSec = Math.floor(Date.now() / 1000), ttlSec = 12 * 3600 }) {
    const aud = new URL(endpoint).origin;
    const header = b64uEncode(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
    const claims = b64uEncode(JSON.stringify({ aud, exp: nowSec + ttlSec, sub: subject }));
    const signingInput = `${header}.${claims}`;
    const sig = crypto.createSign('SHA256').update(signingInput).sign({ key: privateKeyPem, dsaEncoding: 'ieee-p1363' });
    return `vapid t=${signingInput}.${b64uEncode(sig)}, k=${publicKey}`;
}

/** RFC 8291 aes128gcm payload encryption. Returns Buffer body ready for Content-Encoding: aes128gcm. */
function encryptPayload(payloadStr, { p256dh, auth }, { salt, ecdh } = {}) {
    const uaPublic = b64uDecode(p256dh);
    const authSecret = b64uDecode(auth);
    if (uaPublic.length !== 65 || uaPublic[0] !== 0x04) throw new Error('invalid p256dh key');
    if (authSecret.length !== 16) throw new Error('invalid auth secret');

    const localEcdh = ecdh || crypto.createECDH('prime256v1');
    if (!ecdh) localEcdh.generateKeys();
    const asPublic = localEcdh.getPublicKey(); // 65-byte uncompressed point
    const sharedSecret = localEcdh.computeSecret(uaPublic);
    const saltBuf = salt || crypto.randomBytes(16);

    const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'utf8'), uaPublic, asPublic]);
    const ikm = Buffer.from(crypto.hkdfSync('sha256', sharedSecret, authSecret, keyInfo, 32));
    const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, saltBuf, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), 16));
    const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, saltBuf, Buffer.from('Content-Encoding: nonce\0', 'utf8'), 12));

    const plain = Buffer.concat([Buffer.from(String(payloadStr), 'utf8'), Buffer.from([0x02])]);
    const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
    const encrypted = Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);

    const header = Buffer.alloc(16 + 4 + 1 + 65);
    saltBuf.copy(header, 0);
    header.writeUInt32BE(4096, 16);
    header.writeUInt8(asPublic.length, 20);
    asPublic.copy(header, 21);
    return Buffer.concat([header, encrypted]);
}

function validSubscription(sub) {
    if (!sub || typeof sub !== 'object') return false;
    if (typeof sub.endpoint !== 'string' || !/^https:\/\/.+/.test(sub.endpoint)) return false;
    if (!sub.keys || typeof sub.keys.p256dh !== 'string' || typeof sub.keys.auth !== 'string') return false;
    try {
        const pub = b64uDecode(sub.keys.p256dh);
        const auth = b64uDecode(sub.keys.auth);
        return pub.length === 65 && pub[0] === 0x04 && auth.length === 16;
    } catch { return false; }
}

function writePrivateJson(file, obj) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), { mode: 0o600 });
    fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, file);
}

function createStore({ file = defaultFile(), subject = 'https://ai.kylebaker.io', fetchImpl = globalThis.fetch, log = () => {} } = {}) {
    let data = null;

    function load() {
        if (data) return data;
        try {
            const j = JSON.parse(fs.readFileSync(file, 'utf8'));
            if (j && j.vapid && j.vapid.publicKey && j.vapid.privateKeyPem) {
                data = { vapid: j.vapid, subscriptions: Array.isArray(j.subscriptions) ? j.subscriptions : [] };
                return data;
            }
        } catch { /* first run */ }
        data = { vapid: generateVapidKeys(), subscriptions: [] };
        try { writePrivateJson(file, data); } catch (err) { log(`[push] save init: ${err.message}`); }
        return data;
    }

    function save() {
        if (!data) return;
        writePrivateJson(file, data);
    }

    function publicKey() {
        return load().vapid.publicKey;
    }

    function count() {
        return load().subscriptions.length;
    }

    function subscribe(sub, { label = null } = {}) {
        if (!validSubscription(sub)) throw new Error('invalid push subscription');
        const st = load();
        const rec = {
            endpoint: sub.endpoint,
            keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth },
            label: label ? String(label).slice(0, 120) : null,
            addedAt: new Date().toISOString(),
        };
        const idx = st.subscriptions.findIndex((s) => s.endpoint === rec.endpoint);
        if (idx >= 0) st.subscriptions[idx] = rec;
        else st.subscriptions.push(rec);
        save();
        return { ok: true, count: st.subscriptions.length };
    }

    function unsubscribe(endpoint) {
        const st = load();
        const before = st.subscriptions.length;
        st.subscriptions = st.subscriptions.filter((s) => s.endpoint !== endpoint);
        if (st.subscriptions.length !== before) save();
        return { ok: true, removed: before - st.subscriptions.length, count: st.subscriptions.length };
    }

    async function sendOne(sub, payload, { ttl = 86400, urgency = 'normal' } = {}) {
        const st = load();
        const json = JSON.stringify(payload);
        const body = encryptPayload(json, sub.keys);
        const auth = vapidAuthHeader({ endpoint: sub.endpoint, subject, publicKey: st.vapid.publicKey, privateKeyPem: st.vapid.privateKeyPem });
        const urg = ['very-low', 'low', 'normal', 'high'].includes(urgency) ? urgency : 'normal';
        const resp = await fetchImpl(sub.endpoint, {
            method: 'POST',
            headers: {
                Authorization: auth,
                TTL: String(Math.max(60, Math.min(2419200, Number(ttl) || 86400))),
                'Content-Encoding': 'aes128gcm',
                'Content-Type': 'application/octet-stream',
                Urgency: urg,
            },
            body,
            signal: AbortSignal.timeout(15000),
        });
        if (resp.status >= 200 && resp.status < 300) return { ok: true, status: resp.status };
        const txt = await resp.text().catch(() => '');
        return { ok: false, status: resp.status, gone: resp.status === 404 || resp.status === 410, error: `HTTP ${resp.status}${txt ? `: ${txt.slice(0, 160)}` : ''}` };
    }

    async function sendAll({ title = 'LL-Dash', body = '', url = '/#chat', tag = 'lldash-lab', urgency = 'normal', requireInteraction = false } = {}) {
        const st = load();
        if (!st.subscriptions.length) return { ok: true, sent: 0, failed: 0, removed: 0, total: 0, errors: [] };
        const payload = {
            title: String(title || 'LL-Dash').slice(0, 160),
            body: String(body || '').slice(0, 1000),
            url: String(url || '/#chat').slice(0, 300),
            tag: String(tag || 'lldash-lab').slice(0, 80),
            urgency: String(urgency || 'normal'),
            requireInteraction: !!requireInteraction,
            at: new Date().toISOString(),
        };
        const subs = st.subscriptions.slice();
        const results = await Promise.all(subs.map(async (sub) => {
            try { return { sub, ...(await sendOne(sub, payload, { urgency })) }; }
            catch (err) { return { sub, ok: false, gone: false, error: err.message }; }
        }));
        let sent = 0, failed = 0, removed = 0;
        const errors = [];
        const goneEndpoints = new Set();
        for (const r of results) {
            if (r.ok) sent += 1;
            else {
                failed += 1;
                errors.push(r.error);
                if (r.gone) goneEndpoints.add(r.sub.endpoint);
            }
        }
        if (goneEndpoints.size) {
            const before = st.subscriptions.length;
            st.subscriptions = st.subscriptions.filter((s) => !goneEndpoints.has(s.endpoint));
            removed = before - st.subscriptions.length;
            if (removed) save();
        }
        return { ok: sent > 0 || failed === 0, sent, failed, removed, total: subs.length, errors };
    }

    return { publicKey, count, subscribe, unsubscribe, sendAll, file };
}

module.exports = { createStore, generateVapidKeys, vapidAuthHeader, encryptPayload, validSubscription, b64uEncode, b64uDecode, defaultFile };
