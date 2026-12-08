'use strict';
// The give-back line above the composer (ui/takeoverclock/, 2026-12-07): "RX 7900 XTX #2 goes back to tests at 16:19"
// with "Keep 30 more min", for a card taken over for Chat; and the presence rule -- a ping only after a real interaction
// on the Chat page, never for the page merely being visible (an e-ink tablet left on Chat would hold the card for good).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { parseHTML } = require('linkedom');

const load = () => import('../ui/takeoverclock/index.js');
const local = (h, m) => new Date(2026, 11, 7, h, m).toISOString();
const REC = { id: 'local-rocm1', lane: 'local-rocm1', card: 'AMD Radeon RX 7900 XTX #2', devices: ['ROCm1'], state: 'yours', giveBackAt: local(16, 19),
    keep: { post: '/api/lanes/takeover/keep', body: { lane: 'local-rocm1' }, minutes: 30, maxAheadMinutes: 180 }, presence: { post: '/api/lanes/takeover/presence' } };

test('the line names the card and the local time, H:MM', async () => {
    const { lineText, hhmm, cardName } = await load();
    assert.strictEqual(lineText(REC), 'RX 7900 XTX #2 goes back to tests at 16:19');
    assert.strictEqual(hhmm(local(9, 5)), '9:05');
    assert.strictEqual(hhmm(null), '');
    assert.strictEqual(cardName({ devices: ['ROCm0', 'ROCm1'], lane: 'local-gpu' }), 'ROCm0 + ROCm1', 'no card name: its devices');
    assert.strictEqual(cardName({ lane: 'local-gpu' }), 'local-gpu');
    assert.strictEqual(cardName({ card: 'NVIDIA GeForce RTX 3060' }), 'RTX 3060');
});

test('only records held for Chat with a give-back time are shown', async () => {
    const { heldRecords } = await load();
    const lanes = [REC, { ...REC, lane: 'a', state: 'running', giveBackAt: null }, { ...REC, lane: 'b', state: 'yours', giveBackAt: null }, { ...REC, lane: 'c', state: 'stopping' }];
    assert.deepStrictEqual(heldRecords({ lanes }).map((l) => l.lane), ['local-rocm1']);
    assert.deepStrictEqual(heldRecords(null), []);
});

test('presence: never for visibility alone; only shown + visible + held + an interaction in the last 3 min, at most once a minute', async () => {
    const { shouldPing } = await load();
    const now = Date.parse('2026-12-07T16:00:00Z');
    const base = { now, shown: true, visible: true, held: true, lastInteraction: now - 10000, lastPing: 0 };
    assert.strictEqual(shouldPing(base), true);
    assert.strictEqual(shouldPing({ ...base, lastInteraction: 0 }), false, 'visible for hours, never touched: no ping');
    assert.strictEqual(shouldPing({ ...base, lastInteraction: now - 2.5 * 60000 }), true, 'reading, 2.5 min after the last touch');
    assert.strictEqual(shouldPing({ ...base, lastInteraction: now - 3.5 * 60000 }), false, 'nothing for 3.5 min');
    assert.strictEqual(shouldPing({ ...base, visible: false }), false, 'page hidden');
    assert.strictEqual(shouldPing({ ...base, shown: false }), false, 'another tab');
    assert.strictEqual(shouldPing({ ...base, held: false }), false, 'no card held');
    assert.strictEqual(shouldPing({ ...base, lastPing: now - 30000 }), false, 'a ping 30 s ago');
    assert.strictEqual(shouldPing({ ...base, lastPing: now - 60000 }), true);
});

test('markup: the card, the time, the Keep button; at the 3 h limit the button is off and the words say why', async () => {
    const { markup } = await load();
    const now = Date.parse(local(16, 0));
    let { document } = parseHTML(`<div id="s">${markup([REC], { now })}</div>`);
    const line = document.querySelector('[data-takeover-clock="local-rocm1"]');
    assert.match(line.textContent.replace(/\s+/g, ' ').trim(), /^RX 7900 XTX #2 goes back to tests at 16:19 Keep 30 more min$/);
    const b = line.querySelector('button[data-keep="local-rocm1"]');
    assert.ok(b && !b.hasAttribute('disabled'));
    // three hours ahead already
    ({ document } = parseHTML(`<div id="s">${markup([{ ...REC, giveBackAt: local(19, 0) }], { now })}</div>`));
    assert.ok(document.querySelector('button[data-keep]').hasAttribute('disabled'));
    assert.match(document.querySelector('[data-keep-note]').textContent, /at most 3 h ahead/);
    // a plugin record without keep: the line, no button
    ({ document } = parseHTML(`<div id="s">${markup([{ ...REC, keep: null }], { now })}</div>`));
    assert.strictEqual(document.querySelector('button'), null);
    // names are escaped
    assert.ok(!markup([{ ...REC, card: '<img src=x onerror=alert(1)>' }], { now }).includes('<img'));
});

test('the module names no passphrase and is loaded as a module next to the chat composer', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'ui/takeoverclock/index.js'), 'utf8');
    assert.ok(!/passphrase/i.test(src));
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    assert.match(html, /<script type="module" src="\.\/ui\/takeoverclock\/index\.js"><\/script>/);
    const bar = html.slice(html.indexOf('id="chat-input-bar"'), html.indexOf('id="composer-card"'));
    assert.match(bar, /<div id="takeover-clock" hidden><\/div>/, 'its slot sits in the chat input bar, just above the composer');
});
