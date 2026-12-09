'use strict';
// The chat composer's settings menu (the cog) and the web calls toggle, 2026-12-08 (Kyle on a tablet: "the 'thinking template
// default' dropdown has mismatching fonts/sizes, and that should be in the settings cog anyways. the web calls should just be a
// toggle, not a number ... the save button isn't visible, and the cog button doesn't reliably seem to toggle").
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { parseHTML } = require('linkedom');
const CD = require('../ui/shared/composerdrawer.js');
const M = require('../ui/occhat/model.js');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('web calls: a toggle, ON by default; the old number box\'s saved value still reads (0 off, any other number on)', () => {
    assert.strictEqual(CD.webCallsOn(null), true, 'nothing saved: on, the default');
    assert.strictEqual(CD.webCallsOn(''), true);
    assert.strictEqual(CD.webCallsOn('-1'), true, 'the old default, unlimited');
    assert.strictEqual(CD.webCallsOn('0'), false, 'the old "off"');
    assert.strictEqual(CD.webCallsOn('3'), true, 'a saved cap reads as on (unlimited now)');
    assert.strictEqual(CD.webCallsOn('abc'), true);
    assert.strictEqual(CD.webCallsStore(true), '-1');
    assert.strictEqual(CD.webCallsStore(false), '0', 'kept as the number box\'s own values, so an older page reads it the same way');
});

test('the page: thinking is in the cog menu, web calls is a checkbox (no number), the menu has its own footer, the module loads first', () => {
    const { document } = parseHTML(read('index.html'));
    const drawer = document.getElementById('composer-drawer');
    assert.ok(drawer.querySelector('#chat-thinking'), 'the Thinking select is in the cog menu');
    assert.strictEqual(document.querySelector('#composer-secondary #chat-thinking'), null, 'and not in the toolbar');
    const field = document.getElementById('chat-thinking').closest('label');
    assert.ok(field.classList.contains('composer-drawer-field'), 'laid out like the other settings');
    assert.strictEqual(field.querySelector('span').textContent, 'Thinking', 'a span first: the page rewrites its words per agent');
    assert.ok(!document.getElementById('chat-thinking').classList.contains('composer-select'), 'not the chip\'s own select style');
    const web = document.getElementById('chat-web-calls');
    assert.strictEqual(web.type, 'checkbox');
    assert.strictEqual(document.getElementById('chat-max-searches'), null, 'the number box is gone');
    assert.strictEqual(document.querySelectorAll('#composer-card input[type="number"]').length, 0, 'no number input left in the composer');
    const kids = [...drawer.children];
    assert.strictEqual(kids[kids.length - 1].id, 'composer-drawer-foot', 'the footer (the Save\'s place) is the menu\'s last child');
    const html = read('index.html');
    const a = html.indexOf('src="./ui/shared/composerdrawer.js"'), b = html.indexOf('src="./script.js"');
    assert.ok(a > 0 && a < b, 'composerdrawer.js before script.js');
    const js = read('script.js');
    assert.match(js, /ComposerDrawer\.wire\(\{[^}]*cog[^}]*drawer[^}]*setOpen: setComposerDrawer/);
    assert.match(js, /getElementById\('chat-web-calls'\)/);
});

