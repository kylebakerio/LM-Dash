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

// C (Kyle 12-07: "Todo list + task list in a fixed element that never scrolls out of view"): one panel, sticky at the
// top of the chat column, for the task driver's tasks and opencode's todos; folded it is one line (the counts and what is
// being done now), open it lists both; its open/closed state is the reader's (kept across redraws, told to onPlanToggle).
test('the plan panel: tasks and todos together, sticky, one line folded (counts + the current step), both lists open', async () => {
    const { renderView } = await load();
    const r = root();
    const s = { ...st([]), todos: [{ content: 'read the code', status: 'completed' }, { content: 'fix the bug', status: 'in_progress' }, { content: 'add a test', status: 'pending' }],
        diff: [{ file: 'src/a.js', additions: 1, deletions: 0, patch: '+x' }] };
    const tasks = { tasks: [{ id: 1, title: 'find the cause', status: 'done' }, { id: 2, title: 'fix and test', status: 'open' }] };
    const toggles = [];
    renderView(r, s, { chat: CHAT, tasks, planOpen: false, onPlanToggle: (o) => toggles.push(o) });
    const plan = r.querySelector('details.oc-plan');
    assert.ok(plan, 'one panel');
    assert.strictEqual(r.querySelectorAll('details.oc-plan').length, 1);
    assert.ok(!plan.open, 'folded as asked');
    assert.strictEqual(plan.querySelector('summary').textContent, 'plan · tasks 1/2 · todo 1/3 · now: fix the bug');
    const body = plan.querySelector('.oc-plan-body').textContent;
    assert.match(body, /✓ find the cause/); assert.match(body, /• fix and test/);
    assert.match(body, /✓ read the code/); assert.match(body, /• fix the bug/); assert.match(body, /· add a test/);
    assert.strictEqual(r.querySelector('details[data-key="tasks"]'), null, 'no separate task fold any more');
    assert.strictEqual(r.querySelector('details[data-key="todos"]'), null);
    assert.ok(r.querySelector('details[data-key="diff"]'), 'files changed stay where they were');
    const view = r.querySelector('.oc-view');
    assert.strictEqual(view.firstElementChild, plan, 'first in the column (sticky at its top)');
    plan.open = true;
    renderView(r, s, { chat: CHAT, tasks, planOpen: false });
    assert.strictEqual(r.querySelector('details.oc-plan'), plan, 'patched in place');
    assert.strictEqual(plan.open, true, 'the reader\'s choice survives a redraw');
    renderView(r, { ...s, todos: [] }, { chat: CHAT, tasks: { tasks: [] } });
    assert.strictEqual(r.querySelector('details.oc-plan').hidden, true, 'nothing to show: hidden');
});

// D (Kyle 12-07: "several concurrent conversations to switch between in the chat"): every agent chat of this page session is
// a conversation in the switcher above the chat, beside the web chat; the one off screen keeps streaming while it works,
// an idle one gives its stream up and the 5 s status poll brings it back when it starts working; a reply that came off
// screen is "1 new" on its tab until it is shown.
async function bootConvs() {
    const { window, document } = parseHTML('<html><head></head><body><main><section id="lane-engines"></section><div id="chat-container"></div></main><textarea id="user-prompt"></textarea><select id="chat-thinking"><option value="">d</option></select></body></html>');
    const store = new Map([['occhat.mode', 'true'], ['occhat.settings', JSON.stringify({ dir: '/home/u/code/p' })]]);
    const streams = [];
    const status = new Map();
    class ES { constructor(u) { this.url = u; this.closed = false; streams.push(this); } close() { this.closed = true; } emit(e) { if (!this.closed && this.onmessage) this.onmessage({ data: JSON.stringify(e) }); } }
    ES.CLOSED = 2;
    const web = { showWeb: 0, title: 'web · hello', busy: false, unread: 0 };
    const replies = [];
    Object.assign(globalThis, {
        window, document, localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, v) },
        requestAnimationFrame: (f) => setTimeout(f, 0), EventSource: ES, CustomEvent: window.CustomEvent || class { constructor(t, o) { this.type = t; this.detail = o && o.detail; } },
        fetch: async (u, o) => {
            const url = String(u);
            if (url === '/api/oc/status') return jsonRes({ enabled: true, hint: null });
            if (url === '/api/oc/chats/status') return jsonRes({ chats: JSON.parse(o.body).ids.filter((id) => status.has(id)).map((id) => ({ id, ...status.get(id) })) });
            return jsonRes({});
        },
    });
    window.addEventListener('lmdash:chat-reply', (ev) => replies.push(ev.detail.id));
    window.ChatHost = { isNewChat: () => true, adoptOc() {}, updateOc() {}, forgetOc() {}, newChat() {}, showWeb() { web.showWeb += 1; }, webState: () => web };
    await import(`../ui/occhat/index.js?convs=${Math.random()}`);
    await new Promise((r) => setTimeout(r, 20));
    return { window, document, streams, status, replies, web };
}
const jsonRes = (o) => ({ ok: true, status: 200, json: async () => o });
const tick = () => new Promise((r) => setTimeout(r, 15));
const snap = (id, busy, title) => ({ type: 'lldash.snapshot', chat: { id, title, dir: '/home/u/code/p' }, state: { ...M.initial(`ses_${id[0]}`), busy, status: busy ? 'busy' : 'idle' } });

