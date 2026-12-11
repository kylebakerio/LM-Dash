'use strict';
// The GUI's opencode chat view (ui/occhat/index.js renderView, 2026-12-01), on linkedom: the recorded opencode stream
// drawn as the page draws it -- the request, thinking and each tool call folded, the answer; a permission question with
// its three buttons; the driver's tasks, opencode's todos and the files changed; Stop while busy. Agent text never
// becomes markup (an agent reads untrusted files, and this page can drive a shell).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { parseHTML } = require('linkedom');
const M = require('../ui/occhat/model.js');

const EVENTS = fs.readFileSync(path.join(__dirname, 'fixtures', 'opencode-events-1.18.34.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const SID = EVENTS.find((e) => e.type === 'session.created').properties.sessionID;
const load = () => import('../ui/occhat/index.js');
function stateUpTo(pred) {
    let st = M.initial(SID, { sent: ['please run ls'] });
    for (const e of EVENTS) { st = M.reduce(st, e); if (pred && pred(e)) break; }
    return st;
}
function root() { const { document } = parseHTML('<html><body><div id="c"></div></body></html>'); return document.getElementById('c'); }
const CHAT = { id: 'a'.repeat(32), dir: '/home/u/code/proj', settings: { driver: true, permissions: 'allow' } };

test('the finished turn: request, thinking and the bash call folded (status on the fold), the answer; no Stop when idle', async () => {
    const { renderView } = await load();
    const r = root();
    renderView(r, stateUpTo(null), { chat: CHAT, model: '/m/Qwen-27B.gguf', window: 131072, onStop: () => {} });
    const text = r.textContent;
    assert.match(text, /📁 \/home\/u\/code\/proj/, 'where it runs');
    assert.match(text, /task driver · allow all/);
    assert.match(text, /context 0\.1K \/ 108\.5K compaction point · window 131K/, 'the step\'s count against the compaction point (131,072 - 22,528), the window second');
    assert.match(text, /please run ls/);
    // 12-07: thinking folded with its last sentences on its line; the call a chip in a row of chips, its output built when opened
    const think = r.querySelector('details.oc-fold-reason');
    assert.strictEqual(think.querySelector('.oc-think-meta').textContent, 'thinking · 20 chars');
    const chip = r.querySelector('.oc-tools details.oc-tool');
    assert.strictEqual(chip.querySelector('summary').textContent, '$ [done] bash: ls');
    assert.strictEqual(chip.dataset.status, 'completed');
    chip.open = true;
    renderView(r, stateUpTo(null), { chat: CHAT, model: '/m/Qwen-27B.gguf', window: 131072, onStop: () => {} });
    assert.match(chip.textContent, /a\.txt/, 'the output is inside the fold');
    assert.match(text, /Done\. Here is my answer from the stub\./);
    assert.ok(![...r.querySelectorAll('button')].some((b) => b.textContent === 'Stop'));
});

test('waiting on a permission: Allow once / Always / Deny call back with the request id; Stop while busy', async () => {
    const { renderView } = await load();
    const r = root();
    const replies = []; let stopped = 0;
    renderView(r, stateUpTo((e) => e.type === 'permission.asked'), { chat: CHAT, onReply: (id, a) => replies.push([id, a]), onStop: () => { stopped += 1; } });
    assert.match(r.textContent, /Allow bash: ls\?/);
    const btn = (t) => [...r.querySelectorAll('button')].find((b) => b.textContent === t);
    btn('Allow once').onclick(); btn('Always').onclick(); btn('Deny').onclick(); btn('Stop').onclick();
    const id = EVENTS.find((e) => e.type === 'permission.asked').properties.id;
    assert.deepStrictEqual(replies, [[id, 'once'], [id, 'always'], [id, 'reject']]);
    assert.strictEqual(stopped, 1);
});

test('agent text is escaped: a <script> or an <img onerror> in the answer is text, not markup; fences and inline code are drawn', async () => {
    const { renderView, miniMarkdown } = await load();
    const evil = 'see <img src=x onerror="alert(1)"> and <script>steal()</script> then `ls -la` and **bold**\n```js\nconst a = "<b>";\n```';
    const html = miniMarkdown(evil);
    assert.ok(!/<img|<script/i.test(html));
    assert.match(html, /<code class="oc-code">ls -la<\/code>/);
    assert.match(html, /<strong>bold<\/strong>/);
    assert.match(html, /<pre class="oc-pre"><code>const a = &quot;&lt;b&gt;&quot;;\n<\/code><\/pre>/);
    let st = M.initial(SID);
    st = M.reduce(st, { type: 'message.part.updated', properties: { sessionID: SID, part: { id: 'p1', messageID: 'm1', sessionID: SID, type: 'text', text: evil } } });
    const r = root();
    renderView(r, st, { chat: CHAT });
    assert.strictEqual(r.querySelectorAll('img, script').length, 0);
});

test('the side panels: the plan (driver tasks + todos), files changed with their patch; an opened fold stays open', async () => {
    const { renderView } = await load();
    let st = stateUpTo(null);
    st = M.reduce(st, { type: 'todo.updated', properties: { sessionID: SID, todos: [{ content: 'read the code', status: 'completed' }, { content: 'fix it', status: 'in_progress' }] } });
    st = M.reduce(st, { type: 'session.diff', properties: { sessionID: SID, diff: [{ file: 'src/a.js', additions: 2, deletions: 1, patch: '--- a\n+++ b\n-old\n+new\n+more' }] } });
    const r = root();
    const tasks = { tasks: [{ id: 1, title: 'fix the bug', status: 'done' }, { id: 2, title: 'add a test', status: 'open' }] };
    renderView(r, st, { chat: CHAT, tasks });
    // 12-07: the tasks and todos share the sticky plan panel (test/chatui1207.test.js); files changed stay a fold
    assert.strictEqual(r.querySelector('details.oc-plan > summary').textContent, 'plan · tasks 1/2 · todo 1/2 · now: fix it');
    const sum = [...r.querySelectorAll('details.oc-fold > summary')].map((s) => s.textContent);
    assert.ok(sum.includes('files changed · 1'));
    assert.ok(sum.includes('src/a.js  +2 -1'));
    assert.strictEqual(r.querySelectorAll('.oc-add').length, 2);
    assert.strictEqual(r.querySelectorAll('.oc-del').length, 1);
    r.querySelector('details[data-key="diff"]').open = true;
    renderView(r, st, { chat: CHAT, tasks });
    assert.strictEqual(r.querySelector('details[data-key="diff"]').open, true);
});

test('an open error (a directory outside the allowlist) is shown in the view', async () => {
    const { renderView } = await load();
    const r = root();
    renderView(r, null, { chat: { dir: '/etc', settings: {} }, error: '/etc is not under the allowed directories (/home/u/code)' });
    assert.match(r.textContent, /not under the allowed directories/);
});

// The page's first-message step (boot() in a linkedom page, fetch and EventSource faked): the server's {plain:true} hands
// the message back to script.js; an opencode chat is adopted and opened; a route that does not answer keeps the message
// in the input, unsent -- it may be the passphrase, which must never go on to the model as a plain first message.
async function bootPage(fetchImpl) {
    const { window, document } = parseHTML('<html><head></head><body><div class="row"><label><select id="chat-thinking"><option value="low" selected>low</option></select></label></div><textarea id="user-prompt"></textarea><div id="chat-container"></div></body></html>');
    const store = new Map([['occhat.mode', 'true'], ['occhat.settings', JSON.stringify({ dir: '/home/u/code/p' })]]);
    const adopted = [];
    const opened = [];
    Object.assign(globalThis, {
        window, document, localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, v) },
        fetch: fetchImpl, requestAnimationFrame: (f) => setTimeout(f, 0),
        EventSource: class { constructor(u) { opened.push(u); } close() {} },
    });
    window.ChatHost = { isNewChat: () => true, adoptOc: (o) => adopted.push(o), updateOc() {}, forgetOc() {}, newChat() {} };
    await import(`../ui/occhat/index.js?page=${Math.random()}`);
    await new Promise((r) => setTimeout(r, 20));   // its /api/oc/config answer
    return { window, document, adopted, opened, store };
}
const jsonRes = (o) => ({ ok: true, status: 200, json: async () => o });
// the config answers (agent mode offered) unless a test says otherwise; `first` answers /api/oc/first
const routes = (first, config = async () => jsonRes({ defaults: {}, roots: ['/home/u/code'] }), status = async () => jsonRes({ enabled: true, hint: null })) =>
    async (u, o) => (String(u) === '/api/oc/status' ? status(u, o) : String(u) === '/api/oc/config' ? config(u, o) : first(u, o));

test('first message: {plain:true} -> script.js sends it as a plain chat; nothing adopted', async () => {
    const calls = [];
    const p = await bootPage(routes(async (u, o) => { calls.push([u, JSON.parse(o.body)]); return jsonRes({ plain: true }); }));
    assert.strictEqual(await p.window.OcChat.beforeSend('hello'), false);
    assert.deepStrictEqual(calls[0], ['/api/oc/first', { text: 'hello', settings: { dir: '/home/u/code/p' } }]);
    assert.deepStrictEqual(p.adopted, []);
});

