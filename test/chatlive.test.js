'use strict';
// The chat's live pieces shared by the web chat (script.js) and the agent chats (ui/occhat): ui/shared/chatlive.js
// (2026-12-07, Kyle): compact local timestamps on every message; prompt reading in words with its bar, like the
// transcript viewer's strip; a finished thinking block keeps its last two sentences; thinking that streams faster than
// anyone reads shows whole sentences from it, one at a time.
const test = require('node:test');
const assert = require('node:assert');
const L = require('../ui/shared/chatlive.js');

test('fmtTime: the time alone today, the day and the time before today, nothing for a missing time', () => {
    const now = Date.UTC(2026, 11, 7, 23, 30);
    const o = { now, timeZone: 'UTC', locale: 'en-GB' };
    assert.strictEqual(L.fmtTime(Date.UTC(2026, 11, 7, 16, 19, 42), o), '16:19');
    assert.strictEqual(L.fmtTime(Date.UTC(2026, 11, 6, 9, 5), o), '6 Dec 9:05');
    assert.strictEqual(L.fmtTime(null, o), '');
    assert.strictEqual(L.fmtTime('garbage', o), '');
    assert.strictEqual(L.fmtTime(new Date(Date.UTC(2026, 11, 7, 1, 2)).toISOString(), o), '1:02', 'an ISO string works too');
});

test('sentences: whole sentences only (the unfinished tail waits), newlines end a sentence too', () => {
    const t = 'First I read the lanes. Then the queue! Is it idle? and an unfinished';
    assert.deepStrictEqual(L.sentences(t), ['First I read the lanes.', 'Then the queue!', 'Is it idle?']);
    assert.deepStrictEqual(L.sentences(t, { final: true }).slice(-1), ['and an unfinished']);
    assert.deepStrictEqual(L.sentences('A heading\nThe body says 3.5 GB. Next.'), ['A heading', 'The body says 3.5 GB.', 'Next.'], 'a decimal point is not an end');
    assert.deepStrictEqual(L.sentences(''), []);
});

test('lastSentences: the last two sentences of a finished block (the final fragment counts), cut from the front when long', () => {
    assert.strictEqual(L.lastSentences('One. Two. Three. Four'), 'Three. Four');
    assert.strictEqual(L.lastSentences('One. Two. Three.'), 'Two. Three.');
    assert.strictEqual(L.lastSentences('Only one'), 'Only one');
    const long = `${'x'.repeat(500)}. ${'y'.repeat(500)}.`;
    const s = L.lastSentences(long, 2, 300);
    assert.ok(s.length <= 301 && s.startsWith('…') && s.endsWith('y.'), 'the end is kept');
});

test('pickSentence: never the one on screen again, mostly from the newest sentences', () => {
    const list = Array.from({ length: 40 }, (_, i) => `s${i}.`);
    let prev = -1;
    const seq = [0.0, 0.0, 0.99, 0.5, 0.5];
    let k = 0;
    const rand = () => seq[k++ % seq.length];
    for (let i = 0; i < 5; i++) {
        const j = L.pickSentence(list, prev, rand);
        assert.ok(j >= 28 && j < 40, `from the newest 12 (got ${j})`);
        assert.notStrictEqual(j, prev, 'not the same one twice in a row');
        prev = j;
    }
    assert.strictEqual(L.pickSentence(['only.'], 0, () => 0.3), 0, 'one sentence: that one');
    assert.strictEqual(L.pickSentence([], -1, () => 0.3), -1);
});

test('rateMeter: chars per second over the last seconds; fast above 45/s, back to slow only under 25/s', () => {
    const m = L.rateMeter({ enter: 45, exit: 25, windowMs: 2000 });
    m.push(0, 0);
    m.push(40, 1000);
    m.push(80, 2000);
    assert.strictEqual(Math.round(m.rate()), 40);
    assert.strictEqual(m.fast(), false, '40/s: still readable');
    m.push(200, 3000);   // 120 chars in a second
    assert.strictEqual(m.fast(), true);
    m.push(230, 4000); m.push(260, 5000);   // 30/s: between the two marks, stays fast
    assert.strictEqual(m.fast(), true, 'hysteresis: not back before it drops under 25/s');
    m.push(270, 6000); m.push(280, 7000);   // 10/s
    assert.strictEqual(m.fast(), false);
    const q = L.rateMeter();
    q.push(100, 0);
    assert.strictEqual(q.fast(), false, 'one reading is no rate');
});