test('several conversations: a switcher tab each (and the web chat); an idle one off screen gives up its stream, a working one keeps it', async () => {
    const p = await bootConvs();
    const A = 'a'.repeat(32), B = 'b'.repeat(32);
    p.window.OcChat.show({ id: A, dir: '/home/u/code/p', title: 'alpha' });
    p.streams[0].emit(snap(A, false, 'alpha'));
    await tick();
    const sw = p.document.getElementById('chat-switcher');
    assert.ok(sw && !sw.hidden, 'the switcher shows once there are two conversations');
    assert.deepStrictEqual([...sw.querySelectorAll('[data-conv]')].map((b) => b.getAttribute('data-conv')), ['web', A]);
    p.window.OcChat.show({ id: B, dir: '/home/u/code/q', title: 'beta' });
    p.streams[1].emit(snap(B, false, 'beta'));
    await tick();
    assert.strictEqual(p.streams[0].closed, true, 'A is idle and off screen: its stream closed');
    assert.strictEqual(p.streams[1].closed, false);
    assert.strictEqual(sw.querySelector('[aria-selected="true"]').getAttribute('data-conv'), B);
    // A starts working (a lab wake, say): the status poll sees it and its stream opens again; it streams off screen
    p.status.set(A, { busy: true });
    p.window.OcChat.decorateHistory();
    await tick();
    const a2 = p.streams[2];
    assert.ok(a2 && a2.url.endsWith(`${A}/events`) && !a2.closed, 'A streams again');
    a2.emit(snap(A, true, 'alpha'));
    await tick();
    assert.match(sw.querySelector(`[data-conv="${A}"]`).textContent, /working/);
    a2.emit({ type: 'session.status', properties: { sessionID: 'ses_a', status: { type: 'idle' } } });
    await tick();
    assert.match(sw.querySelector(`[data-conv="${A}"]`).textContent, /1 new/, 'its reply came off screen');
    assert.deepStrictEqual(p.replies, [A]);
    assert.strictEqual(a2.closed, true, 'idle again: the stream goes');
    // back to A: on screen, read; the web tab goes to the web chat
    sw.querySelector(`[data-conv="${A}"]`).click();
    await tick();
    assert.strictEqual(sw.querySelector('[aria-selected="true"]').getAttribute('data-conv'), A);
    assert.doesNotMatch(sw.querySelector(`[data-conv="${A}"]`).textContent, /new/);
    assert.ok(p.streams.length === 4 && !p.streams[3].closed, 'on screen: a stream again');
    sw.querySelector('[data-conv="web"]').click();
    assert.strictEqual(p.web.showWeb, 1);
    p.window.OcChat.leave();
});

// I (the tablet's memory, 12-07): a long transcript draws its newest 150 entries; "show earlier" adds 200 at a time
test('a long transcript draws only its newest entries, with a "show earlier" that adds more', async () => {
    const { renderView, TRANSCRIPT_WINDOW } = await load();
    const r = root();
    const parts = Array.from({ length: 400 }, (_, i) => ({ id: `x${i}`, type: 'text', text: `answer ${i}` }));
    let redraws = 0;
    const o = { chat: CHAT, redraw: () => { redraws += 1; } };
    renderView(r, st(parts), o);
    assert.strictEqual(TRANSCRIPT_WINDOW, 150);
    assert.strictEqual(r.querySelectorAll('.oc-text').length, 150);
    assert.match(r.querySelector('.oc-text').textContent, /^answer 250/, 'the newest ones (401 entries: the user message and answers 0-249 are not drawn)');
    const more = r.querySelector('[data-oc-earlier]');
    assert.strictEqual(more.textContent, 'show 200 earlier (251 not shown)');
    more.click();
    assert.strictEqual(redraws, 1);
    renderView(r, st(parts), o);
    assert.strictEqual(r.querySelectorAll('.oc-text').length, 350);
    renderView(r, st(parts), { ...o, chat: { ...CHAT, id: 'z'.repeat(32) } });
    assert.strictEqual(r.querySelectorAll('.oc-text').length, 150, 'another chat starts at the newest again');
});