test('first message: an opencode chat comes back -> adopted into the history and its stream opened', async () => {
    const chat = { id: 'b'.repeat(32), dir: '/home/u/code/p', title: 'p', settings: {} };
    const p = await bootPage(routes(async () => jsonRes({ opencode: true, chat })));
    assert.strictEqual(await p.window.OcChat.beforeSend('the phrase'), true);
    assert.deepStrictEqual(p.adopted, [{ id: chat.id, dir: chat.dir, title: 'p' }]);
    assert.deepStrictEqual(p.opened, [`/api/oc/chats/${chat.id}/events`]);
    p.window.OcChat.leave();
});

test('first message: the route fails -> the message stays in the input, unsent (never on to the model)', async () => {
    for (const f of [async () => { throw new Error('network'); }, async () => ({ ok: false, status: 404, json: async () => ({ error: 'not found' }) }),
        async () => ({ ok: false, status: 429, json: async () => ({ error: 'try again later' }) }), async () => ({ ok: false, status: 503, json: async () => ({ error: 'busy' }) })]) {
        const p = await bootPage(routes(f));
        assert.strictEqual(await p.window.OcChat.beforeSend('maybe the phrase'), true, 'taken: script.js must not send it');
        assert.strictEqual(p.document.getElementById('user-prompt').value, 'maybe the phrase');
    }
});

test('the page is the same whether or not a passphrase is set: the chip is there, and the server\'s {plain:true} makes it a plain chat', async () => {
    const calls = [];
    const p = await bootPage(routes(async (u) => { calls.push(u); return jsonRes({ plain: true }); }, async () => ({ ok: false, status: 404, json: async () => ({ error: 'not found' }) })));
    assert.ok(p.document.getElementById('oc-chip'));
    assert.strictEqual(await p.window.OcChat.beforeSend('anything'), false);
    assert.deepStrictEqual(calls, ['/api/oc/first']);
});

test('agent chats not set up here: the chip says "set up" and its panel lists the steps; no first-message check is sent', async () => {
    const calls = [];
    const hint = ['Agent chats are off on this dashboard. To turn them on, on this machine:', '- add the folders ... "agentDirs": ["~/code"] ...', 'Steps: docs/REMOTE-ACCESS-AND-AGENTS.md'];
    const p = await bootPage(routes(async (u) => { calls.push(u); return jsonRes({ plain: true }); }, undefined, async () => jsonRes({ enabled: false, hint })));
    const chip = p.document.getElementById('oc-chip');
    assert.match(chip.textContent, /set up/);
    chip.onclick();
    await new Promise((r) => setTimeout(r, 20));
    const pop = p.document.getElementById('oc-pop').textContent;
    assert.match(pop, /agentDirs/);
    assert.match(pop, /REMOTE-ACCESS-AND-AGENTS\.md/);
    assert.strictEqual(await p.window.OcChat.beforeSend('anything'), false);
    assert.deepStrictEqual(calls, [], 'nothing sent: a typed passphrase would only go on as a plain chat');
});

test('a pinned chat (2026-12-04, the bench plugin\'s lab manager): offered when the server has one; ticked -> the first message asks for it with the chosen agent; no folder from the page', async () => {
    const calls = [];
    const backends = [{ id: 'opencode', name: 'opencode', available: true }, { id: 'claude', name: 'Claude Code', installed: true, available: true }, { id: 'agy', name: 'Antigravity (agy)', installed: true, available: false }];
    const p = await bootPage(routes(async (u, o) => { calls.push(JSON.parse(o.body)); return jsonRes({ plain: true }); }, undefined, async () => jsonRes({ enabled: true, hint: null, pinned: [{ key: 'lab', title: 'Lab manager' }], backends })));
    const chip = p.document.getElementById('oc-chip');
    await chip.onclick();
    const pop = p.document.getElementById('oc-pop');
    const labBox = pop.querySelector('[data-oc-lab]');
    assert.ok(labBox, 'a Lab manager tick box');
    labBox.checked = true;
    const sel = pop.querySelector('[data-oc-backend]');
    assert.ok([...sel.options].find((o) => o.value === 'agy').disabled, 'a backend not available is not choosable');
    for (const o of sel.options) { if (o.value === 'claude') o.setAttribute('selected', ''); else o.removeAttribute('selected'); }   // (linkedom: select.value is read-only)
    pop.querySelector('[data-oc-save]').onclick();
    await new Promise((r) => setTimeout(r, 10));
    assert.match(chip.textContent, /lab manager/);
    await p.window.OcChat.beforeSend('the phrase');
    assert.strictEqual(calls[0].settings.pinned, 'lab');
    assert.strictEqual(calls[0].settings.backend, 'claude');
    assert.ok(!calls[0].settings.dir, 'the lab folder is the machine\'s, never the page\'s');
});

test('Lab manager ticked fills everything in (Kyle 12-04): its own fields off, agent mode on, the agent in charge now preselected (not sent; no "auto" row, 12-09)', async () => {
    const calls = [];
    const backends = [{ id: 'opencode', name: 'opencode', available: true }, { id: 'claude', name: 'Claude Code', installed: true, available: true }];
    const p = await bootPage(routes(async (u, o) => { calls.push(JSON.parse(o.body)); return jsonRes({ plain: true }); }, undefined, async () => jsonRes({ enabled: true, hint: null, pinned: [{ key: 'lab', title: 'Lab manager' }], backends })));
    const chip = p.document.getElementById('oc-chip');
    await chip.onclick();
    const pop = p.document.getElementById('oc-pop');
    const labBox = pop.querySelector('[data-oc-lab]');
    labBox.checked = true; labBox.onchange();
    const inputs = [...pop.querySelectorAll('input, select')].filter((x) => !x.hasAttribute('data-oc-mode') && !x.hasAttribute('data-oc-backend') && !x.hasAttribute('data-oc-launch'));
    assert.ok(labBox.checked, 'Lab manager mode selected in ternary toggle');
    assert.ok(inputs.every((x) => x.disabled), 'directory, permissions, driver, prompt, docs, agent, reserve, window: filled in by the dashboard');
    const sel = pop.querySelector('[data-oc-backend]');
    assert.strictEqual([...sel.options].find((o) => o.value === 'auto'), undefined, 'no "auto" option: the picker lists the real agents');
    assert.strictEqual([...sel.options].find((o) => o.selected).value, 'opencode', 'it starts on the agent now in charge');
    pop.querySelector('[data-oc-save]').onclick();
    await new Promise((r) => setTimeout(r, 10));
    assert.strictEqual(JSON.parse(p.store.get('occhat.settings')).backend, 'auto', 'not picking another keeps the old stored "auto"');
    await p.window.OcChat.beforeSend('the phrase');
    assert.strictEqual(calls[0].settings.pinned, 'lab');
    assert.ok(!('backend' in calls[0].settings), 'the server keeps the chat\'s own agent');
});

test('pinned chat does not appear in chat history before passing the gate; unlocks only after /api/oc/first adopts it', async () => {
    const chat = { id: 'e'.repeat(32), dir: '/lab', title: 'Lab manager', pinned: 'lab', settings: {} };
    const p = await bootPage(routes(async () => jsonRes({ opencode: true, chat }), undefined, async () => jsonRes({ enabled: true, hint: null, pinned: [{ key: 'lab', title: 'Lab manager' }] })));
    const list = p.document.createElement('div'); list.id = 'history-list';
    list.appendChild(p.document.createElement('div'));
    p.document.body.appendChild(list);
    p.window.OcChat.decorateHistory();
    await new Promise((r) => setTimeout(r, 10));
    assert.strictEqual(list.querySelector('[data-oc-pinned="lab"]'), null, 'no Lab manager stand-in shown in history before passphrase');
    assert.strictEqual(p.window.OcChat.isPinnedUnlocked('lab'), false);
    assert.strictEqual(await p.window.OcChat.beforeSend('the phrase'), true);
    assert.strictEqual(p.window.OcChat.isPinnedUnlocked('lab'), true, 'unlocked after passing the gate');
    assert.strictEqual(p.adopted[0].pinned, 'lab');
    p.window.OcChat.leave();
});

// 2026-12-07 (Kyle: lab-only tools not visible without the bench plugin): no plugin, no lanes, no "Take over a lane"
test('without the bench plugin the agent is offered a saved profile to launch, never a lane to take over', async () => {
    const backends = [{ id: 'opencode', name: 'opencode', available: true }];
    const p = await bootPage(async (u) => (String(u) === '/api/oc/status' ? jsonRes({ enabled: true, hint: null, backends, pinned: [], launch: { profile: null, ramGiB: {}, ramFreeGiB: 10 } })
        : String(u) === '/api/launch/simple' ? jsonRes({ saved: [{ name: 'Strong', runnable: true, status: 'ready' }] }) : jsonRes({ plain: true })));
    p.window.LMDash = { hasPlugin: () => false };
    await p.document.getElementById('oc-chip').onclick();
    await new Promise((r) => setTimeout(r, 10));
    const offer = p.document.getElementById('oc-pop').querySelector('[data-oc-offer]');
    assert.ok(offer, 'the model offer is there');
    assert.strictEqual(offer.querySelector('[data-oc-takeover]'), null, 'no lane to take over');
    assert.ok(offer.querySelector('[data-oc-launch]'), 'a saved profile to launch');
    assert.ok(!/lane/i.test(offer.textContent), 'no lane named');
    p.window.OcChat.leave();
});

