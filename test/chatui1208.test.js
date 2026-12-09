'use strict';
// The agent chat's context meter and compaction note, 2026-12-08 (Kyle: "why is it compacting context while I see 50k out of
// 131k?"). opencode compacts when ONE step's prompt + cached + completion tokens reach window - compaction.reserved
// (131,072 - 22,528 = 108,544); the meter used to show the newest assistant message's tokens, which after a compaction is
// the summary call's own. The numbers below are the Lab manager session's of that evening (Denver time, 10:41-10:44 PM).
const test = require('node:test');
const assert = require('node:assert');
const { parseHTML } = require('linkedom');
const M = require('../ui/occhat/model.js');

const load = () => import('../ui/occhat/index.js');
function root() { const { document } = parseHTML('<html><body><div id="c"></div></body></html>'); return document.getElementById('c'); }
const CHAT = { id: 'a'.repeat(32), dir: '/lab', backend: 'opencode', settings: { reserved: 22528 } };
const T0 = Date.now() - 3600 * 1000;
const step = (id, tokens) => ({ info: { id, role: 'assistant', mode: 'build', time: { created: T0 }, finish: 'tool-calls', tokens }, parts: [{ id: `${id}:s`, type: 'step-finish', tokens }] });
const tk = (input, output, read, total) => ({ input, output, reasoning: 0, cache: { write: 0, read }, ...(total ? { total } : {}) });
const compaction = (n, summaryTokens, { auto = true } = {}) => [
    { info: { id: `cu${n}`, role: 'user', agent: 'build', time: { created: T0 } }, parts: [{ id: `cp${n}`, type: 'compaction', auto, overflow: false }] },
    { info: { id: `ca${n}`, role: 'assistant', mode: 'compaction', summary: true, agent: 'compaction', finish: 'stop', time: { created: T0 }, tokens: summaryTokens },
        parts: [{ id: `ct${n}`, type: 'text', text: '## Task checklist\n- [in progress] x' }, { id: `cf${n}`, type: 'step-finish', tokens: summaryTokens }] },
];
const BEFORE = [step('s1', tk(62, 488, 89661, 90211)), step('s2', tk(28823, 1631, 90210, 120664))];
const SUMMARY = tk(42663, 8092, 0, 50755);

test('the meter counts the last real step (prompt + cached + completion), not a compaction call\'s own tokens', () => {
    let st = M.fromMessages('s', BEFORE);
    assert.deepStrictEqual(M.contextUse(st), { used: 120664, compacted: false });
    st = M.fromMessages('s', [...BEFORE, ...compaction(1, SUMMARY)]);
    assert.deepStrictEqual(M.contextUse(st), { used: 120664, compacted: true }, 'the summary call\'s 50,755 is not the context');
    assert.strictEqual(st.tokens.total, 120664, 'state.tokens is the last real step too');
    st = M.fromMessages('s', [...BEFORE, ...compaction(1, SUMMARY), step('s3', tk(77025, 1114, 0, 78139))]);
    assert.deepStrictEqual(M.contextUse(st), { used: 78139, compacted: false }, 'the first step after it shows the new size');
    // no `total` on the step: prompt + completion + cached (+ cache writes), as opencode sums it
    assert.strictEqual(M.stepUsed({ input: 100, output: 20, cache: { read: 300, write: 5 } }), 425);
    assert.strictEqual(M.contextUse(M.initial('s')), null);
});

test('live events: a compaction call\'s step-finish and message tokens never become the chat\'s tokens', () => {
    let st = M.initial('s');
    const ev = (type, properties) => ({ type, properties: { sessionID: 's', ...properties } });
    st = M.reduce(st, ev('message.updated', { info: { id: 'a1', role: 'assistant', mode: 'build', tokens: tk(10, 5, 100, 115) } }));
    assert.strictEqual(st.tokens.total, 115);
    st = M.reduce(st, ev('message.updated', { info: { id: 'ca', role: 'assistant', mode: 'compaction', summary: true, agent: 'compaction' } }));
    st = M.reduce(st, ev('message.part.updated', { part: { id: 'sf', messageID: 'ca', type: 'step-finish', tokens: SUMMARY } }));
    st = M.reduce(st, ev('message.updated', { info: { id: 'ca', role: 'assistant', mode: 'compaction', summary: true, tokens: SUMMARY } }));
    assert.strictEqual(st.tokens.total, 115);
});

