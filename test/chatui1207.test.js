'use strict';
// The agent chat's view, 2026-12-07 (Kyle's chat requests): a time on every message; tool calls as compact chips in one
// row per run of calls (states in words, a running one marked, the details built only when opened); a finished thinking
// block keeps its last two sentences on its folded line, a live one shows its tail -- or, streaming faster than anyone
// reads, whole sentences from it; the prompt being read shown as a bar with words (ui/shared/chatlive.js).
const test = require('node:test');
const assert = require('node:assert');
const { parseHTML } = require('linkedom');
const M = require('../ui/occhat/model.js');
const L = require('../ui/shared/chatlive.js');

const load = () => import('../ui/occhat/index.js');
function root() { const { document } = parseHTML('<html><body><div id="c"></div></body></html>'); return document.getElementById('c'); }
const CHAT = { id: 'a'.repeat(32), dir: '/home/u/code/proj', settings: { driver: true, permissions: 'allow' } };
const T0 = Date.now() - 60 * 60 * 1000;
const tool = (id, cmd, status, extra = {}) => ({ id, type: 'tool', tool: 'bash', state: { status, input: { command: cmd }, output: status === 'completed' ? `out of ${cmd}` : '', time: { start: T0 + 1000, ...(status === 'completed' ? { end: T0 + 2000 } : {}) }, ...extra } });
const st = (parts, { busy = false, sent = ['go'] } = {}) => ({ sessionID: 's', busy, status: busy ? 'busy' : 'idle', permissions: [], todos: [], diff: [], error: null, sent,
    messages: [{ info: { id: 'u1', role: 'user', time: { created: T0 } }, parts: [{ id: 'u1:0', type: 'text', text: 'go' }] },
        { info: { id: 'a1', role: 'assistant', time: { created: T0 + 500 } }, parts }] });

test('view entries carry their time: a user message its creation, a part its start (else its message\'s)', () => {
    const v = M.view(st([{ id: 'r1', type: 'reasoning', text: 'hm.', time: { start: T0 + 700, end: T0 + 900 } }, { id: 'x1', type: 'text', text: 'done' }]));
    assert.deepStrictEqual(v.map((e) => [e.kind, e.at]), [['user', T0], ['reasoning', T0 + 700], ['text', T0 + 500]]);
});

test('every message shows its time, compact (the user\'s and each answer), its full time on hover; the text itself unchanged', async () => {
    const { renderView } = await load();
    const r = root();
    renderView(r, st([{ id: 'x1', type: 'text', text: 'the answer', time: { start: T0 + 3000 } }]), { chat: CHAT });
    const u = r.querySelector('.oc-user'), x = r.querySelector('.oc-text');
    assert.strictEqual(u.getAttribute('data-oc-time'), L.fmtTime(T0));
    assert.strictEqual(x.getAttribute('data-oc-time'), L.fmtTime(T0 + 3000));
    assert.ok(u.getAttribute('title').length > 0, 'the full time on hover');
    assert.strictEqual(u.textContent, 'go', 'the time is drawn beside the text, not in it');
});

test('a run of tool calls is ONE row of chips; each chip says its state in words; the details are built only when opened', async () => {
    const { renderView } = await load();
    const r = root();
    const parts = [tool('t1', 'ls', 'completed'), tool('t2', 'false', 'error', { error: 'exit 1' }), tool('t3', 'pytest -q', 'running'), { id: 'x1', type: 'text', text: 'between' }, tool('t4', 'git status', 'completed')];
    renderView(r, st(parts, { busy: true }), { chat: CHAT, onStop: () => {} });
    const rows = [...r.querySelectorAll('.oc-tools')];
    assert.strictEqual(rows.length, 2, 'two runs of calls (text between them)');
    const chips = [...rows[0].querySelectorAll('details.oc-tool > summary')].map((s) => s.textContent);
    assert.deepStrictEqual(chips.slice(0, 2), ['$ [done] bash: ls', '$ [failed] bash: false']);
    assert.match(chips[2], /^\$ \[running · \d+m \d+s\] bash: pytest -q$/);
    assert.strictEqual(rows[0].querySelector('details.oc-tool[data-key="t3"]').dataset.status, 'running');
    const t1 = rows[0].querySelector('details.oc-tool[data-key="t1"]');
    assert.strictEqual(t1.querySelector('.oc-tool-body').textContent, '', 'nothing built while folded');
    t1.open = true;
    renderView(r, st(parts, { busy: true }), { chat: CHAT, onStop: () => {} });
    assert.strictEqual(r.querySelector('details.oc-tool[data-key="t1"]'), t1, 'the same chip, patched in place');
    assert.match(t1.querySelector('.oc-tool-body').textContent, /out of ls/, 'opened: its input and output');
});