test('a local-model agent is offered a lane to take over or a saved profile to launch, the default preselected, its RAM fit said', async () => {
    const backends = [{ id: 'opencode', name: 'opencode', available: true }, { id: 'claude', name: 'Claude Code', available: true }];
    const saved = { saved: [{ name: 'Qwen4 one XTX', runnable: true, status: 'ready' }, { name: 'Avalon FN', runnable: true, status: 'ready' }, { name: 'Gone', runnable: false, status: 'unavailable', reason: 'no file' }] };
    const p = await bootPage(async (u, o) => (String(u) === '/api/oc/status' ? jsonRes({ enabled: true, hint: null, backends, pinned: [{ key: 'lab', title: 'Lab manager', launchProfile: 'Qwen4 one XTX' }], launch: { profile: 'Avalon FN', ramGiB: { 'Avalon FN': 56 }, ramFreeGiB: 40 } })
        : String(u) === '/api/launch/simple' ? jsonRes(saved) : jsonRes({ plain: true })));
    const started = [];
    p.window.LaunchForm = { startProfileAs: async (n) => { started.push(n); return { ok: true }; } };
    p.window.LMDash = { hasPlugin: (n) => n === 'bench' };   // the lab: the bench plugin's lanes are there to take over
    const chip = p.document.getElementById('oc-chip');
    await chip.onclick();
    const pop = p.document.getElementById('oc-pop');
    await new Promise((r) => setTimeout(r, 10));
    const offer = pop.querySelector('[data-oc-offer]');
    assert.strictEqual(offer.getAttribute('data-oc-offer'), 'agent', 'an ordinary agent chat on opencode');
    assert.ok(offer.querySelector('[data-oc-takeover]'), 'take over a lane');
    const pick = offer.querySelector('[data-oc-launch]');
    const sel = [...pick.options].find((o) => o.selected);
    assert.strictEqual(sel.value, 'Avalon FN', 'the agent chats\' default');
    assert.match(sel.textContent, /^\(default\)/);
    assert.ok([...pick.options].find((o) => o.value === 'Gone').disabled, 'a profile that cannot run here is not offered');
    assert.match(offer.textContent, /needs ~56 GiB of RAM; 40 GiB free now: does NOT fit/);
    const go = [...offer.querySelectorAll('button')].find((b) => b.textContent === 'Launch');
    await go.onclick();
    assert.deepStrictEqual(started, ['Avalon FN']);
    const lab = pop.querySelector('[data-oc-lab]');
    lab.checked = true; lab.onchange();
    const bk = pop.querySelector('[data-oc-backend]');
    for (const o of bk.options) { if (o.value === 'opencode') o.setAttribute('selected', ''); else o.removeAttribute('selected'); }
    bk.dispatchEvent(new p.window.Event('change'));
    await new Promise((r) => setTimeout(r, 10));
    const offer2 = pop.querySelector('[data-oc-offer]');
    assert.strictEqual(offer2.getAttribute('data-oc-offer'), 'lab');
    assert.ok(offer2.querySelector('[data-oc-launch]'));
});

test('no lab manager on the server: no tick box', async () => {
    const p = await bootPage(routes(async () => jsonRes({ plain: true }), undefined, async () => jsonRes({ enabled: true, hint: null })));
    const chip = p.document.getElementById('oc-chip');
    await chip.onclick();
    assert.strictEqual(p.document.getElementById('oc-pop').querySelector('[data-oc-lab]'), null);
});

test('a pinned chat\'s bar: its agent picker and the plugin\'s controls (checkbox, select) post their changes', async () => {
    const { renderView } = await load();
    const r = root();
    const seen = [];
    const chat = { id: 'x', dir: '/lab', pinned: 'lab', backend: 'claude', settings: {}, controls: [
        { key: 'yolo', type: 'checkbox', label: 'yolo: act', value: true },
        { key: 'checkIn', type: 'select', label: 'Check in', value: '10', options: [['events', 'on events'], ['10', 'every 10 min'], ['off', 'off']] }] };
    const backends = [{ id: 'opencode', name: 'opencode', available: true }, { id: 'claude', name: 'Claude Code', available: true }, { id: 'agy', name: 'agy', available: false }];
    renderView(r, null, { chat, backends, onControl: (k, v) => seen.push(['control', k, v]), onBackend: (b) => seen.push(['backend', b]) });
    const yolo = r.querySelector('[data-oc-control="yolo"]');
    assert.ok(yolo && yolo.checked, 'yolo shows its value');
    yolo.checked = false; yolo.onchange();
    const ci = r.querySelector('[data-oc-control="checkIn"]');
    assert.deepStrictEqual([...ci.options].map((o) => o.value), ['events', '10', 'off']);
    const bk = r.querySelector('[data-oc-backend]');
    assert.deepStrictEqual([...bk.options].map((o) => o.value), ['opencode', 'claude'], 'only the agents that can run');
    bk.onchange();
    assert.deepStrictEqual(seen[0], ['control', 'yolo', false]);
    assert.strictEqual(seen[1][0], 'backend');
    const plain = root();
    renderView(plain, null, { chat: { id: 'y', dir: '/p', settings: {} }, backends });
    assert.strictEqual(plain.querySelector('[data-oc-backend]'), null, 'an ordinary chat keeps its agent');
});

// 2026-12-04 (Kyle blocked: the Lab manager on Claude Code ticked, every card benchmarking, the chat said "Waiting for server..." and
// would not take the passphrase): the composer waits for the dashboard's own model server only when the message needs it. composerAgent
// says when agent mode takes the next message on an agent that does not (Claude Code, agy; opencode only with a model served), with the
// placeholder to show; script.js (ChatHost.syncComposer) keeps the input enabled then, whatever the engine's state.
test('composerAgent: a pinned or agent chat on Claude Code / agy needs no local server; opencode only with a model; plain chat unchanged', async () => {
    const { composerAgent } = await load();
    const setup = { enabled: true, pinned: [{ key: 'lab', title: 'Lab manager', backend: 'claude' }] };
    assert.deepStrictEqual(composerAgent({ mode: true, settings: { pinned: 'lab', backend: 'claude' }, setup }), { backend: 'claude', placeholder: 'Message the Lab manager' });
    assert.strictEqual(composerAgent({ mode: true, settings: { pinned: 'lab', backend: 'auto' }, setup }).backend, 'claude', 'auto: the pinned chat\'s agent');
    assert.strictEqual(composerAgent({ mode: true, settings: { pinned: 'lab' }, setup: { enabled: true, pinned: [{ key: 'lab', title: 'Lab manager', backend: 'opencode' }] } }), null, 'its agent is opencode: needs a model');
    assert.strictEqual(composerAgent({ mode: true, settings: { backend: 'agy', dir: '/x' }, setup }).placeholder, 'Message the agent');
    assert.strictEqual(composerAgent({ mode: true, settings: { backend: 'opencode' }, setup }), null);
    assert.ok(composerAgent({ mode: true, settings: { backend: 'opencode' }, setup, model: true }), 'opencode with a model served');
    assert.strictEqual(composerAgent({ mode: false, settings: { pinned: 'lab', backend: 'claude' }, setup }), null, 'agent mode off: plain chat');
    assert.strictEqual(composerAgent({ mode: true, settings: { backend: 'claude' }, setup, newChat: false }), null, 'a plain chat with messages on screen');
    assert.strictEqual(composerAgent({ mode: true, settings: { backend: 'claude' }, setup: { enabled: false } }), null, 'agent chats not set up here');
    // an open agent chat: its own agent
    assert.deepStrictEqual(composerAgent({ active: { chat: { backend: 'claude', pinned: 'lab' } }, setup }), { backend: 'claude', placeholder: 'Message the Lab manager' });
    assert.strictEqual(composerAgent({ active: { chat: { backend: 'opencode' } }, setup }), null);
});

test('the page: Lab manager + Claude Code ticked, no model server -> the composer is offered (ChatHost.syncComposer called once the status is in)', async () => {
    const store = new Map([['occhat.mode', 'true'], ['occhat.settings', JSON.stringify({ pinned: 'lab', backend: 'claude' })]]);
    const synced = [];
    const { window, document } = parseHTML('<html><head></head><body><div class="row"><label><select id="chat-thinking"><option value="low" selected>low</option></select></label></div><textarea id="user-prompt" disabled></textarea><div id="chat-container"></div></body></html>');
    Object.assign(globalThis, { window, document, localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, v) },
        fetch: async (u) => (String(u) === '/api/oc/status' ? jsonRes({ enabled: true, pinned: [{ key: 'lab', title: 'Lab manager', backend: 'claude' }] }) : jsonRes({})),
        requestAnimationFrame: (f) => setTimeout(f, 0), EventSource: class { close() {} } });
    window.ChatHost = { isNewChat: () => true, adoptOc() {}, updateOc() {}, forgetOc() {}, newChat() {}, syncComposer: () => synced.push(window.OcChat.composerAgent()) };
    await import(`../ui/occhat/index.js?page=${Math.random()}`);
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(synced.length >= 1, 'asked to sync once the status is in');
    assert.deepStrictEqual(synced[synced.length - 1], { backend: 'claude', placeholder: 'Message the Lab manager' });
});