test('prefillText: the prompt reading in words, like the transcript viewer (fraction, new tokens, speed, time left)', () => {
    assert.strictEqual(L.prefillText({ progress: 0.52, nTokens: 9000, tps: 950 }, 10.4), 'reading the prompt · 52% · 9,000 new tokens · 950 t/s · ~10s left');
    assert.strictEqual(L.prefillText({ progress: 0.05, nTokens: NaN, tps: NaN }, null), 'reading the prompt · 5%');
    assert.strictEqual(L.prefillText({ progress: NaN, nTokens: 300, tps: 80 }, null), 'reading the prompt · 300 new tokens · 80 t/s');
    assert.strictEqual(L.fmtDur(75), '1m 15s');
    assert.strictEqual(L.fmtDur(3725), '1h 2m');
});

test('prefillEta: from the progress rate over wall time; a new request (progress going back) starts over', () => {
    let st = L.prefillEta(null, 0.1, 0);
    assert.strictEqual(st.secs, null, 'no rate yet');
    st = L.prefillEta(st.state, 0.3, 4000);   // 0.2 in 4 s -> 0.7 left = 14 s
    assert.strictEqual(Math.round(st.secs), 14);
    st = L.prefillEta(st.state, 0.05, 5000);
    assert.strictEqual(st.secs, null, 'a new request');
    assert.strictEqual(st.state.p0, 0.05);
});

test('rateMeter: readings a moment apart are no speed (two tokens in the same millisecond do not switch it to fast)', () => {
    const m = L.rateMeter();
    m.push(10, 1000); m.push(400, 1001);
    assert.strictEqual(m.fast(), false);
    assert.strictEqual(m.rate(), 0);
    m.push(800, 1600);   // 790 chars in 0.6 s
    assert.strictEqual(m.fast(), true);
});

// E (Kyle 12-07: "a badge on the top 'Chat' tab when a message is waiting there"): a reply that came while another tab
// (or another app) was in front counts; opening the Chat tab clears it. In words for e-ink and screen readers; the
// installed app's icon badge too, where the browser has one.
test('unreadBadge: counts replies while the Chat tab is not in front, clears on view, says it in words, sets the app badge', () => {
    const { parseHTML } = require('linkedom');
    const { document } = parseHTML('<html><body><nav><button id="tab-interactive">Chat</button></nav></body></html>');
    const tab = document.getElementById('tab-interactive');
    let shown = false;
    const app = [];
    const b = L.unreadBadge({ tab, isShown: () => shown, appBadge: { set: (n) => app.push(n), clear: () => app.push(0) } });
    b.reply(); b.reply();
    const pill = tab.querySelector('[data-chat-unread]');
    assert.strictEqual(pill.textContent, '2');
    assert.strictEqual(pill.hidden, false);
    assert.strictEqual(tab.getAttribute('aria-label'), 'Chat, 2 new replies');
    assert.strictEqual(tab.title, '2 new replies in the chat');
    assert.deepStrictEqual(app, [1, 2]);
    shown = true;
    b.reply();
    assert.strictEqual(b.count(), 2, 'a reply while the chat is in front is not unread');
    b.viewed();
    assert.strictEqual(b.count(), 0);
    assert.strictEqual(pill.hidden, true);
    assert.strictEqual(tab.getAttribute('aria-label'), 'Chat');
    assert.deepStrictEqual(app, [1, 2, 0]);
    shown = false; b.reply();
    assert.strictEqual(tab.getAttribute('aria-label'), 'Chat, 1 new reply');
});
