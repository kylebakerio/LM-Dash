'use strict';
// The Lab agent picker and the agent in plain words, 2026-12-09 (Kyle on his phone: "What does auto mean? Why is there an auto
// option? How can I tell whether a local model is active or not? Why is it on Claude?"). The picker lists the real agents (Claude
// Code, Gemini, the local model by name) and starts on the one in charge now; the status names that agent as the dashboard has
// it (the chat's live one, not the configured default), so the Effort chip and the picker follow it.
const test = require('node:test');
const assert = require('node:assert');
const { parseHTML } = require('linkedom');

const load = () => import('../ui/occhat/index.js');
const jsonRes = (o) => ({ ok: true, status: 200, json: async () => o });
const PROFILE = 'opt · Qwen4-35B-A3B UD-IQ4_XS · 128k · KV q8_0 · MTP · effort high · 1 XTX';
const BACKENDS = [{ id: 'opencode', name: 'opencode', available: true }, { id: 'claude', name: 'Claude Code', available: true }, { id: 'agy', name: 'Antigravity (agy)', available: true }];

async function boot({ settings = {}, pinned = [{ key: 'lab', title: 'Lab manager', backend: 'opencode', launchProfile: PROFILE }], modelLoaded = false } = {}) {
    const { window, document } = parseHTML('<html><head></head><body><div class="row"><label><select id="chat-thinking"><option value="low" selected>low</option></select></label></div><textarea id="user-prompt"></textarea><div id="chat-container"></div></body></html>');
    const store = new Map([['occhat.mode', 'true'], ['occhat.settings', JSON.stringify({ pinned: 'lab', labManager: true, ...settings })]]);
    const calls = [];
    Object.assign(globalThis, {
        window, document, localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, v) },
        fetch: async (u, o) => (String(u) === '/api/oc/status' ? jsonRes({ enabled: true, hint: null, backends: BACKENDS, pinned }) : (calls.push(JSON.parse((o && o.body) || '{}')), jsonRes({ plain: true }))),
        requestAnimationFrame: (f) => setTimeout(f, 0), EventSource: class { close() {} },
    });
    window.ChatHost = { isNewChat: () => true, isModelLoaded: () => modelLoaded, adoptOc() {}, updateOc() {}, forgetOc() {}, newChat() {} };
    await import(`../ui/occhat/index.js?lab=${Math.random()}`);
    await new Promise((r) => setTimeout(r, 20));
    return { window, document, store, calls };
}

test('the agent in words: Claude Code, Gemini, the local model by its name (the launch profile\'s model)', async () => {
    const { agentWords, profileModel } = await load();
    assert.strictEqual(profileModel(PROFILE), 'Qwen4-35B-A3B UD-IQ4_XS');
    assert.strictEqual(profileModel('Qwen4 one XTX'), 'Qwen4 one XTX');
    assert.strictEqual(profileModel(null), '');
    assert.strictEqual(agentWords('claude'), 'Claude Code');
    assert.strictEqual(agentWords('agy'), 'Gemini');
    assert.strictEqual(agentWords('opencode', PROFILE), 'Local model (Qwen4-35B-A3B UD-IQ4_XS)');
    assert.strictEqual(agentWords('opencode'), 'Local model');
});

test('the Lab picker: no "auto"; the real agents in words; it starts on the agent in charge now; the local model\'s state said in a sentence', async () => {
    const p = await boot();
    await p.document.getElementById('oc-chip').onclick();
    const pop = p.document.getElementById('oc-pop');
    const sel = pop.querySelector('[data-oc-backend]');
    assert.deepStrictEqual([...sel.options].map((o) => o.textContent), ['Local model (Qwen4-35B-A3B UD-IQ4_XS)', 'Claude Code', 'Gemini']);
    assert.ok(![...sel.options].some((o) => /auto/i.test(o.value + o.textContent)), 'no auto option');
    assert.strictEqual([...sel.options].find((o) => o.selected).value, 'opencode', 'the manager is on the local model: that is what the picker shows');
    assert.match(pop.textContent, /Local model \(Qwen4-35B-A3B UD-IQ4_XS\) not loaded: it loads at the next check-in, or when you press Chat now\./);
    assert.doesNotMatch(pop.textContent, /No model running/);
    assert.strictEqual((pop.textContent.match(/not loaded/g) || []).length, 1, 'said once, not again beside the launch offer');
    // the model is up: said so
    const q = await boot({ modelLoaded: true });
    await q.document.getElementById('oc-chip').onclick();
    assert.match(q.document.getElementById('oc-pop').textContent, /Local model \(Qwen4-35B-A3B UD-IQ4_XS\) is loaded and in charge\./);
    // the manager is on Claude Code: the picker starts there and no local model is called for
    const c = await boot({ pinned: [{ key: 'lab', title: 'Lab manager', backend: 'claude', launchProfile: PROFILE }] });
    await c.document.getElementById('oc-chip').onclick();
    const cp = c.document.getElementById('oc-pop');
    assert.strictEqual([...cp.querySelector('[data-oc-backend]').options].find((o) => o.selected).value, 'claude');
    assert.match(cp.textContent, /Claude Code is in charge: no local model is needed\./);
});