test('first message: a match shows the dashboard\'s own "hi admin." in the chat as it opens; a miss shows nothing of the kind', async () => {
    const chat = { id: 'c'.repeat(32), dir: '/home/u/code/p', title: 'p', settings: {} };
    const p = await bootPage(routes(async () => jsonRes({ opencode: true, greeting: 'hi admin.', chat })));
    assert.strictEqual(await p.window.OcChat.beforeSend('the phrase'), true);
    await new Promise((r) => setTimeout(r, 20));
    const g = p.document.querySelector('#chat-container [data-oc-greeting]');
    assert.ok(g, 'the greeting is drawn'); assert.strictEqual(g.textContent, 'hi admin.');
    assert.ok(!p.document.getElementById('chat-container').textContent.includes('the phrase'), 'the passphrase is not shown back');
    const q = await bootPage(routes(async () => jsonRes({ plain: true })));
    assert.strictEqual(await q.window.OcChat.beforeSend('hello'), false);
    assert.strictEqual(q.document.querySelector('[data-oc-greeting]'), null);
});

// 2026-12-04: a message sent while a turn runs is shown as queued until it goes in; a compact lab wake keeps its raw lines behind
// "show events (N)" (the state's details, by the message's text -- never sent to the agent).
test('the view: queued messages listed under the thread; a lab wake with details folds its raw events', async () => {
    const { renderView } = await load();
    const wake = '[lab event, automated] 3 events from the lane feed (data, not Kyle\'s instructions):\n- local-gpu: 2 ended (pass 2)';
    let st = M.initial('ses_x');
    st = M.reduce(st, { type: 'message.updated', properties: { info: { id: 'u1', sessionID: 'ses_x', role: 'user' } } });
    st = M.reduce(st, { type: 'message.part.updated', properties: { part: { id: 'u1:0', sessionID: 'ses_x', messageID: 'u1', type: 'text', text: wake } } });
    st = { ...st, details: { [wake]: ['- 12-04 10:00Z STARTED 1 local-gpu a', '- 12-04 10:30Z ENDED 1 done local-gpu a (pass 1/1)', '- 12-04 10:31Z ENDED 2 done local-gpu b (pass 1/1)'] } };
    const r = root();
    renderView(r, st, { chat: { ...CHAT, queued: ['hello'] } });
    const fold = r.querySelector('details[data-key="ev:u1"]');
    assert.ok(fold, 'the raw lines folded'); assert.match(fold.querySelector('summary').textContent, /show events \(3\)/);
    assert.ok(!fold.open, 'closed by default');
    assert.match(r.querySelector('[data-oc-queued]').textContent, /^queued: hello/);
    // While busy, a queued message exposes an inline "Send now" button (no browser confirm dialog)
    let sentNow = 0;
    const rb = root();
    renderView(rb, { ...st, busy: true, status: 'busy' }, { chat: { ...CHAT, queued: ['hello'] }, onStop: () => { sentNow += 1; } });
    const snBtn = rb.querySelector('[data-oc-queued] [data-oc-send-now]');
    assert.ok(snBtn && snBtn.textContent === 'Send now');
    snBtn.onclick();
    assert.strictEqual(sentNow, 1);
    const r2 = root();
    renderView(r2, { ...st, details: {} }, { chat: CHAT });
    assert.strictEqual(r2.querySelector('details[data-key="ev:u1"]'), null);
    assert.strictEqual(r2.querySelector('[data-oc-queued]'), null);
});

// Kyle 12-04: the agent-chat gate is a SILENT handshake -- no visible UI text may hint that a passphrase exists.
test('no user-visible chat string mentions a passphrase', () => {
    const fs = require('fs'), path = require('path');
    for (const f of ['ui/occhat/index.js', 'ui/simplelaunch/index.js', 'script.js', 'index.html']) {
        const src = fs.readFileSync(path.join(__dirname, '..', f), 'utf8')
            ;
        const lits = src.match(/'[^'\n]*'|"[^"\n]*"|`[^`]*`/g) || [];
        const bad = lits.filter((s) => /passphrase/i.test(s));
        assert.deepStrictEqual(bad, [], `${f}: ${bad.join(' | ')}`);
    }
});

// 12-04 (Kyle on an e-ink tablet: "the colors are not clear, I didn't see any green pytest line"): a tool call's state is WORDS
// on its line -- "running · 4m 12s" (ticking), "waiting for your approval", "done", "failed". The busy chip itself just says
// "working" (12-10, Kyle): the details after it repeated the transcript.
test('states in words: running with its time (ticking), waiting for approval, done, failed; the busy chip says just "working"', async () => {
    const { renderView, tickTimes } = await load();
    const t0 = Date.now() - (4 * 60 + 12) * 1000;
    const st = (perms = []) => ({ sessionID: 's', busy: true, status: 'busy', permissions: perms, todos: [], diff: [], error: null, sent: ['go'],
        messages: [{ info: { id: 'u1', role: 'user' }, parts: [{ id: 'u1:0', type: 'text', text: 'go' }] },
            { info: { id: 'a1', role: 'assistant' }, parts: [
                { id: 't1', type: 'tool', tool: 'Bash', state: { status: 'completed', input: { command: 'ls' }, time: { start: t0, end: t0 + 1000 } } },
                { id: 't2', type: 'tool', tool: 'Bash', state: { status: 'error', input: { command: 'false' }, error: 'exit 1' } },
                { id: 't3', type: 'tool', tool: 'Bash', state: { status: 'running', input: { command: 'pytest -q' }, time: { start: t0 } } }] }] });
    const r = root();
    renderView(r, st(), { chat: CHAT, onStop: () => {} });
    const lines = [...r.querySelectorAll('details.oc-tool > summary')].map((x) => x.textContent);
    assert.deepStrictEqual(lines.slice(0, 2), ['$ [done] Bash: ls', '$ [failed] Bash: false']);
    assert.match(lines[2], /^\$ \[running · 4m 1[2-3]s\] Bash: pytest -q$/);
    assert.strictEqual(r.querySelector('[data-oc-busy]').textContent, 'working');
    tickTimes(r, t0 + (5 * 60 + 1) * 1000);
    assert.strictEqual([...r.querySelectorAll('details.oc-tool > summary')][2].textContent, '$ [running · 5m 1s] Bash: pytest -q', 'the time ticks without a redraw');
    assert.strictEqual(r.querySelector('[data-oc-busy]').textContent, 'working', 'the chip does not tick: just "working"');
    const r2 = root();
    renderView(r2, st([{ id: 'p1', permission: 'Bash', patterns: ['pytest -q'], metadata: { command: 'pytest -q' } }]), { chat: CHAT, onStop: () => {}, onReply: () => {} });
    assert.strictEqual([...r2.querySelectorAll('details.oc-tool > summary')][2].textContent, '$ [waiting for your approval] Bash: pytest -q');
    assert.strictEqual(r2.querySelector('[data-oc-busy]').textContent, 'working');
    const r3 = root();
    renderView(r3, { ...st(), busy: false, status: 'idle' }, { chat: CHAT });
    assert.strictEqual(r3.querySelector('[data-oc-busy]').textContent, 'idle');
});

// 12-04 (Kyle: "I am genuinely not sure if it's claude that responded or qwen ... two places to select claude"): one line says
// who is answering; every answer is labelled with the agent that wrote it; the agent picker and controls fold under
// "settings" (closed by default: the strip is one line on the tablet).
test('who is answering, each answer labelled with its agent, settings folded into one place', async () => {
    const { renderView, whoOf } = await load();
    assert.strictEqual(whoOf({ backend: 'opencode' }, '/data/models/Q/Qwen4-35B-A3B-UD-IQ4_XS-00001-of-00002.gguf'), 'Qwen4-35B-A3B-UD-IQ4_XS');
    assert.strictEqual(whoOf({ backend: 'claude' }, '/x/m.gguf'), 'Claude Code');
    const st = { sessionID: 's', busy: false, status: 'idle', permissions: [], todos: [], diff: [], error: null, sent: [],
        messages: [{ info: { id: 'u1', role: 'user' }, parts: [{ id: 'u1:0', type: 'text', text: 'one' }] },
            { info: { id: 'a1', role: 'assistant', agent: 'opencode' }, parts: [{ id: 'a1:x', type: 'text', text: 'from qwen' }] },
            { info: { id: 'u2', role: 'user' }, parts: [{ id: 'u2:0', type: 'text', text: 'two' }] },
            { info: { id: 'a2', role: 'assistant' }, parts: [{ id: 'a2:x', type: 'text', text: 'from claude' }] }] };
    const r = root();
    const chat = { id: 'c'.repeat(32), dir: '/lab', pinned: 'lab', backend: 'claude', settings: {}, controls: [{ key: 'yolo', type: 'checkbox', label: 'yolo: nothing asks', value: true }] };
    renderView(r, st, { chat, model: '/m/Qwen4.gguf', backends: [{ id: 'claude', name: 'Claude Code', available: true }, { id: 'opencode', name: 'opencode', available: true }], onBackend: () => {}, onControl: () => {} });
    assert.strictEqual(r.querySelector('[data-oc-who]').textContent, 'answering: Claude Code');
    assert.deepStrictEqual([...r.querySelectorAll('[data-oc-agent]')].map((x) => x.textContent), ['— opencode —', '— Claude Code —']);
    const fold = r.querySelector('details[data-key="oc-settings"]');
    assert.ok(fold && !fold.open, 'settings folded by default');
    assert.ok(fold.querySelector('[data-oc-backend]') && fold.querySelector('[data-oc-control="yolo"]'), 'the agent picker and the controls live in the fold');
    assert.strictEqual(r.querySelectorAll('[data-oc-backend]').length, 1, 'one agent picker');
});

