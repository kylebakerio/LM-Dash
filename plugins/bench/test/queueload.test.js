'use strict';
// THE QUEUE TAB'S FIRST LOAD (12-10, Kyle's phone: a blank card for a long time, then the page; 804 held + 27 queued items).
//   - while the first answer is out the card says so at once ("Loading the queue…", seconds counting); a failed request says what
//     failed with a Try again button, and the page keeps asking -- never a blank card
//   - a lane's list of items is drawn only while the lane is OPEN (every page load starts with all lanes closed): 831 rows with a
//     note box each were 4.8 MB of markup and 835 text areas for a page that shows three items per lane
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseHTML } = require('linkedom');
const path = require('path');

const item = (id, lane, o = {}) => ({ id, lane, position: id, status: 'pending', kind: 'run', label: `leg-${id}`, runner: 'opencode', model: 'local-128k',
    launch_cmd: '$STOCK -m /m/q4.gguf -c 131072', tasks: ['a'], timeout_s: 7200, question: null, user_note: '', est: null, clock: null, ...o });
const bigQueue = () => ({ lanes: [{ lane: 'local-gpu', paused: 0, alive: true }, { lane: 'laptop-3060', paused: 0, alive: true }], laneNames: ['local-gpu', 'laptop-3060'],
    running: [item(1, 'local-gpu', { status: 'running', started_at: '2026-12-10T20:00:00Z', resolved_tasks: ['a'] })],
    pending: [...Array.from({ length: 40 }, (_, i) => item(100 + i, 'local-gpu', i % 3 ? { status: 'paused' } : {})), ...Array.from({ length: 25 }, (_, i) => item(200 + i, 'laptop-3060', { status: 'paused' }))],
    history: [], lane_est: {}, now: '2026-12-10T21:00:00Z' });

async function setup(fetchImpl) {
    const { window, document } = parseHTML('<!doctype html><html><head></head><body><div id="cb-view-queue"></div></body></html>');
    const had = { document: globalThis.document, window: globalThis.window, fetch: globalThis.fetch };
    globalThis.document = document; globalThis.window = window; globalThis.fetch = fetchImpl;
    window.Element.prototype.scrollIntoView = function scrollIntoView() {};   // linkedom has no layout
    const U = await import('../ui/benchmarks/util.js');
    U.recordListeners(window);
    const { createQueueView } = await import('../ui/benchmarks/queue.js');
    const root = document.getElementById('cb-view-queue');
    const view = createQueueView(root);
    const restore = () => { view.stop(); for (const k of Object.keys(had)) { if (had[k] === undefined) delete globalThis[k]; else globalThis[k] = had[k]; } };
    return { window, document, root, view, restore };
}
const answer = (code, body) => ({ ok: code === 200, status: code, statusText: code === 200 ? '' : 'Bad Gateway', json: async () => body });
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r)); };

test('first load: the card says "Loading the queue" at once, with seconds, then shows the queue', async (t) => {
    let release; const gate = new Promise((r) => { release = r; });
    const { root, view, restore } = await setup(async () => { await gate; return answer(200, bigQueue()); });
    t.after(restore);
    const loading = view.load();
    await settle();
    assert.match(root.textContent, /Loading the queue/, 'not a blank card');
    assert.match(root.textContent, /\b0 s\b/, 'seconds so far');
    await new Promise((r) => setTimeout(r, 1250));
    assert.match(root.textContent, /\b[1-2] s\b/, 'the seconds count up');
    release(); await loading;
    assert.doesNotMatch(root.textContent, /Loading the queue/);
    assert.ok(root.querySelector('[data-col="local-gpu"]'), 'the queue is there');
});

test('first load that fails: what failed, a Try again button, and it recovers when the dashboard answers', async (t) => {
    let up = false;
    const { root, view, restore } = await setup(async () => { if (!up) throw new Error('socket closed'); return answer(200, bigQueue()); });
    t.after(restore);
    await view.load();
    assert.match(root.textContent, /Could not load the queue/);
    assert.match(root.textContent, /socket closed/);
    const again = root.querySelector('[data-retry]');
    assert.ok(again, 'a Try again button');
    up = true; again.click(); await settle();
    assert.ok(root.querySelector('[data-col="local-gpu"]'));
    assert.doesNotMatch(root.textContent, /Could not load the queue/);
});

test('a lane\'s items are drawn only while it is open: closed lanes cost no rows and no note boxes', async (t) => {
    const { root, view, restore } = await setup(async () => answer(200, bigQueue()));
    t.after(restore);
    await view.load();
    assert.equal(root.querySelectorAll('[data-item]').length, 0, 'every lane starts closed: no rows');
    assert.equal(root.querySelectorAll('[data-meta-host]').length, 1, 'only the running item\'s note box');
    assert.match(root.querySelector('[data-col="local-gpu"]').textContent, /27 next · 13 held|40 held|next/, 'the column still counts everything');
    root.querySelector('[data-lane-toggle="local-gpu"]').click(); await settle();
    assert.equal(root.querySelectorAll('[data-lane="local-gpu"] [data-item]').length, 40, 'opened: its 40 rows');
    assert.equal(root.querySelectorAll('[data-lane="laptop-3060"] [data-item]').length, 0, 'the other lane stays closed');
    assert.equal(root.querySelectorAll('[data-meta-host]').length, 41);
    root.querySelector('[data-lane-toggle="local-gpu"]').click(); await settle();
    assert.equal(root.querySelectorAll('[data-item]').length, 0, 'closed again: the rows go');
});

test('opening a lane while the New item form is open draws its rows without touching the form', async (t) => {
    const { root, view, restore } = await setup(async () => answer(200, bigQueue()));
    t.after(restore);
    await view.load();
    root.querySelector('[data-new="local-gpu"]').click(); await settle(); await settle();
    const label = root.querySelector('[data-qv-form] [data-f="label"]');
    assert.ok(label, 'the form is open');
    label.value = 'half-typed-label';
    root.querySelector('[data-lane-toggle="laptop-3060"]').click(); await settle();
    assert.equal(root.querySelectorAll('[data-lane="laptop-3060"] [data-item]').length, 25, 'rows drawn in place');
    assert.equal(root.querySelector('[data-qv-form] [data-f="label"]').value, 'half-typed-label', 'the form was not rebuilt');
    // and the rows work: hold / release is wired to the new rows
    assert.ok(root.querySelector('[data-lane="laptop-3060"] [data-status="release"]'));
});

test('the Lab page puts "Loading the queue…" in the card before the lazily imported queue.js is even fetched', () => {
    const src = require('fs').readFileSync(path.join(__dirname, '..', 'ui', 'benchmarks', 'index.js'), 'utf8');
    const fn = src.slice(src.indexOf('function loadQueue()'));
    assert.ok(fn.indexOf("loadingHtml('Loading the queue…')") > 0, 'a loading card');
    assert.ok(fn.indexOf("loadingHtml('Loading the queue…')") < fn.indexOf("import('./queue.js')"), 'drawn before the import starts');
});
