'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const WP = require('../lib/webpush');

function decryptAes128Gcm(body, uaEcdh, authSecret) {
    const salt = body.subarray(0, 16);
    const rs = body.readUInt32BE(16);
    assert.strictEqual(rs, 4096);
    const idlen = body.readUInt8(20);
    assert.strictEqual(idlen, 65);
    const asPublic = body.subarray(21, 86);
    const cipherAndTag = body.subarray(86);
    const ciphertext = cipherAndTag.subarray(0, cipherAndTag.length - 16);
    const tag = cipherAndTag.subarray(cipherAndTag.length - 16);

    const uaPublic = uaEcdh.getPublicKey();
    const sharedSecret = uaEcdh.computeSecret(asPublic);
    const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'utf8'), uaPublic, asPublic]);
    const ikm = Buffer.from(crypto.hkdfSync('sha256', sharedSecret, authSecret, keyInfo, 32));
    const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), 16));
    const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'utf8'), 12));

    const decipher = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    assert.strictEqual(plain[plain.length - 1], 0x02, 'record delimiter 0x02');
    return plain.subarray(0, plain.length - 1).toString('utf8');
}

test('RFC 8291 aes128gcm payload encrypts and decrypts cleanly with subscriber keys', () => {
    const ua = crypto.createECDH('prime256v1');
    ua.generateKeys();
    const auth = crypto.randomBytes(16);
    const sub = { p256dh: WP.b64uEncode(ua.getPublicKey()), auth: WP.b64uEncode(auth) };
    const msg = JSON.stringify({ title: 'Lab needs attention', body: 'local-rocm1 failed twice', url: '/#chat' });
    const body = WP.encryptPayload(msg, sub);
    assert.strictEqual(decryptAes128Gcm(body, ua, auth), msg);
});

test('RFC 8292 VAPID ES256 JWT verifies with generated public key', () => {
    const keys = WP.generateVapidKeys();
    const header = WP.vapidAuthHeader({
        endpoint: 'https://fcm.googleapis.com/fcm/send/abc123',
        subject: 'https://ai.kylebaker.io',
        publicKey: keys.publicKey,
        privateKeyPem: keys.privateKeyPem,
    });
    const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(header);
    assert.ok(m, 'matches vapid header format');
    assert.strictEqual(m[4], keys.publicKey);
    const claims = JSON.parse(WP.b64uDecode(m[2]).toString('utf8'));
    assert.strictEqual(claims.aud, 'https://fcm.googleapis.com');
    assert.strictEqual(claims.sub, 'https://ai.kylebaker.io');
    const pubRaw = WP.b64uDecode(keys.publicKey);
    const pubKeyObj = crypto.createPublicKey({
        key: { kty: 'EC', crv: 'P-256', x: WP.b64uEncode(pubRaw.subarray(1, 33)), y: WP.b64uEncode(pubRaw.subarray(33, 65)) },
        format: 'jwk',
    });
    const ok = crypto.createVerify('SHA256').update(`${m[1]}.${m[2]}`).verify({ key: pubKeyObj, dsaEncoding: 'ieee-p1363' }, WP.b64uDecode(m[3]));
    assert.strictEqual(ok, true, 'VAPID signature verifies');
});

test('store persists subscriptions, sends encrypted pushes, and prunes 410 Gone endpoints', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lmdash-push-'));
    const file = path.join(dir, 'webpush.json');
    const ua1 = crypto.createECDH('prime256v1'); ua1.generateKeys();
    const auth1 = crypto.randomBytes(16);
    const ua2 = crypto.createECDH('prime256v1'); ua2.generateKeys();
    const auth2 = crypto.randomBytes(16);
    const seen = [];
    const store = WP.createStore({
        file,
        fetchImpl: async (url, opts) => {
            seen.push({ url, headers: opts.headers, body: opts.body });
            if (url.endsWith('/gone')) return { status: 410, text: async () => 'Gone' };
            return { status: 201, text: async () => '' };
        },
    });
    store.subscribe({ endpoint: 'https://push.example/ok', keys: { p256dh: WP.b64uEncode(ua1.getPublicKey()), auth: WP.b64uEncode(auth1) } });
    store.subscribe({ endpoint: 'https://push.example/gone', keys: { p256dh: WP.b64uEncode(ua2.getPublicKey()), auth: WP.b64uEncode(auth2) } });
    assert.strictEqual(store.count(), 2);

    const res = await store.sendAll({ title: 'Lab alert', body: 'Check item #7642', urgency: 'high' });
    assert.strictEqual(res.sent, 1);
    assert.strictEqual(res.failed, 1);
    assert.strictEqual(res.removed, 1);
    assert.strictEqual(store.count(), 1, '410 Gone endpoint pruned automatically');

    const okReq = seen.find((s) => s.url.endsWith('/ok'));
    assert.strictEqual(okReq.headers['Content-Encoding'], 'aes128gcm');
    assert.strictEqual(okReq.headers.Urgency, 'high');
    const decrypted = JSON.parse(decryptAes128Gcm(okReq.body, ua1, auth1));
    assert.strictEqual(decrypted.title, 'Lab alert');
    assert.strictEqual(decrypted.body, 'Check item #7642');
    assert.strictEqual(decrypted.requireInteraction, false);

    // Reloading from disk preserves VAPID key and surviving subscription
    const store2 = WP.createStore({ file });
    assert.strictEqual(store2.publicKey(), store.publicKey());
    assert.strictEqual(store2.count(), 1);
    fs.rmSync(dir, { recursive: true, force: true });
});