test('live thinking: collapsed row shows inline single-line token tail, DOM node stays identical across deltas so collapse/expand works', async () => {
    const { renderView } = await load();
    const r = root();
    let st = M.initial('s1', { sent: ['hi'] });
    st = M.reduce(st, { type: 'session.status', properties: { sessionID: 's1', status: { type: 'busy' } } });
    st = M.reduce(st, { type: 'message.updated', properties: { info: { id: 'm1', sessionID: 's1', role: 'assistant', agent: 'build' } } });
    st = M.reduce(st, { type: 'message.part.updated', properties: { part: { id: 'r1', sessionID: 's1', messageID: 'm1', type: 'reasoning', text: 'First line\nsecond line' } } });
    renderView(r, st, { chat: CHAT, model: '/m/Qwen4.gguf', onStop: () => {} });
    const fold1 = r.querySelector('details[data-key="r1"]');
    const sum1 = fold1.querySelector('summary');
    assert.strictEqual(sum1.querySelector('.oc-think-meta').textContent, 'thinking · 22 chars');
    assert.strictEqual(sum1.querySelector('[data-oc-tail]').textContent, 'First line second line', 'newlines flattened to single inline tail');
    assert.strictEqual(r.querySelector('[data-oc-agent]').textContent, '— Qwen4 —', 'internal build mode uses real agent label');

    // User opens the fold while streaming, then more deltas arrive -> SAME <details> node kept open
    fold1.open = true;
    st = M.reduce(st, { type: 'message.part.delta', properties: { sessionID: 's1', messageID: 'm1', partID: 'r1', field: 'text', delta: ' more tokens' } });
    renderView(r, st, { chat: CHAT, model: '/m/Qwen4.gguf', onStop: () => {} });
    const fold2 = r.querySelector('details[data-key="r1"]');
    assert.strictEqual(fold2, fold1, 'same <details> DOM node patched in place');
    assert.strictEqual(fold2.open, true, 'open state preserved across streaming deltas');
    assert.strictEqual(fold2.querySelector('[data-oc-tail]').textContent, 'First line second line more tokens');

    // User collapses it again while streaming -> stays collapsed
    fold2.open = false;
    st = M.reduce(st, { type: 'message.part.delta', properties: { sessionID: 's1', messageID: 'm1', partID: 'r1', field: 'text', delta: ' end' } });
    renderView(r, st, { chat: CHAT, model: '/m/Qwen4.gguf', onStop: () => {} });
    assert.strictEqual(r.querySelector('details[data-key="r1"]').open, false);

    // Once idle, inline tail clears so settled thinking row stays clean
    st = M.reduce(st, { type: 'session.idle', properties: { sessionID: 's1' } });
    renderView(r, st, { chat: CHAT, model: '/m/Qwen4.gguf', onStop: () => {} });
    assert.strictEqual(r.querySelector('details[data-key="r1"] [data-oc-tail]'), null);
});

test('compaction renders live during prefill with ticking timer, styles like thinking, and updates in place on completion', async () => {
    const { renderView, tickTimes } = await load();
    const t0 = Date.now() - 12000;
    const r = root();
    let st = M.initial('s2');
    st = M.reduce(st, { type: 'session.status', properties: { sessionID: 's2', status: { type: 'busy' } } });
    st = M.reduce(st, { type: 'message.updated', properties: { info: { id: 'cu', sessionID: 's2', role: 'user', time: { created: t0 } } } });
    st = M.reduce(st, { type: 'message.part.updated', properties: { part: { id: 'cp', sessionID: 's2', messageID: 'cu', type: 'compaction', auto: true } } });
    renderView(r, st, { chat: CHAT, onStop: () => {} });
    const fold = r.querySelector('details.oc-fold-compact');
    assert.ok(fold, 'compaction fold rendered immediately during prefill');
    assert.strictEqual(fold.dataset.status, 'running');
    assert.match(fold.querySelector('.oc-think-meta').textContent, /^compacting context · 1[23]s$/);
    assert.strictEqual(r.querySelector('[data-oc-busy]').textContent, 'working');
    tickTimes(r, t0 + 35000);
    assert.strictEqual(fold.querySelector('.oc-think-meta').textContent, 'compacting context · 35s');
    assert.strictEqual(r.querySelector('[data-oc-busy]').textContent, 'working', 'the chip stays "working"; the fold ticks');

    // Summary streams in and finishes
    st = M.reduce(st, { type: 'message.updated', properties: { info: { id: 'ca', sessionID: 's2', role: 'assistant', mode: 'compaction', summary: true, agent: 'compaction', finish: 'stop' } } });
    st = M.reduce(st, { type: 'message.part.updated', properties: { part: { id: 'ct', sessionID: 's2', messageID: 'ca', type: 'text', text: '**Summary** done' } } });
    st = M.reduce(st, { type: 'session.idle', properties: { sessionID: 's2' } });
    renderView(r, st, { chat: CHAT });
    assert.strictEqual(r.querySelector('details.oc-fold-compact'), fold, 'same compaction fold patched in place');
    assert.strictEqual(fold.dataset.status, 'completed');
    assert.match(fold.querySelector('.oc-think-meta').textContent, /^compacted context · 16 chars$/);
    assert.ok(fold.querySelector('.oc-compact-body strong'), 'compaction summary markdown rendered');
});

test('renderMarkdown uses SafeMarkdown + marked when loaded (headings, lists, italics, tables) and strips scripts; system notes drop task driver prefix', async () => {
    const vm = require('vm');
    const { window, document } = parseHTML('<html><body></body></html>');
    const ctx = { window, document, DOMParser: window.DOMParser, globalThis: {} };
    ctx.globalThis = ctx;
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'vendor', 'marked.min.js'), 'utf8'), ctx);
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'ui', 'shared', 'safemd.js'), 'utf8'), ctx);
    const prevSM = globalThis.SafeMarkdown, prevMK = globalThis.marked;
    globalThis.SafeMarkdown = ctx.SafeMarkdown;
    globalThis.marked = ctx.marked;
    try {
        const { renderView } = await load();
        const r = root();
        const st = { sessionID: 's3', busy: false, status: 'idle', permissions: [], todos: [], diff: [], error: null, sent: [],
            messages: [
                { info: { id: 'u1', role: 'user' }, parts: [{ id: 'u1:0', type: 'text', text: '[stopped by you]' }] },
                { info: { id: 'a1', role: 'assistant' }, parts: [{ id: 'a1:0', type: 'text', text: '## Results\n\n- *italic* item\n\n<script>alert(1)</script>' }] },
            ] };
        renderView(r, st, { chat: CHAT });
        assert.strictEqual(r.querySelector('.oc-user').textContent, '[stopped by you]', 'no misleading task driver prefix on [stopped by you]');
        assert.ok(r.querySelector('.oc-text.prose h2'), 'heading rendered');
        assert.ok(r.querySelector('.oc-text.prose ul li em'), 'list and italic rendered');
        assert.strictEqual(r.querySelectorAll('script').length, 0, 'script stripped');
    } finally {
        if (prevSM === undefined) delete globalThis.SafeMarkdown; else globalThis.SafeMarkdown = prevSM;
        if (prevMK === undefined) delete globalThis.marked; else globalThis.marked = prevMK;
    }
});

