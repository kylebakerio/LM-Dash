'use strict';
// Lab-only pieces of the core page show only with the bench plugin (2026-12-07, Kyle: "Tools that are lab only should
// just go but not be visible in the UI unless the bench plugin is active"). The page knows its plugins from the nav
// buttons the server put in (lib/pluginpage.js: data-plugin on each): LMDash.plugins / LMDash.hasPlugin. Without
// 'bench': the lanes above the chat (ui/laneengines), the take-over's give-back clock and its presence pings
// (ui/takeoverclock), the agent chat's "Take over a lane" and the push-alerts button render nothing and ask nothing.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { parseHTML } = require('linkedom');

const DIR = process.env.LMDASH_DIR || process.env.LLDASH_DIR || path.join(__dirname, '..');
const src = (f) => fs.readFileSync(path.join(DIR, f), 'utf8');
const NAV_BENCH = '<nav><button id="tab-interactive"></button><button type="button" id="tab-lab" class="nav-tab" data-plugin-tab="lab" data-plugin="bench">Lab</button></nav>';

// a page with (or without) the bench plugin's nav button, its LMDash, a fetch that records, a Poll that runs at once
function page({ bench, body = '' }) {
    const { window, document } = parseHTML(`<html><head></head><body>${bench ? NAV_BENCH : '<nav><button id="tab-interactive"></button></nav>'}${body}</body></html>`);
    const calls = [];
    const polls = [];
    Object.assign(globalThis, { window, document, MutationObserver: class { observe() {} disconnect() {} } });
    window.document = document;
    globalThis.fetch = async (u) => { calls.push(String(u)); return { ok: true, status: 200, json: async () => ({ lanes: [], ownServer: false, state: 'stopped' }) }; };
    globalThis.Poll = { every: (fn, ms) => { polls.push(ms); fn(); return { now: () => fn(), stop() {} }; } };
    delete globalThis.LMDash;
    new Function('globalThis', src('ui/shared/lmdash.js').replace('typeof globalThis !== \'undefined\' ? globalThis : this', 'globalThis'))(globalThis);
    window.LMDash = globalThis.LMDash;
    return { window, document, calls, polls };
}

test('LMDash.plugins / hasPlugin: read from the nav buttons the server put in, no request', () => {
    const on = page({ bench: true });
    assert.deepStrictEqual(globalThis.LMDash.plugins, ['bench']);
    assert.strictEqual(globalThis.LMDash.hasPlugin('bench'), true);
    assert.deepStrictEqual(on.calls, []);
    page({ bench: false });
    assert.deepStrictEqual(globalThis.LMDash.plugins, []);
    assert.strictEqual(globalThis.LMDash.hasPlugin('bench'), false);
});

// 2026-12-08: the project became LM-Dash; LLDash (its name before) stays the same object, and the old path
// ui/shared/lldash.js still serves the API (a page cached across the update, a plugin written before it)
test('LLDash is an alias of LMDash (LLDash.hasPlugin works); ui/shared/lldash.js is the same file', () => {
    page({ bench: true });
    assert.strictEqual(globalThis.LLDash, globalThis.LMDash);
    assert.strictEqual(globalThis.LLDash.hasPlugin('bench'), true);
    assert.deepStrictEqual(globalThis.LLDash.plugins, ['bench']);
    assert.strictEqual(src('ui/shared/lldash.js'), src('ui/shared/lmdash.js'));
});

test('the lanes above the chat: without the bench plugin hidden, never asked for; with it, listed', async () => {
    const off = page({ bench: false, body: '<section id="lane-engines"></section>' });
    await import(`../ui/laneengines/index.js?off=${Math.random()}`);
    await new Promise((r) => setTimeout(r, 10));
    assert.deepStrictEqual(off.calls, [], 'no /api/launch/lanes');
    assert.deepStrictEqual(off.polls, [], 'no poll started');
    assert.strictEqual(off.document.getElementById('lane-engines').hidden, true);
    const on = page({ bench: true, body: '<section id="lane-engines"></section>' });
    await import(`../ui/laneengines/index.js?on=${Math.random()}`);
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(on.calls.includes('/api/launch/lanes'), 'the lab lists its lanes');
    assert.notStrictEqual(on.document.getElementById('lane-engines').hidden, true);
});

