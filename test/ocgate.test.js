'use strict';
// The opencode chat's second gate (lib/ocgate.js, Kyle 2026-12-01; hardened 12-02 after a security review): in opencode
// mode a chat's FIRST message must be the owner's passphrase. Only a salted scrypt hash is kept, in a private file (mode
// 600) outside the repo; the compare is constant time; a wrong phrase -- or no gate file at all -- is just "no", the same
// shape after the same work. Misses escalate a wait per client (5 -> minutes, 10 -> half an hour, 20 -> hours) and
// globally; a throttled attempt is never checked and never answered "no" (it would send the right phrase on as a plain
// chat): it is "later". Tests use their own fake phrase.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const G = require('../lib/ocgate.js');

const FAKE = 'open sesame, test only.';
function tmpFile() { return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ocgate-')), 'sub', 'opencode-gate.json'); }
function gate(f, over = {}) {
    const clock = { now: 1000 };
    const logs = [];
    const g = G.createGate({ file: f, now: () => clock.now, sleep: async (ms) => { clock.now += ms; }, log: (m) => logs.push(m), ...over });
    return { g, clock, logs };
}

test('setPassphrase keeps only a salted hash, in a mode-600 file', () => {
    const f = tmpFile();
    G.setPassphrase(f, FAKE);
    const text = fs.readFileSync(f, 'utf8');
    assert.ok(!text.includes(FAKE) && !text.includes('sesame'), 'never the phrase itself');
    const j = JSON.parse(text);
    assert.strictEqual(j.algo, 'scrypt');
    assert.ok(Buffer.from(j.salt, 'base64').length >= 16);
    assert.strictEqual(fs.statSync(f).mode & 0o777, 0o600);
    const f2 = tmpFile();
    G.setPassphrase(f2, FAKE);
    assert.notStrictEqual(JSON.parse(fs.readFileSync(f2, 'utf8')).hash, j.hash, 'a new salt each time');
});

test('attempt: exactly the phrase (surrounding whitespace trimmed) matches; case and punctuation count', async () => {
    const f = tmpFile();
    G.setPassphrase(f, FAKE);
    const { g } = gate(f);
    assert.strictEqual((await g.attempt(FAKE, 'a')).result, 'match');
    assert.strictEqual((await g.attempt(`  ${FAKE}\n`, 'a')).result, 'match');
    assert.strictEqual((await g.attempt(FAKE.toUpperCase(), 'a')).result, 'miss');
    assert.strictEqual((await g.attempt(FAKE.replace(/\.$/, ''), 'a')).result, 'miss');
    assert.strictEqual((await g.attempt('', 'a')).result, 'miss');
    assert.strictEqual((await g.attempt(null, 'a')).result, 'miss');
});

test('no gate file (or a broken one): every attempt is a miss, after the same work as a real check; configured() says so', async () => {
    const f = tmpFile();
    let derived = 0;
    const { g } = gate(f, { derive: (...a) => { derived += 1; return G.derive(...a); } });
    assert.strictEqual((await g.attempt(FAKE, 'a')).result, 'miss');
    assert.strictEqual(derived, 1, 'a dummy derivation: the same time as a wrong phrase');
    assert.strictEqual(g.configured(), false);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, '{nope');
    assert.strictEqual((await g.attempt(FAKE, 'a')).result, 'miss');
    assert.strictEqual(g.configured(), false);
});

test('misses escalate per client: 5 -> minutes, 10 -> half an hour, 20 -> hours; throttled attempts are "later", never checked', async () => {
    const f = tmpFile();
    G.setPassphrase(f, FAKE);
    const { g, clock, logs } = gate(f, { globalLimit: 1000 });
    for (let i = 0; i < 5; i++) assert.strictEqual((await g.attempt('wrong', 'mallory')).result, 'miss');
    const t = await g.attempt(FAKE, 'mallory');
    assert.strictEqual(t.result, 'later', 'locked out for now -- and the right phrase is not answered "no"');
    assert.ok(t.retryAfterMs >= 60000 && t.retryAfterMs <= 5 * 60000, String(t.retryAfterMs));
    assert.strictEqual((await g.attempt(FAKE, 'kyle')).result, 'match', 'another client is not held up by this one');
    clock.now += t.retryAfterMs + 1;
    for (let misses = 5; misses < 10;) { const r = await g.attempt('wrong', 'mallory'); if (r.result === 'later') clock.now += r.retryAfterMs + 1; else misses += 1; }
    const t2 = await g.attempt('wrong', 'mallory');
    assert.strictEqual(t2.result, 'later');
    assert.ok(t2.retryAfterMs >= 20 * 60000, String(t2.retryAfterMs));
    assert.ok(logs.some((l) => /miss #10 from mallory/.test(l)), logs.join('\n'));
    assert.ok(!logs.some((l) => l.includes('wrong') || l.includes(FAKE)), 'counts only, never the text');
});

test('a match resets the client\'s count', async () => {
    const f = tmpFile();
    G.setPassphrase(f, FAKE);
    const { g } = gate(f);
    for (let i = 0; i < 4; i++) await g.attempt('wrong', 'k');
    assert.strictEqual((await g.attempt(FAKE, 'k')).result, 'match');
    for (let i = 0; i < 4; i++) assert.strictEqual((await g.attempt('wrong', 'k')).result, 'miss');
});

test('globally: past the limit of misses in an hour, every client waits', async () => {
    const f = tmpFile();
    G.setPassphrase(f, FAKE);
    const { g } = gate(f, { globalLimit: 6 });
    for (let i = 0; i < 6; i++) await g.attempt('wrong', `bot${i}`);
    const r = await g.attempt(FAKE, 'kyle');
    assert.strictEqual(r.result, 'later');
    assert.ok(r.retryAfterMs > 0);
});

test('the check queue is capped: past it an attempt is "busy" (503), not a miss', async () => {
    const f = tmpFile();
    G.setPassphrase(f, FAKE);
    let release;
    const hold = new Promise((r) => { release = r; });
    const { g } = gate(f, { maxQueue: 2, derive: async (...a) => { await hold; return G.derive(...a); } });
    const p1 = g.attempt('x1', 'a'); const p2 = g.attempt('x2', 'b');
    const r3 = await g.attempt('x3', 'c');
    assert.strictEqual(r3.result, 'busy');
    release();
    assert.deepStrictEqual([(await p1).result, (await p2).result], ['miss', 'miss']);
});

test('strength: a short or low-variety phrase gets a warning (never a refusal); the default file is outside the repo', () => {
    assert.ok(G.strengthWarnings('abc def').length > 0);
    assert.deepStrictEqual(G.strengthWarnings('Correct-Horse_battery staple 9431 ~ zebra'), []);
    const f = tmpFile();
    G.setPassphrase(f, 'short');
    assert.ok(fs.existsSync(f), 'warned about elsewhere, but kept: the owner chooses');
    assert.throws(() => G.setPassphrase(f, '   '), /empty/);
    assert.strictEqual(G.defaultFile('/home/u'), '/home/u/.config/ai-dashboard/opencode-gate.json');
});

test('a configured gate file "~/..." is read from the home folder (dashboard.config.json opencode.gateFile)', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-home-'));
    fs.mkdirSync(path.join(home, 'g'));
    G.setPassphrase(path.join(home, 'g', 'gate.json'), FAKE);
    const g = G.createGate({ file: '~/g/gate.json', home, now: () => 0, log: () => {} });
    assert.strictEqual(g.configured(), true);
    fs.rmSync(home, { recursive: true, force: true });
});