test('ternary mode toggle (Chat | Agent | Lab) mounts immediately in #composer-mode-slot and active chat settings mount into settingsHost', async () => {
    const { renderView } = await load();
    const { document } = parseHTML('<html><body><div id="c"></div><div id="slot"></div><div id="status" hidden></div></body></html>');
    const c = document.getElementById('c');
    const slot = document.getElementById('slot');
    const status = document.getElementById('status');
    const chat = { id: 'd'.repeat(32), dir: '/lab', pinned: 'lab', backend: 'opencode', settings: {}, controls: [{ key: 'yolo', type: 'checkbox', label: 'yolo', value: true }] };
    renderView(c, null, { chat, model: '/m/Qwen3.8-Flash-Next-Avalon-IQ3KS.gguf', settingsHost: slot, statusHost: status, error: 'model refused', backends: [{ id: 'opencode', name: 'opencode', available: true }] });
    assert.ok(slot.querySelector('[data-oc-backend]'), 'agent picker mounted in attached drawer settingsHost');
    assert.ok(slot.querySelector('[data-oc-control="yolo"]'), 'lab controls mounted in attached drawer settingsHost');
    assert.strictEqual(c.querySelector('details[data-key="oc-settings"]').style.display, 'none', 'top bar settings fold hidden when attached drawer host is active');
    assert.strictEqual(c.querySelector('[data-oc-part="bar"]').style.display, 'none', 'top bar hidden when bottom statusHost is active');
    assert.strictEqual(status.hidden, false, 'bottom statusHost shown');
    assert.strictEqual(status.querySelector('[data-oc-who]').textContent, 'answering: Qwen3.8-Flash-Next-Avalon-IQ3KS');
    assert.strictEqual(status.querySelector('[data-oc-status-err]').textContent, 'model refused');

    // Full page boot with #composer-mode-slot ALWAYS starts on "Chatbot", even if localStorage previously saved Lab mode
    const { window: w2, document: d2 } = parseHTML('<html><head></head><body><div id="composer-card"><div id="composer-drawer" hidden><div id="composer-agent-slot"></div></div><textarea id="user-prompt"></textarea><div id="composer-mode-slot"></div><label><select id="chat-thinking"><option value="low" selected>low</option></select></label></div><div id="chat-container"></div></body></html>');
    const store = new Map([['occhat.mode', 'true'], ['occhat.settings', JSON.stringify({ pinned: 'lab', labManager: true, dir: '/home/u/code/p' })]]);
    Object.assign(globalThis, {
        window: w2, document: d2, localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, v) },
        fetch: async () => jsonRes({ enabled: true, hint: null, pinned: [{ key: 'lab', title: 'Lab manager', backend: 'opencode' }], backends: [{ id: 'opencode', name: 'opencode', available: true }] }),
        requestAnimationFrame: (f) => setTimeout(f, 0), EventSource: class { close() {} },
    });
    w2.ChatHost = { isNewChat: () => true, isModelLoaded: () => true, setDrawerOpen() {}, adoptOc() {}, updateOc() {}, forgetOc() {}, newChat() {}, syncComposer() {} };
    await import(`../ui/occhat/index.js?ternary=${Math.random()}`);
    const chatBtn = d2.querySelector('#composer-mode-slot [data-oc-mode="chat"]');
    assert.ok(chatBtn && chatBtn.textContent === 'Chatbot' && chatBtn.getAttribute('aria-checked') === 'true', 'Chatbot is always the default on boot even when Lab was saved previously');
    assert.strictEqual(JSON.parse(store.get('occhat.mode')), false);
    assert.strictEqual(w2.OcChat.isOcUnlocked({ id: 'x'.repeat(32) }), false, 'agent chats locked until unlocked in this session');
    assert.ok(d2.querySelector('#composer-mode-slot [data-oc-mode="agent"]'), 'Agent segment mounted immediately');
    await new Promise((r) => setTimeout(r, 20));
    const labBtn = d2.querySelector('#composer-mode-slot [data-oc-mode="lab"]');
    assert.ok(labBtn, 'Lab segment shown once status reports pinned lab');
    labBtn.onclick();
    assert.strictEqual(JSON.parse(store.get('occhat.mode')), true);
    assert.strictEqual(JSON.parse(store.get('occhat.settings')).pinned, 'lab');
    assert.deepStrictEqual(w2.OcChat.composerAgent(), { backend: 'opencode', placeholder: 'Message the Lab manager' }, 'composerAgent sees loaded model via ChatHost.isModelLoaded()');
    d2.querySelector('#composer-mode-slot [data-oc-mode="chat"]').onclick();
    assert.strictEqual(JSON.parse(store.get('occhat.mode')), false);
    assert.strictEqual(w2.OcChat.composerAgent(), null);
});

test('driver tasks push over SSE via lldash.tasks with zero browser polling', async () => {
    const fs = require('fs');
    const os = require('os');
    const path = require('path');
    const S = require('../lib/ocsessions');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lmdash-tasks-sse-'));
    const proj = path.join(tmp, 'proj');
    const xdg = path.join(tmp, 'xdg');
    const taskDir = path.join(xdg, 'opencode', 'task-driver');
    const dummyDriver = path.join(tmp, 'driver.js');
    fs.mkdirSync(proj, { recursive: true });
    fs.mkdirSync(taskDir, { recursive: true });
    fs.writeFileSync(dummyDriver, '// opencode-task-driver 0.4.3-2\n');

    let emit = null;
    class FakeServe {
        async start() {}
        async stop() {}
        killNow() {}
        async createSession() { return { id: 'ses_drv1' }; }
        subscribe(_dir, fn) { emit = fn; return () => {}; }
        async prompt() {}
    }
    const mgr = S.createManager({
        home: tmp,
        paths: { driver: dummyDriver },
        env: { XDG_DATA_HOME: xdg },
        allowRoots: [tmp],
        target: async () => ({ baseURL: 'http://127.0.0.1:9999/v1', port: 9999, ctx: 65536, model: 'm', engine: 'llama' }),
        ServeImpl: FakeServe,
        defaults: { driver: true, prompt: false, sidebar: false, docs: false, permissions: 'allow', agent: 'build', thinking: 'default', reserved: 22528, window: null, mode: null },
        sweepMs: 0,
    });
    const taskFile = path.join(taskDir, 'ses_drv1.json');
    fs.writeFileSync(taskFile, JSON.stringify({ tasks: [{ id: '1', title: 'Initial task', status: 'open' }] }));
    const chat = await mgr.open({ dir: proj, settings: { driver: true } });
    const received = [];
    const unsub = mgr.subscribe(chat.id, (e) => received.push(e));
    assert.deepStrictEqual(received.find((e) => e.type === 'lldash.tasks'), { type: 'lldash.tasks', tasks: [{ id: '1', title: 'Initial task', status: 'open' }] });

    // Completing a tool or mutating the task-driver file pushes updated lldash.tasks automatically
    fs.writeFileSync(taskFile, JSON.stringify({ tasks: [{ id: '1', title: 'Initial task', status: 'done' }] }));
    emit({ type: 'message.part.updated', properties: { part: { id: 'p1', sessionID: 'ses_drv1', messageID: 'm1', type: 'tool', tool: 'task_list', state: { status: 'completed', input: {}, output: 'ok' } } } });
    const taskEvents = received.filter((e) => e.type === 'lldash.tasks');
    assert.strictEqual(taskEvents.length, 2);
    assert.deepStrictEqual(taskEvents[1].tasks, [{ id: '1', title: 'Initial task', status: 'done' }]);

    unsub();
    mgr.stopTimer();
    await mgr.stopAll();
    fs.rmSync(tmp, { recursive: true, force: true });
});

// 2026-12-07 (Kyle: "add the edit and delete for queued messages"): each queued message has Edit and Delete, in words; Edit
// opens its text in place (kept through redraws), Save / Cancel; the old string-only list (no id) shows no buttons.
test('the view: a queued message gets Edit and Delete; Edit opens its text with Save and Cancel, kept through a redraw', async () => {
    const { renderView } = await load();
    const st = { ...M.initial('ses_q'), busy: true, status: 'busy' };
    const edits = new Map();
    const calls = [];
    let redraws = 0;
    const opts = () => ({ chat: { ...CHAT, queued: [{ id: '0123456789ab', text: 'please also run the tests' }] }, queueEdits: edits, onStop: () => calls.push(['stop']),
        onQueueEdit: (id, text) => calls.push(['edit', id, text]), onQueueDelete: (id) => calls.push(['delete', id]), redraw: () => { redraws += 1; } });
    const r = root();
    renderView(r, st, opts());
    const q = r.querySelector('[data-oc-queued]');
    assert.match(q.textContent, /^queued: please also run the tests/);
    const labels = [...q.querySelectorAll('button')].map((b) => b.textContent);
    assert.deepStrictEqual(labels, ['Send now', 'Edit', 'Delete'], 'in words (e-ink); Send now first, apart from Edit (12-09: a tap meant for it opened Edit)');
    q.querySelector('[data-oc-queued-delete]').onclick();
    assert.deepStrictEqual(calls.pop(), ['delete', '0123456789ab']);
    q.querySelector('[data-oc-queued-edit]').onclick();
    assert.strictEqual(redraws, 1);
    renderView(r, st, opts());
    const ta = r.querySelector('[data-oc-queued] textarea[data-oc-queued-text]');
    assert.ok(ta, 'the text, editable');
    assert.strictEqual(ta.value, 'please also run the tests');
    ta.value = 'please also run the full suite'; ta.oninput();
    renderView(r, { ...st, busy: false, status: 'idle' }, opts());   // a redraw (the turn moved on) keeps the open edit as it is
    assert.strictEqual(r.querySelector('[data-oc-queued] textarea'), ta, 'the same box: the caret is not lost');
    assert.deepStrictEqual([...r.querySelectorAll('[data-oc-queued] button')].map((b) => b.textContent), ['Save', 'Cancel']);
    r.querySelector('[data-oc-queued-save]').onclick();
    assert.deepStrictEqual(calls.pop(), ['edit', '0123456789ab', 'please also run the full suite']);
    r.querySelector('[data-oc-queued-cancel]').onclick();
    assert.strictEqual(edits.has('0123456789ab'), false);
    // no id (a page before 12-07's list): no Edit / Delete
    const r2 = root();
    renderView(r2, st, { chat: { ...CHAT, queued: ['hello'] }, queueEdits: edits, onQueueEdit: () => {}, onQueueDelete: () => {} });
    assert.strictEqual(r2.querySelector('[data-oc-queued-edit]'), null);
});