test('the give-back clock: without the bench plugin no list, no presence ping, its slot stays hidden', async () => {
    const body = '<div id="chat-input-bar"></div><div id="takeover-clock" hidden></div>';
    const off = page({ bench: false, body });
    await import(`../ui/takeoverclock/index.js?off=${Math.random()}`);
    await new Promise((r) => setTimeout(r, 10));
    assert.deepStrictEqual(off.calls, []);
    assert.deepStrictEqual(off.polls, []);
    assert.strictEqual(off.document.getElementById('takeover-clock').hidden, true);
    const on = page({ bench: true, body });
    await import(`../ui/takeoverclock/index.js?on=${Math.random()}`);
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(on.polls.length >= 1, 'the lab wires it (its list and presence timers)');
});

test('push alerts: the button shows only with the bench plugin (its Lab manager is what sends them)', () => {
    for (const bench of [false, true]) {
        const p = page({ bench, body: '<button id="push-toggle"><span data-push-label>Alerts</span></button>' });
        Object.defineProperty(p.document, 'readyState', { value: 'complete', configurable: true });
        new Function('window', 'document', 'navigator', src('ui/shared/push.js'))(p.window, p.document, {});
        assert.strictEqual(p.document.getElementById('push-toggle').hidden, !bench, `bench ${bench}`);
    }
});

test('each lab-only piece of the core page asks for the bench plugin (a guard on the four places)', () => {
    for (const f of ['ui/laneengines/index.js', 'ui/takeoverclock/index.js', 'ui/occhat/index.js', 'ui/shared/push.js']) {
        assert.match(src(f), /hasPlugin\('bench'\)/, f);
    }
});

test('a page whose plugin API predates hasPlugin (a cached lmdash.js across an update) keeps the lanes, as before', async () => {
    const p = page({ bench: false, body: '<section id="lane-engines"></section>' });
    globalThis.LMDash = { tabs: [] };
    p.window.LMDash = globalThis.LMDash;
    await import(`../ui/laneengines/index.js?old=${Math.random()}`);
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(p.calls.includes('/api/launch/lanes'));
});

// 12-09 (Kyle: he picks the lane to interrupt by it): a running lane's card says its task, how many minutes into it (of its
// cap), which task of how many (1-based) and the item
test('a lane card shows the task, minutes into it of its cap, task i of n and the item', async () => {
    const { card } = await import(`../ui/laneengines/index.js?card=${Math.random()}`);
    const html = card({ lane: 'local-gpu', state: 'running', card: 'RX 7900 XTX', model: 'Qwen4', item: { id: 8062, label: 'x' },
        task: { name: 'clubapp-dropin-savedcard', index: 2, total: 4, startedAt: Date.now() - 37 * 60000, capS: 7200 }, actions: [] });   // the live record's epoch ms
    assert.match(html, /clubapp-dropin-savedcard<\/span> · 37 of 120 min in · task 2 of 4 \(item 8062\)/);
});

test('lanes UI stays empty inline when closed and opens as a modal via LaneEngines.openModal / trigger click', async () => {
    const p = page({ bench: true, body: '<button id="btn-choose-lanes" class="hidden"></button><section id="lane-engines"></section>' });
    p.window.fetch = async (u) => {
        p.calls.push(String(u));
        return { ok: true, status: 200, json: async () => ({ lanes: [{ lane: 'local-gpu', kind: 'lane', state: 'idle', title: 'RX 7900 XTX #1 (local-gpu)', status: 'idle', actions: [] }], ownServer: false, state: 'stopped' }) };
    };
    globalThis.fetch = p.window.fetch;
    const mod = await import(`../ui/laneengines/index.js?modal=${Math.random()}`);
    await new Promise((r) => setTimeout(r, 15));
    const sec = p.document.getElementById('lane-engines');
    const trigger = p.document.getElementById('btn-choose-lanes');
    assert.strictEqual(trigger.hidden, false, 'trigger unhidden when bench plugin active');
    assert.strictEqual(trigger.classList.contains('hidden'), false);
    assert.strictEqual(sec.innerHTML, '', 'renders nothing inline above the chat until opened');
    assert.strictEqual(mod.openModal(), true);
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(sec.querySelector('[data-lanes-dialog]'), 'modal dialog opens cleanly');
    assert.match(sec.textContent, /RX 7900 XTX #1/);
    mod.closeModal();
    assert.strictEqual(sec.innerHTML, '', 'closing clears the modal from the chat layout');
});