test('the menu\'s CSS: its own scroll with a max height, a sticky footer, the Thinking select styled like the other fields', () => {
    const css = read('tailwind.src.css');
    const drawer = css.slice(css.indexOf('.composer-drawer {'), css.indexOf('.composer-drawer[hidden]'));
    assert.match(drawer, /max-height: min\(60vh, 30rem\)/);
    assert.match(drawer, /max-height: min\(60dvh, 30rem\)/, 'follows the on-screen keyboard where the browser says');
    assert.match(drawer, /overflow-y: auto/);
    assert.match(drawer, /\.composer-drawer-foot \{[^}]*position: sticky;[^}]*bottom: 0/);
    assert.match(css, /\.composer-drawer-field input, \.composer-drawer-field select \{/);
    // vendor/tailwind.css is a static build: the same rules must be in it
    const built = read('vendor/tailwind.css');
    assert.match(built, /\.composer-drawer-foot\{position:sticky;bottom:0/);
    assert.match(built, /\.composer-drawer-field select\{/);
    assert.match(built, /max-height:min\(60dvh,30rem\)/);
    assert.match(built, /\(pointer:coarse\)\{\.icon-btn\.composer-cog\{/);
});

// ---- the cog's wiring, in a linkedom page
function page() {
    const { window, document } = parseHTML('<html><body><div id="side"><button id="outside">x</button></div><div id="composer-card"><div id="composer-drawer" hidden><input id="inner"></div><div id="mode"><button id="modebtn">mode</button></div><textarea id="user-prompt"></textarea><button id="composer-cog-btn" type="button">cog</button></div></body></html>');
    const log = [];
    const drawer = document.getElementById('composer-drawer');
    const setOpen = (o) => { drawer.hidden = !o; log.push(o ? 'open' : 'close'); };
    let t = 1000;
    const api = CD.wire({ doc: document, cog: document.getElementById('composer-cog-btn'), drawer, card: document.getElementById('composer-card'), setOpen, now: () => t });
    const fire = (el, type, props = {}) => {
        const e = new window.Event(type, { bubbles: true, cancelable: true });
        Object.assign(e, props);
        el.dispatchEvent(e);
        return e;
    };
    return { window, document, drawer, cog: document.getElementById('composer-cog-btn'), log, fire, api, tick: (ms) => { t += ms; } };
}

test('the cog toggles ONCE per tap: press + release + the click that follows (a touch screen sends all three)', () => {
    const p = page();
    p.fire(p.cog, 'pointerdown', { button: 0, pointerId: 1 });
    p.fire(p.cog, 'pointerup', { button: 0, pointerId: 1 });
    p.fire(p.cog, 'click');
    assert.deepStrictEqual(p.log, ['open'], 'one toggle, not open-then-close');
    p.tick(500);
    p.fire(p.cog, 'pointerdown', { button: 0, pointerId: 1 });
    p.fire(p.cog, 'pointerup', { button: 0, pointerId: 1 });
    p.fire(p.cog, 'click');
    assert.deepStrictEqual(p.log, ['open', 'close'], 'the next tap on the cog closes it');
});

test('the cog still toggles when the browser drops the click (the release alone), and on a click with no press (keyboard)', () => {
    const p = page();
    p.fire(p.cog, 'pointerdown', { button: 0, pointerId: 1 });
    p.fire(p.cog, 'pointerup', { button: 0, pointerId: 1 });   // no click: the box above moved between press and release
    assert.deepStrictEqual(p.log, ['open']);
    p.tick(5000);   // long after: a keyboard press is its own toggle, not the dropped tap's click
    p.fire(p.cog, 'click');
    assert.deepStrictEqual(p.log, ['open', 'close']);
    p.fire(p.cog, 'click');
    assert.deepStrictEqual(p.log, ['open', 'close', 'open'], 'Enter / Space on the focused cog: a click alone');
    // a press that was cancelled (the finger became a scroll) toggles nothing
    const q = page();
    q.fire(q.cog, 'pointerdown', { button: 0, pointerId: 2 });
    q.fire(q.cog, 'pointercancel', { pointerId: 2 });
    q.fire(q.cog, 'pointerup', { button: 0, pointerId: 2 });
    assert.deepStrictEqual(q.log, []);
    // a right button is not a tap
    q.fire(q.cog, 'pointerdown', { button: 2, pointerId: 3 });
    q.fire(q.cog, 'pointerup', { button: 2, pointerId: 3 });
    assert.deepStrictEqual(q.log, []);
});

test('a press on the cog keeps focus in the message box (mousedown\'s default is cancelled): nothing blurs, shrinks or moves', () => {
    const p = page();
    assert.strictEqual(p.fire(p.cog, 'mousedown').defaultPrevented, true);
});

test('a press outside the composer closes the menu; one inside it (a mode button, a field, the cog) does not', () => {
    const p = page();
    p.api.toggle();
    assert.deepStrictEqual(p.log, ['open']);
    for (const id of ['modebtn', 'inner', 'user-prompt']) p.fire(p.document.getElementById(id), 'pointerdown', { button: 0 });
    assert.deepStrictEqual(p.log, ['open'], 'inside the composer: stays open');
    // the mode buttons rebuild themselves in their own click: a node no longer in the page must not decide it
    const gone = p.document.getElementById('modebtn');
    p.fire(gone, 'pointerdown', { button: 0 });
    gone.remove();
    p.fire(gone, 'click');
    assert.deepStrictEqual(p.log, ['open'], 'decided at press time, so a rebuilt button leaves it open');
    p.fire(p.document.getElementById('outside'), 'pointerdown', { button: 0 });
    assert.deepStrictEqual(p.log, ['open', 'close'], 'outside: closes');
    p.fire(p.document.getElementById('outside'), 'pointerdown', { button: 0 });
    assert.deepStrictEqual(p.log, ['open', 'close'], 'already closed: nothing more');
});

test('Esc closes an open menu (and is then the menu\'s: the message box\'s Esc, which stops a running agent, is out of it)', () => {
    const p = page();
    p.api.toggle();
    const e = p.fire(p.document.getElementById('user-prompt'), 'keydown', { key: 'Escape' });
    assert.deepStrictEqual(p.log, ['open', 'close']);
    assert.strictEqual(e.defaultPrevented, true);
    p.fire(p.document.getElementById('user-prompt'), 'keydown', { key: 'Escape' });
    assert.deepStrictEqual(p.log, ['open', 'close'], 'closed already: nothing more (Esc is the box\'s again)');
    p.api.toggle();
    p.fire(p.document.getElementById('user-prompt'), 'keydown', { key: 'a' });
    assert.strictEqual(p.drawer.hidden, false, 'another key leaves it open');
    // two guards, since the capture order is the browser's (linkedom has none): the module stops the event first, and the
    // message box's own handler (script.js) leaves Esc alone while the menu is open
    assert.match(read('ui/shared/composerdrawer.js'), /addEventListener\('keydown'[\s\S]*?e\.stopPropagation\(\)[\s\S]*?\}, true\)/);
    assert.match(read('script.js'), /const menu = document\.getElementById\('composer-drawer'\);\s*if \(menu && !menu\.hidden\) return;\s*if \(e\.key === 'Escape' && window\.OcChat/);
});

// ---- the new-chat Save sits in the menu's footer (always in view), and never beside an open chat
const jsonRes = (o) => ({ ok: true, status: 200, json: async () => o });
async function bootMenu({ mode = true } = {}) {
    const { window, document } = parseHTML('<html><head></head><body><div id="composer-card"><div id="composer-drawer"><div id="composer-agent-slot"></div><div id="composer-drawer-foot"></div></div><textarea id="user-prompt"></textarea><div id="composer-mode-slot"></div><label><select id="chat-thinking"><option value="low" selected>low</option></select></label></div><div id="chat-container"></div></body></html>');
    const store = new Map([['occhat.mode', mode ? 'true' : 'false'], ['occhat.settings', JSON.stringify({ dir: '/home/u/code/p' })]]);
    Object.assign(globalThis, {
        window, document, localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, v) },
        fetch: async () => jsonRes({ enabled: true, hint: null, roots: ['/home/u/code'], backends: [{ id: 'opencode', name: 'opencode', available: true }] }),
        requestAnimationFrame: (f) => setTimeout(f, 0), EventSource: class { close() {} },
    });
    window.ChatHost = { isNewChat: () => true, isModelLoaded: () => true, setDrawerOpen() {}, adoptOc() {}, updateOc() {}, forgetOc() {}, newChat() {}, syncComposer() {} };
    await import(`../ui/occhat/index.js?menu=${Math.random()}`);
    await new Promise((r) => setTimeout(r, 20));
    return { window, document, store };
}

test('agent settings: the Save is mounted in the menu\'s footer, not inside the scrolling form; hidden for a plain web chat', async () => {
    const p = await bootMenu();
    // the mode on the page is "agent": open the menu's panel the way the cog does
    p.document.querySelector('#composer-mode-slot [data-oc-mode="agent"]').onclick();
    p.window.OcChat.onDrawerToggle(true);
    const foot = p.document.getElementById('composer-drawer-foot');
    const save = foot.querySelector('[data-oc-save]');
    assert.ok(save, 'Save in the footer');
    assert.strictEqual(foot.hidden, false);
    assert.strictEqual(p.document.getElementById('composer-agent-slot').querySelector('[data-oc-save]'), null, 'and not in the scrolling form');
    save.onclick();
    await new Promise((r) => setTimeout(r, 10));
    assert.strictEqual(JSON.parse(p.store.get('occhat.mode')), true, 'it still saves');
    // back to a plain web chat: nothing to save
    p.document.querySelector('#composer-mode-slot [data-oc-mode="chat"]').onclick();
    p.window.OcChat.onDrawerToggle(true);
    assert.strictEqual(p.document.getElementById('composer-drawer-foot').hidden, true, 'no Save for a plain web chat');
});

test('an open chat has no Save to scroll to: the footer is emptied, and a pinned chat\'s controls say they apply at once', async () => {
    const { renderView } = await import('../ui/occhat/index.js');
    const { document } = parseHTML('<html><body><div id="c"></div><div id="slot"></div><div id="composer-drawer-foot"><button data-oc-save>Save</button></div></body></html>');
    globalThis.document = document;
    const chat = { id: 'b'.repeat(32), dir: '/lab', pinned: 'lab', backend: 'opencode', settings: {}, controls: [{ key: 'yolo', type: 'checkbox', label: 'yolo', value: true }] };
    renderView(document.getElementById('c'), M.initial('s'), { chat, window: 131072, settingsHost: document.getElementById('slot'), backends: [{ id: 'opencode', name: 'opencode', available: true }] });
    assert.strictEqual(document.getElementById('composer-drawer-foot').childNodes.length, 0, 'a new chat\'s Save is not left beside an open chat');
    assert.match(document.getElementById('slot').textContent, /Changes here apply at once, from the chat's next message: there is nothing to save\./);
});