test('a long finished run folds to its last calls and a "+N earlier" chip that shows the rest', async () => {
    const { renderView } = await load();
    const r = root();
    const parts = Array.from({ length: 12 }, (_, i) => tool(`t${i}`, `cmd ${i}`, 'completed'));
    renderView(r, st(parts), { chat: CHAT });
    const row = r.querySelector('.oc-tools');
    const more = row.querySelector('[data-oc-more]');
    assert.ok(more, 'a "+N earlier" chip');
    assert.match(more.textContent, /\+7 earlier/);
    assert.strictEqual(row.querySelectorAll('details.oc-tool').length, 5, 'the last five shown');
    more.click();
    assert.strictEqual(row.querySelectorAll('details.oc-tool').length, 12, 'all twelve after the click');
});

test('thinking: live and readable -> its tail; finished -> folded with its last two sentences; the full text only when opened', async () => {
    const { renderView } = await load();
    const r = root();
    const text = 'First I read the lanes. Then the queue. The XTX is idle. So the pilot goes there.';
    const live = st([{ id: 'r1', type: 'reasoning', text, time: { start: T0 } }], { busy: true });
    renderView(r, live, { chat: CHAT, onStop: () => {} });
    const fold = r.querySelector('details[data-key="r1"]');
    assert.ok(fold.querySelector('[data-oc-tail]'), 'live: the tail');
    assert.strictEqual(fold.querySelector('[data-oc-frozen]'), null);
    const done = st([{ id: 'r1', type: 'reasoning', text, time: { start: T0, end: T0 + 9000 } }, { id: 'x1', type: 'text', text: 'ok' }]);
    renderView(r, done, { chat: CHAT });
    assert.strictEqual(r.querySelector('details[data-key="r1"]'), fold, 'the same fold');
    assert.ok(!fold.open, 'folded');
    assert.strictEqual(fold.querySelector('[data-oc-tail]'), null);
    assert.strictEqual(fold.querySelector('[data-oc-frozen]').textContent, 'The XTX is idle. So the pilot goes there.');
    assert.strictEqual(fold.querySelector('.oc-think').textContent, '', 'the body is empty while folded');
    fold.open = true;
    renderView(r, done, { chat: CHAT });
    assert.strictEqual(fold.querySelector('.oc-think').textContent, text);
});

test('thinking that streams faster than anyone reads shows whole sentences from it (and says so), not the racing tail', async () => {
    const { renderView } = await load();
    const r = root();
    const base = 'One sentence here. Another one there. A third about lanes. ';
    let text = '';
    const realNow = Date.now;
    let t = realNow();
    try {
        for (let i = 0; i < 6; i++) {
            text += base.repeat(3);   // ~180 chars every 250 ms: ~720 chars/s
            Date.now = () => t;
            renderView(r, st([{ id: 'r1', type: 'reasoning', text, time: { start: T0 } }], { busy: true }), { chat: CHAT, onStop: () => {} });
            t += 250;
        }
    } finally { Date.now = realNow; }
    const fold = r.querySelector('details[data-key="r1"]');
    assert.ok(fold.querySelector('[data-oc-flash]'), 'the sentence line');
    assert.strictEqual(fold.querySelector('[data-oc-tail]'), null);
    assert.match(fold.querySelector('.oc-think-meta').textContent, /skimming/);
    const shown = fold.querySelector('[data-oc-flash]').textContent;
    assert.ok(['One sentence here.', 'Another one there.', 'A third about lanes.'].includes(shown), `a whole sentence (got "${shown}")`);
});

test('the prompt being read: a bar with its words under the chat while the model reads it', async () => {
    const { renderView } = await load();
    const r = root();
    renderView(r, st([], { busy: true }), { chat: CHAT, onStop: () => {}, prefill: { progress: 0.4, nTokens: 7200, tps: 900, eta: 12 } });
    const strip = r.querySelector('[data-cl-prefill]');
    assert.ok(strip);
    assert.strictEqual(strip.textContent, 'reading the prompt · 40% · 7,200 new tokens · 900 t/s · ~12s left');
    assert.strictEqual(strip.querySelector('.cl-fill').style.width, '40.0%');
    renderView(r, st([], { busy: true }), { chat: CHAT, onStop: () => {}, prefill: null });
    assert.strictEqual(r.querySelector('[data-cl-prefill]'), null, 'gone once it is read');
});