test('the chip: the count against the compaction point, the window second; past it, after a compaction, and no reading', async () => {
    const { ctxLine, compactionPoint } = await load();
    assert.strictEqual(compactionPoint(CHAT, 131072), 108544);
    assert.strictEqual(compactionPoint({ settings: {} }, 131072), 108544, 'no reserve saved: opencode\'s 22,528');
    assert.strictEqual(compactionPoint({ settings: { reserved: 0 } }, 131072), 131072);
    assert.strictEqual(compactionPoint(CHAT, null), null);
    const st = (msgs) => M.fromMessages('s', msgs);
    assert.strictEqual(ctxLine(st([step('s1', tk(62, 488, 89661, 90211))]), 131072, CHAT), 'context 90.2K / 108.5K compaction point · window 131K');
    assert.strictEqual(ctxLine(st(BEFORE), 131072, CHAT), 'context 120.7K, past the 108.5K compaction point · window 131K');
    assert.match(ctxLine(st([...BEFORE, ...compaction(1, SUMMARY)]), 131072, CHAT), /^context: compacted \(the last step was 120\.7K\), the next step shows the new size · compaction point 108\.5K/);
    assert.strictEqual(ctxLine(st([]), 131072, CHAT), '');
});

test('the meter chip is drawn from the last real step for an opencode chat, with its explanation; not for another agent', async () => {
    const { renderView } = await load();
    const st = M.fromMessages('s', [...BEFORE, ...compaction(1, SUMMARY)]);
    const r = root();
    renderView(r, st, { chat: CHAT, window: 131072 });
    const chip = r.querySelector('[data-oc-ctx]');
    assert.ok(chip, 'the chip');
    assert.doesNotMatch(chip.textContent, /50\.8|131K \//, 'not the summary call\'s 50.8K, and 131K is not shown as the limit');
    assert.match(chip.title, /131,072 - 22,528 = 108,544/);
    const r2 = root();
    renderView(r2, st, { chat: { ...CHAT, backend: 'claude' }, window: 131072 });
    assert.strictEqual(r2.querySelector('[data-oc-ctx]'), null, 'opencode\'s numbers are not another agent\'s');
});

test('a compaction entry says what the last step had reached against the compaction point', async () => {
    const { renderView, compactNote } = await load();
    const v = M.view(M.fromMessages('s', [...BEFORE, ...compaction(1, SUMMARY)]));
    const e = v.find((x) => x.kind === 'compaction');
    assert.strictEqual(e.stepUsed, 120664);
    assert.strictEqual(compactNote(e, 108544), 'compacted: the last step reached 120.7K of the 108.5K compaction point');
    assert.strictEqual(compactNote({ ...e, stepUsed: 90211, auto: false }, 108544), 'compacted on request: the last step was at 90.2K (compaction point 108.5K)');
    assert.strictEqual(compactNote({ ...e, stepUsed: undefined }, 108544), '', 'no step before it: no note');
    const r = root();
    renderView(r, M.fromMessages('s', [...BEFORE, ...compaction(1, SUMMARY)]), { chat: CHAT, window: 131072 });
    const fold = r.querySelector('details.oc-fold-compact');
    assert.match(fold.querySelector('summary').textContent, /compacted: the last step reached 120\.7K of the 108\.5K compaction point/, 'on the folded line');
    assert.match(fold.querySelector('[data-oc-compact-note]').textContent, /reached 120\.7K of the 108\.5K compaction point/, 'and first in the opened body');
    // a second compaction is measured from ITS own preceding step, not the first one's
    const two = M.view(M.fromMessages('s', [...BEFORE, ...compaction(1, SUMMARY), step('s3', tk(77025, 1114, 0, 78139)), step('s4', tk(500, 100, 110000, 110600)), ...compaction(2, SUMMARY)]));
    assert.deepStrictEqual(two.filter((x) => x.kind === 'compaction').map((x) => x.stepUsed), [120664, 110600]);
});