test('saved values from before still work: a stored "auto" is not sent; a stored pick is shown and sent; a new pick that differs is stored and sent; the agent in charge is kept as "auto"', async () => {
    const send = async (p) => { await p.window.OcChat.beforeSend('hello'); return p.calls[p.calls.length - 1].settings; };
    // old "auto": the picker starts on the agent in charge, nothing sent
    let p = await boot({ settings: { backend: 'auto' } });
    await p.document.getElementById('oc-chip').onclick();
    assert.strictEqual([...p.document.getElementById('oc-pop').querySelector('[data-oc-backend]').options].find((o) => o.selected).value, 'opencode');
    assert.ok(!('backend' in (await send(p))), 'auto: the server keeps the chat\'s own agent');
    // an old explicit pick: shown and still sent (the manager is switched to it, as before)
    p = await boot({ settings: { backend: 'claude' } });
    await p.document.getElementById('oc-chip').onclick();
    assert.strictEqual([...p.document.getElementById('oc-pop').querySelector('[data-oc-backend]').options].find((o) => o.selected).value, 'claude');
    assert.strictEqual((await send(p)).backend, 'claude');
    // Save with the agent in charge left alone stores "auto"; with another picked, that pick
    p = await boot({ settings: { backend: 'auto' } });
    await p.document.getElementById('oc-chip').onclick();
    let pop = p.document.getElementById('oc-pop');
    pop.querySelector('[data-oc-save]').onclick(); await new Promise((r) => setTimeout(r, 10));
    assert.strictEqual(JSON.parse(p.store.get('occhat.settings')).backend, 'auto');
    await p.document.getElementById('oc-chip').onclick();
    pop = p.document.getElementById('oc-pop');
    const sel = pop.querySelector('[data-oc-backend]');
    for (const o of sel.options) { if (o.value === 'claude') o.setAttribute('selected', ''); else o.removeAttribute('selected'); }
    pop.querySelector('[data-oc-save]').onclick(); await new Promise((r) => setTimeout(r, 10));
    assert.strictEqual(JSON.parse(p.store.get('occhat.settings')).backend, 'claude');
});

test('the Effort chip follows the agent in charge now (the status\'s live agent), not the configured default', async () => {
    const { agentBackend, thinkingChoices } = await load();
    const setup = { enabled: true, pinned: [{ key: 'lab', title: 'Lab manager', backend: 'opencode' }] };
    const bk = agentBackend({ mode: true, settings: { pinned: 'lab', backend: 'auto' }, setup, active: null, newChat: true });
    assert.strictEqual(bk, 'opencode', 'the manager is on the local model');
    assert.strictEqual(thinkingChoices(bk).label, 'Thinking');
    assert.deepStrictEqual(thinkingChoices(bk).options[0], { value: '', label: 'template default' });
    const cl = agentBackend({ mode: true, settings: { pinned: 'lab', backend: 'auto' }, setup: { ...setup, pinned: [{ key: 'lab', backend: 'claude' }] }, active: null, newChat: true });
    assert.strictEqual(thinkingChoices(cl).label, 'Effort');
});

test('a dashboard that does not answer the first message: after 25 s the page says so in the same words for any message, and the message is back in the box', async (t) => {
    const p = await boot();
    const orig = globalThis.fetch;
    globalThis.fetch = (u, o) => (String(u) === '/api/oc/first'
        ? new Promise((res, rej) => { o.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))); })
        : orig(u, o));
    p.document.getElementById('user-prompt').value = '';
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const sent = p.window.OcChat.beforeSend('some message');
    t.mock.timers.tick(25000);
    assert.strictEqual(await sent, true);
    t.mock.timers.reset();
    assert.strictEqual(p.document.getElementById('user-prompt').value, 'some message', 'back in the box');
    assert.match(p.document.getElementById('chat-container').textContent, /The dashboard is not answering\./);
    assert.doesNotMatch(p.document.getElementById('chat-container').textContent, /pass ?phrase|gate/i, 'it tells nothing about what the message was');
});
