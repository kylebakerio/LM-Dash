'use strict';
// The opencode chat's second gate (lib/ocgate.js, Kyle 2026-12-01): in opencode mode a chat's FIRST message must be the
// owner's passphrase. Only a salted scrypt hash is kept, in a private file (mode 600) outside the repo; the compare is
// constant time; a wrong phrase is just "no" (the chat stays a plain chat, nothing tells the user). Tests use their own
// fake phrase.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const G = require('../lib/ocgate.js');

const FAKE = 'open sesame, test only.';
function tmpFile() { return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ocgate-')), 'sub', 'opencode-gate.json'); }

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

test('check: exactly the phrase (surrounding whitespace trimmed); case and punctuation count', async () => {
    const f = tmpFile();
    G.setPassphrase(f, FAKE);
    const g = G.createGate({ file: f });
    assert.strictEqual(await g.check(FAKE), true);
    assert.strictEqual(await g.check(`  ${FAKE}\n`), true);
    assert.strictEqual(await g.check(FAKE.toUpperCase()), false);
    assert.strictEqual(await g.check(FAKE.replace(/\.$/, '')), false);
    assert.strictEqual(await g.check(''), false);
    assert.strictEqual(await g.check(null), false);
});

test('no gate file (or a broken one): nobody gets opencode', async () => {
    const f = tmpFile();
    assert.strictEqual(await G.createGate({ file: f }).check(FAKE), false);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, '{nope');
    assert.strictEqual(await G.createGate({ file: f }).check(FAKE), false);
    assert.strictEqual(G.createGate({ file: f }).configured(), false);
});

test('brute force is slowed, never locked: past the limit each check waits its turn (spaced), and the right phrase still opens', async () => {
    const f = tmpFile();
    G.setPassphrase(f, FAKE);
    let now = 1000;
    const slept = [];
    const g = G.createGate({ file: f, limit: 3, windowMs: 60000, spacingMs: 2000, now: () => now, sleep: async (ms) => { slept.push(ms); now += ms; } });
    for (let i = 0; i < 3; i++) assert.strictEqual(await g.check('wrong ' + i), false);
    assert.deepStrictEqual(slept, [], 'under the limit: no wait');
    assert.strictEqual(await g.check('wrong again'), false);
    assert.strictEqual(await g.check(FAKE), true, 'a locked gate would send the right phrase on to the model as a plain chat');
    assert.strictEqual(await g.check('wrong once more'), false);
    assert.deepStrictEqual(slept, [2000, 2000], 'past the limit: one check per 2 s');
    const both = await Promise.all([g.check('x1'), g.check(FAKE)]);
    assert.deepStrictEqual(both, [false, true], 'checks run one at a time, in order');
});

test('the default file is outside the repo, in ~/.config/ai-dashboard', () => {
    assert.strictEqual(G.defaultFile('/home/u'), '/home/u/.config/ai-dashboard/opencode-gate.json');
});