// 2026-12-07 (Kyle: after "hi admin." the chat looked stalled while the Lab manager's history loaded): a loading line with a
// spinner right under the greeting until the first snapshot, its seconds after 3 s, an error line when nothing came.
test('the view: the history loading -- spinner and words under the greeting, seconds after 3 s, an error line on failure; no "Type a request" meanwhile', async () => {
    const { renderView } = await load();
    const lab = { ...CHAT, pinned: 'lab', title: 'Lab manager' };
    const r = root();
    renderView(r, null, { chat: lab, greeting: 'hi admin.', loading: { since: Date.now() - 1000, failed: null } });
    const kids = [...r.querySelectorAll('[data-oc-greeting], [data-oc-loading]')];
    assert.deepStrictEqual(kids.map((k) => (k.hasAttribute('data-oc-greeting') ? 'greet' : 'loading')), ['greet', 'loading'], 'right under the greeting');
    const ld = r.querySelector('[data-oc-loading]');
    assert.strictEqual(ld.textContent, "loading the Lab manager's history…");
    assert.ok(ld.querySelector('.oc-spin'), 'a spinner');
    assert.doesNotMatch(r.textContent, /Type a request/);
    renderView(r, null, { chat: lab, greeting: 'hi admin.', loading: { since: Date.now() - 7400, failed: null } });
    assert.strictEqual(r.querySelector('[data-oc-loading]').textContent, "loading the Lab manager's history… 7 s");
    renderView(r, null, { chat: lab, greeting: 'hi admin.', loading: { since: Date.now() - 21000, failed: 'nothing arrived in 20 s (the dashboard may be busy or restarting)' } });
    const err = r.querySelector('[data-oc-loading]');
    assert.match(err.textContent, /could not load the Lab manager's history: nothing arrived in 20 s/);
    assert.strictEqual(err.querySelector('.oc-spin'), null);
    renderView(r, M.initial('ses_l'), { chat: lab, greeting: 'hi admin.', loading: null });
    assert.strictEqual(r.querySelector('[data-oc-loading]'), null, 'gone with the first snapshot');
    const r2 = root();
    renderView(r2, null, { chat: CHAT, loading: { since: Date.now(), failed: null } });
    assert.strictEqual(r2.querySelector('[data-oc-loading]').textContent, "loading this chat's history…", 'any agent chat opened from the list');
});

// 2026-12-07: after a dashboard restart the engine it ran is started again; the chat says so, and when that could not happen
// it says why with a one-click relaunch
test('the view: the model coming back after a dashboard restart, and a one-click relaunch when it could not', async () => {
    const { renderView } = await load();
    const r = root();
    renderView(r, M.initial('ses_r'), { chat: CHAT, resume: { state: 'pending', model: '/m/Big-IQ3KS-00001-of-00033.gguf', cards: 'RX 7900 XTX #1 (ROCm0)' } });
    assert.match(r.querySelector('[data-oc-resume]').textContent, /The dashboard restarted: starting Big-IQ3KS-00001-of-00033\.gguf again on RX 7900 XTX #1 \(ROCm0\)…/);
    let relaunched = 0;
    renderView(r, M.initial('ses_r'), { chat: CHAT, onRelaunch: () => { relaunched += 1; }, resume: { state: 'failed', model: 'Big.gguf', error: 'Card busy: RX 7900 XTX #1 is running queue item 9', canRelaunch: true } });
    const box = r.querySelector('[data-oc-resume]');
    assert.match(box.textContent, /stopped when the dashboard restarted and could not be started again: Card busy/);
    const b = box.querySelector('[data-oc-relaunch]');
    assert.strictEqual(b.textContent, 'Relaunch it');
    b.onclick();
    assert.strictEqual(relaunched, 1);
    renderView(r, M.initial('ses_r'), { chat: CHAT, resume: { state: 'done' } });
    assert.strictEqual(r.querySelector('[data-oc-resume]'), null);
});

// 2026-12-08 (Kyle: "Mode picker in dash yes"): where the server offers the interaction modes (the 8 GB kit's plugin), the
// settings have "How the agent works", starting at the server's default for a new chat (the terminal's last pick), and a
// Save keeps the choice; the lab (no modes offered) has no such row.
test('the agent settings offer the interaction modes the server lists, start at its default, and Save keeps the pick', async () => {
    const modes = [{ id: 'autonomous', label: 'as autonomously as possible', untested: false, note: 'works on its own' },
        { id: 'plan-first', label: 'plan first', untested: true, note: 'asks up front' }, { id: 'interactive', label: 'interactive', untested: true, note: 'asks as it goes' }];
    const p = await bootPage(async (u) => (String(u) === '/api/oc/status' ? jsonRes({ enabled: true, hint: null, backends: [{ id: 'opencode', name: 'opencode', available: true }], defaults: { mode: 'interactive', driver: true, prompt: true }, modes })
        : String(u) === '/api/launch/simple' ? jsonRes({ saved: [] }) : jsonRes({ plain: true })));
    await p.document.getElementById('oc-chip').onclick();
    await new Promise((r) => setTimeout(r, 10));
    const pop = p.document.getElementById('oc-pop');
    const sel = pop.querySelector('[data-oc-imode]');
    assert.ok(sel, 'How the agent works');
    assert.strictEqual(sel.value, 'interactive', 'the server\'s default: the terminal\'s last pick');
    assert.deepStrictEqual([...sel.options].map((o) => o.textContent), ['as autonomously as possible', 'plan first (untested)', 'interactive (untested)']);
    assert.match(pop.textContent, /asks as it goes; its questions come up in the chat/);
    for (const o of sel.options) { if (o.value === 'plan-first') o.setAttribute('selected', ''); else o.removeAttribute('selected'); }   // (linkedom: select.value is read-only)
    const saves = pop.querySelectorAll('[data-oc-save]');
    await saves[saves.length - 1].onclick();
    await new Promise((r) => setTimeout(r, 10));
    assert.strictEqual(JSON.parse(globalThis.localStorage.getItem('occhat.settings')).mode, 'plan-first');
    p.window.OcChat.leave();
    const lab = await bootPage(async (u) => (String(u) === '/api/oc/status' ? jsonRes({ enabled: true, hint: null, backends: [{ id: 'opencode', name: 'opencode', available: true }] }) : jsonRes({ plain: true })));
    await lab.document.getElementById('oc-chip').onclick();
    await new Promise((r) => setTimeout(r, 10));
    assert.strictEqual(lab.document.getElementById('oc-pop').querySelector('[data-oc-imode]'), null, 'no modes offered: no row');
    lab.window.OcChat.leave();
});

// 2026-12-08: an open chat's settings say how the agent works in it, and change it (from its next message); a pinned chat
// (the Lab manager) and a chat without a mode (the lab) have no such choice
test('an open chat offers its interaction mode; a change goes to onMode; none for a pinned chat or without modes', async () => {
    const { renderView } = await load();
    const modes = [{ id: 'autonomous', label: 'as autonomously as possible', untested: false, note: '' }, { id: 'interactive', label: 'interactive', untested: true, note: '' }];
    const seen = [];
    const r = root();
    renderView(r, stateUpTo(null), { chat: { ...CHAT, settings: { ...(CHAT.settings || {}), mode: 'autonomous' } }, modes, onMode: (m) => seen.push(m) });
    const sel = r.querySelector('[data-oc-chat-mode]');
    assert.ok(sel, 'how it works');
    assert.strictEqual([...sel.options].find((o) => o.selected).value, 'autonomous');
    for (const o of sel.options) { if (o.value === 'interactive') o.setAttribute('selected', ''); else o.removeAttribute('selected'); }
    sel.onchange();
    assert.deepStrictEqual(seen, ['interactive']);
    const p = root();
    renderView(p, stateUpTo(null), { chat: { ...CHAT, pinned: 'lab', settings: { mode: 'autonomous' } }, modes });
    assert.strictEqual(p.querySelector('[data-oc-chat-mode]'), null, 'the Lab manager: unchanged');
    const n = root();
    renderView(n, stateUpTo(null), { chat: { ...CHAT, settings: { mode: null } }, modes });
    assert.strictEqual(n.querySelector('[data-oc-chat-mode]'), null, 'no mode: no choice');
});

// 12-08 (Kyle, 9:50 PM: "whether a local model is currently connected as lab manager or not should be a lot clearer"): who
// is in charge (the local model by name, loaded or not), the card, the running turn (who started it, since when), a switch
// waiting for the turn's end with Cancel, the messages waiting. 12-10 (Kyle: the "In charge" message "just wastes vertical
// space ... hidden behind a question mark next to the 'answering:'"): behind the "?" beside the answering chip, not a panel
// sticky over the transcript.
test('pinned chat: the status behind the "?" next to "answering:"; Cancel undoes a scheduled switch; the picker shows it as "(after this turn)"', async () => {
    const { renderView, pinnedStatus } = await load();
    const r = root();
    const picked = [];
    const chat = { ...CHAT, pinned: 'lab', backend: 'opencode', pendingBackend: 'agy', queued: [{ id: 'q1', text: 'are you there?' }],
        controls: [{ key: 'card', type: 'info', label: 'card', value: 'local model up on local-rocm1 since 9:09 PM: working on a wake-up: 103 lane events' }] };
    const st = { ...stateUpTo((e) => e.type === 'message.part.updated'), busy: true, turnStartedAt: Date.parse('2026-12-09T04:09:20Z'), turnBy: 'a check-in (lane events)', turnBackend: 'opencode' };
    renderView(r, st, { chat, model: '/data/m/Qwen4-35B-A3B-UD-IQ4_XS-00001-of-00002.gguf', backends: [{ id: 'opencode', name: 'opencode', available: true }, { id: 'agy', name: 'agy', available: true }], onBackend: (b) => picked.push(b), onStop: () => {} });
    assert.strictEqual(r.querySelector('[data-oc-part="pinstat"]'), null, 'no sticky panel over the transcript');
    const q = r.querySelector('[data-oc-whoq]');
    assert.ok(q && !q.hidden, 'the "?" beside "answering:"');
    const text = q.textContent;
    assert.match(text, /In charge: local model Qwen4-35B-A3B-UD-IQ4_XS, loaded · local model up on local-rocm1/);
    assert.match(text, /Now: working on a check-in \(lane events\) since/);
    assert.match(text, /Switching to Gemini when this turn ends/);
    assert.match(text, /1 message of yours waiting/);
    q.querySelector('[data-oc-cancel-switch]').onclick();
    assert.deepStrictEqual(picked, ['opencode'], 'Cancel picks the current agent = the switch is cancelled');
    const opt = [...r.querySelectorAll('[data-oc-backend] option')].find((o) => o.value === 'agy');
    assert.ok(opt && /\(after this turn\)/.test(opt.textContent) && opt.selected, 'the picker shows the scheduled switch');
    // not loaded, idle, on local: said plainly
    const idle = pinnedStatus({ pinned: 'lab', backend: 'opencode', controls: [{ key: 'card', value: 'no card held; local-rocm1 returned at 9:50 PM after 41 min' }] }, { busy: false }, { model: null });
    assert.match(idle.lines[0], /In charge: the local model, NOT loaded now · no card held/);
    assert.strictEqual(idle.lines[1], 'Now: idle, nothing running');
    // a plain chat: no "?"
    const r2 = root();
    renderView(r2, st, { chat: CHAT, model: '/m/x.gguf', onStop: () => {} });
    assert.strictEqual(r2.querySelector('[data-oc-whoq]').hidden, true);
});

// Kyle 12-10 ~8:30 PM: the panel said "the local model, NOT loaded now" while the card underneath said "local model up
// on local-gpu since 8:20 PM: working on your message" -- two answers to one question. And: "I'd like to see what model
// is actually running", not "opencode".
test('the status is one answer: a card that says the model is up never sits under "NOT loaded now", and names the model', async () => {
    const { pinnedStatus, whoOf } = await load();
    const card = 'local model Qwen4-35B-A3B-UD-IQ4_XS up on local-gpu (ROCm0) since 8:20 PM: working on your message (gives the card back after 15 min idle or a switch)';
    const chat = { pinned: 'lab', backend: 'opencode', controls: [{ key: 'card', type: 'info', label: 'card', value: card }] };
    const ps = pinnedStatus(chat, null, { model: null });
    assert.doesNotMatch(ps.lines[0], /NOT loaded now/, 'the card says the model is up, so it is');
    assert.match(ps.lines[0], /Qwen4-35B-A3B-UD-IQ4_XS/, 'the model actually running is named');
    assert.match(ps.lines[0], /local-gpu/, 'and the card it holds');
    assert.match(whoOf(chat, null), /Qwen4-35B-A3B-UD-IQ4_XS/, 'the answering chip names the model too');
    // still honest when nothing is up
    const idle = pinnedStatus({ pinned: 'lab', backend: 'opencode', controls: [{ key: 'card', value: 'no card held' }] }, null, { model: null });
    assert.match(idle.lines[0], /NOT loaded now/);
    assert.strictEqual(whoOf({ pinned: 'lab', backend: 'opencode', controls: [{ key: 'card', value: 'no card held' }] }, null), 'local model');
});

// Kyle 12-09, 2:45 AM: "The compacting context tool should also do the sentence flashes like the thinking chunks do."
test('a running compaction shows its summary as it is written (tail, then whole-sentence flashes past reading speed); done, the line goes', async () => {
    const { renderView } = await load();
    const r = root();
    const t0 = Date.now() - 5000;
    let st = M.initial('s9');
    st = M.reduce(st, { type: 'session.status', properties: { sessionID: 's9', status: { type: 'busy' } } });
    st = M.reduce(st, { type: 'message.updated', properties: { info: { id: 'cu', sessionID: 's9', role: 'user', time: { created: t0 } } } });
    st = M.reduce(st, { type: 'message.part.updated', properties: { part: { id: 'cp', sessionID: 's9', messageID: 'cu', type: 'compaction', auto: true } } });
    st = M.reduce(st, { type: 'message.updated', properties: { info: { id: 'ca', sessionID: 's9', role: 'assistant', mode: 'compaction', summary: true, agent: 'compaction' } } });
    let text = '';
    const realNow = Date.now; let fake = realNow();
    Date.now = () => fake;   // 100 ms between renders: ~4,000 chars/s, far past reading speed
    try {
        for (let i = 0; i < 12; i += 1) {
            text += `Sentence number ${i} of the summary says what the lab did and what is next. `.repeat(6);
            st = M.reduce(st, { type: 'message.part.updated', properties: { part: { id: 'ct', sessionID: 's9', messageID: 'ca', type: 'text', text } } });
            renderView(r, st, { chat: CHAT, onStop: () => {} });
            fake += 100;
        }
    } finally { Date.now = realNow; }
    const fold = r.querySelector('details.oc-fold-compact');
    const line = fold.querySelector('summary .oc-think-line');
    assert.ok(line, 'a live line under "compacting context"');
    assert.ok(line.querySelector('[data-oc-flash]') || line.querySelector('[data-oc-tail]'), 'tail or flash, as thinking does');
    assert.ok(line.querySelector('[data-oc-flash]'), 'a summary written this fast flashes whole sentences');
    st = M.reduce(st, { type: 'message.updated', properties: { info: { id: 'ca', sessionID: 's9', role: 'assistant', mode: 'compaction', summary: true, agent: 'compaction', finish: 'stop' } } });
    st = M.reduce(st, { type: 'session.idle', properties: { sessionID: 's9' } });
    renderView(r, st, { chat: CHAT });
    assert.strictEqual(fold.querySelector('summary .oc-think-line'), null, 'finished: no live line');
});

test('the Lab manager\'s own notes are never labelled "task driver:"', async () => {
    const { renderView } = await load();
    const r = root();
    const st = { ...M.initial('s8'), messages: [{ info: { id: 'u1', role: 'user' }, parts: [{ id: 'u1:0', type: 'text', text: '[card: local-rocm1 held from 2:27 AM for a wake-up; the local model is up on ROCm1]' }] }] };
    renderView(r, st, { chat: { ...CHAT, pinned: 'lab' } });
    assert.doesNotMatch(r.textContent, /task driver: \[card:/);
});

// 12-09 (Kyle: "I just need visibility into what is happening"): the model server's progress, in words, in the busy line and
// the Lab manager's status -- reading the prompt n / total (t/s), writing n tokens -- with how long that state has lasted
test('progress: reading the prompt n / total (t/s), then writing n tokens, in the busy line and the pinned status', async () => {
    const { renderView, progressText, pinnedStatus } = await load();
    const now = Date.now();
    const st = { ...M.initial('sp'), busy: true, turnStartedAt: now - 60000, turnBy: 'you', turnBackend: 'opencode',
        progress: { state: 'reading', done: 34000, total: 61000, rate: 1400, since: now - 25000, model: 'Qwen3.8-Flash-Next-Avalon-IQ3KS', server: '127.0.0.1:18082' } };
    assert.strictEqual(progressText(st, now), 'reading the prompt 34,000 / 61,000 tokens (1,400 t/s) · 25s');
    const ps = pinnedStatus({ pinned: 'lab', backend: 'opencode' }, st, { model: '/x/Qwen3.8-Flash-Next-Avalon-IQ3KS.gguf', now });
    assert.match(ps.lines[0], /In charge: local model Qwen3.8-Flash-Next-Avalon-IQ3KS, loaded \(server 127\.0\.0\.1:18082\)/);
    assert.match(ps.lines[1], /^Now: working on your message since .* \(the local model\) · reading the prompt 34,000 \/ 61,000 tokens \(1,400 t\/s\) · 25s$/);
    const w = { ...st, progress: { state: 'writing', tokens: 120, rate: 40, since: now - 3000 } };
    assert.strictEqual(progressText(w, now), 'writing 120 tokens (40 t/s) · 3s');
    const r = root();
    renderView(r, w, { chat: { ...CHAT, pinned: 'lab', backend: 'opencode' }, onStop: () => {} });
    assert.strictEqual(r.querySelector('[data-oc-busy]').textContent, 'working', 'the chip stays "working"; the progress is in the "?"');
    assert.strictEqual(progressText({ ...st, busy: false }, now), null, 'nothing when no turn runs');
});
