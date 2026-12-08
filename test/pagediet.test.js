'use strict';
// The page's memory diet (2026-12-07, Kyle: his 4 GB tablet kills the PWA in the background when he alt-tabs):
// ui/shared/pagediet.js -- the session's telemetry samples thinned (the old ones at lower resolution) instead of kept
// one per second for 5.5 h (~34 MiB of heap at the old cap); the 1 Hz status stream closed while the page is hidden
// (opened again, with the newest state, when it shows).
const test = require('node:test');
const assert = require('node:assert');
const D = require('../ui/shared/pagediet.js');

test('thinSamples: under the cap nothing changes; over it the newest half stays whole and the older part is thinned', () => {
    const a = Array.from({ length: 10 }, (_, i) => ({ t: i }));
    assert.strictEqual(D.thinSamples(a, 10), a);
    const b = Array.from({ length: 11 }, (_, i) => ({ t: i }));
    const out = D.thinSamples(b, 10);
    assert.ok(out.length <= 10);
    assert.deepStrictEqual(out.slice(-5).map((x) => x.t), [6, 7, 8, 9, 10], 'the newest half whole');
    assert.strictEqual(out[0].t <= 1, true, 'the session still starts near its start');
    assert.deepStrictEqual(out.map((x) => x.t), [...out.map((x) => x.t)].sort((x, y) => x - y), 'in order');
});

test('thinSamples: a long session stays bounded and still spans from its start (older = sparser)', () => {
    let s = [];
    for (let t = 0; t < 20000; t++) { s.push({ t }); s = D.thinSamples(s, 3600); }
    assert.ok(s.length <= 3600, `bounded (${s.length})`);
    assert.ok(s[0].t < 200, `still near the start (${s[0].t})`);
    assert.strictEqual(s[s.length - 1].t, 19999);
    const recent = s.filter((x) => x.t >= 19999 - 1700).length;
    assert.ok(recent >= 1700, 'the last half hour or so at full resolution');
});

function fakeDoc() {
    const fns = [];
    return { hidden: false, addEventListener: (k, f) => { if (k === 'visibilitychange') fns.push(f); }, removeEventListener() {}, fire() { for (const f of fns) f(); } };
}

test('streamWhileShown: hidden past the grace time -> the stream is closed; shown again -> opened again (only if it was closed)', () => {
    const doc = fakeDoc();
    const calls = [];
    const timers = [];
    const w = D.streamWhileShown({ doc, graceMs: 20000, close: () => calls.push('close'), open: () => calls.push('open'),
        setTimer: (f, ms) => { timers.push({ f, ms }); return timers.length; }, clearTimer: (id) => { timers[id - 1].f = null; } });
    doc.hidden = true; doc.fire();
    assert.strictEqual(timers[0].ms, 20000);
    doc.hidden = false; doc.fire();   // a quick alt-tab: nothing happens
    assert.strictEqual(timers[0].f, null);
    assert.deepStrictEqual(calls, []);
    doc.hidden = true; doc.fire();
    timers[1].f();                    // 20 s hidden
    assert.deepStrictEqual(calls, ['close']);
    assert.strictEqual(w.closed(), true);
    doc.hidden = false; doc.fire();
    assert.deepStrictEqual(calls, ['close', 'open']);
    assert.strictEqual(w.closed(), false);
});

test('transcriptWindow: the newest entries only, a count of the earlier ones; "show earlier" grows it', () => {
    const e = Array.from({ length: 500 }, (_, i) => ({ id: `e${i}` }));
    const w = D.transcriptWindow(e, 150);
    assert.strictEqual(w.shown.length, 150);
    assert.strictEqual(w.shown[0].id, 'e350');
    assert.strictEqual(w.hidden, 350);
    const all = D.transcriptWindow(e.slice(0, 100), 150);
    assert.strictEqual(all.hidden, 0);
    assert.strictEqual(all.shown.length, 100);
});
