'use strict';
// ui/shared/versioncheck.js (2026-12-09): an installed page on a phone went on showing the previous composer for hours after the
// dashboard changed. On return to the screen it asks for index.html again (its own query, no cache can answer) and reloads when the
// code hash in the script URLs changed; in use, or holding a draft, it only offers a Reload bar.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { parseHTML } = require('linkedom');
const V = require('../ui/shared/versioncheck.js');

const OLD = 'a1b2c3d4e5f6', NEW = '0f9e8d7c6b5a';
const pageHtml = (h) => `<html><head><script src="/v/${h}/script.js"></script><link rel="stylesheet" href="/v/${h}/vendor/tailwind.css"></head><body><main><div class="app-topbar"><nav class="nav-tabs"></nav></div><textarea id="user-prompt"></textarea><button id="abort-btn" class="hidden"></button></main></body></html>`;

function mk({ served = pageHtml(NEW), ok = true, throws = false, now = { t: 1e6 } } = {}) {
    const { document } = parseHTML(pageHtml(OLD));
    const reloads = [], fetched = [];
    const win = { location: { href: 'https://ai.example.test/?theme=light#chat' }, addEventListener() {} };
    const fetchImpl = async (u, o) => { fetched.push([u, o]); if (throws) throw new Error('offline'); return { ok, text: async () => served }; };
    const c = V.create({ doc: document, win, fetchImpl, reload: (u) => reloads.push(u), busy: () => V.pageBusy(document), now: () => now.t });
    return { c, document, reloads, fetched, now };
}

test('the hash in a page\'s own script URLs, and in the index.html served now', () => {
    assert.strictEqual(V.hashOf(pageHtml(NEW)), NEW);
    assert.strictEqual(V.hashOf('<html>sign in</html>'), null);
    const { document } = parseHTML(pageHtml(OLD));
    assert.strictEqual(V.loadedHash(document), OLD);
});

test('back on screen with a newer page and nothing unsent: it reloads at once, on a URL that names the new hash, keeping the query and #chat', async () => {
    const t = mk();
    assert.strictEqual(await t.c.check('back'), 'reloaded');
    assert.strictEqual(t.reloads.length, 1);
    const u = new URL(t.reloads[0], 'https://ai.example.test');
    assert.strictEqual(u.searchParams.get('v'), NEW);
    assert.strictEqual(u.searchParams.get('theme'), 'light');
    assert.strictEqual(u.hash, '#chat');
    // the request carries its own query and no-store: no cache between here and the server can answer
    assert.match(t.fetched[0][0], /^\/\?vc=\d+$/);
    assert.strictEqual(t.fetched[0][1].cache, 'no-store');
});

test('the same hash: nothing; a draft or a streaming reply: a Reload bar, nothing lost; the bar\'s button reloads', async () => {
    const same = mk({ served: pageHtml(OLD) });
    assert.strictEqual(await same.c.check('back'), 'same');
    assert.deepStrictEqual(same.reloads, []);
    const draft = mk();
    draft.document.getElementById('user-prompt').value = 'half a message';
    assert.strictEqual(await draft.c.check('back'), 'banner');
    assert.deepStrictEqual(draft.reloads, [], 'a draft is not thrown away');
    const bar = draft.document.querySelector('[data-version-banner]');
    assert.ok(bar && /new version/i.test(bar.textContent));
    assert.strictEqual(bar.nextElementSibling, draft.document.querySelector('.app-topbar'), 'banner sits above the topbar nav tabs');
    assert.doesNotMatch(bar.style.cssText, /(?:^|;)bottom:/, 'never anchored at the bottom over the input');
    assert.doesNotMatch(bar.style.cssText, /position:\s*fixed/, 'inline strip above topbar, not fixed overlay');
    bar.querySelector('button').onclick();
    assert.strictEqual(draft.reloads.length, 1);
    const streaming = mk();
    streaming.document.getElementById('abort-btn').classList.remove('hidden');
    assert.strictEqual(await streaming.c.check('back'), 'banner');
    // while the page is simply on screen (the poll): never a surprise reload
    const poll = mk();
    assert.strictEqual(await poll.c.check('poll'), 'banner');
    assert.deepStrictEqual(poll.reloads, []);
});

test('a sign-in page, an error, no network: nothing changes; and at most one check per 30 s', async () => {
    assert.strictEqual(await mk({ served: '<html>sign in</html>' }).c.check('back'), 'none');
    assert.strictEqual(await mk({ ok: false }).c.check('back'), 'none');
    const off = mk({ throws: true });
    assert.strictEqual(await off.c.check('back'), 'none');
    assert.deepStrictEqual(off.reloads, []);
    const t = mk({ served: pageHtml(OLD) });
    await t.c.check('back'); await t.c.check('back');
    assert.strictEqual(t.fetched.length, 1, 'throttled');
    t.now.t += 31000;
    await t.c.check('back');
    assert.strictEqual(t.fetched.length, 2);
});

test('the page loads it, and the server\'s index.html is never cached while its assets are immutable by hash', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    assert.match(html, /<script src="\.\/ui\/shared\/versioncheck\.js"><\/script>/);
    const server = fs.readFileSync(path.join(__dirname, '..', 'server4.js'), 'utf8');
    assert.match(server, /sendCompressed\(req, res, Buffer\.from\(content\), \{ 'Content-Type': 'text\/html', 'Cache-Control': 'no-store', 'CDN-Cache-Control': 'no-store' \}\)/);
});
