// A page that does not stay old (2026-12-09, Kyle on his phone, through the tunnel: after the dashboard changed, the installed app
// went on showing the previous composer for hours -- an open page never reloads itself, and a phone keeps one open for days).
// The page names its code by a hash in every script and stylesheet URL (/v/<hash>/..., lib/assets.js); index.html is never cached.
// When the page comes back to the screen (and every few minutes while it is on screen) it asks for index.html again, with a
// query of its own so no cache between here and the server can answer, and compares the hash:
//   - the same: nothing;
//   - newer, the page was just away and holds nothing unsent (no draft, no reply streaming): it reloads at once, on a URL that
//     names the new hash;
//   - newer while it is in use, or holding a draft: a small "new version" bar with a Reload button; nothing is lost.
// Anything that is not an index.html with a hash (a sign-in page, an error, no network) changes nothing.
// A classic script: sets `globalThis.VersionCheck` and starts itself on a real page; `module.exports` for tests.
(function (root) {
    'use strict';
    const HASH_RE = /\/v\/([0-9a-f]{8,})\//;

    function hashOf(text) { const m = HASH_RE.exec(String(text || '')); return m ? m[1] : null; }
    function loadedHash(doc) {
        for (const e of doc.querySelectorAll('script[src], link[href]')) {
            const m = HASH_RE.exec(e.getAttribute('src') || e.getAttribute('href') || '');
            if (m) return m[1];
        }
        return null;
    }

    function create({ doc, win, fetchImpl, reload, busy = () => false, now = () => Date.now(), minGapMs = 30000 }) {
        const mine = loadedHash(doc);
        let last = -Infinity, banner = null, inFlight = false;
        function showBanner(hash) {
            if (banner || !doc.body) return;
            banner = doc.createElement('div');
            banner.setAttribute('data-version-banner', '');
            banner.setAttribute('role', 'status');
            const topbar = typeof doc.querySelector === 'function' ? doc.querySelector('.app-topbar') : null;
            const inline = !!(topbar && topbar.parentNode);
            banner.style.cssText = inline
                ? 'flex:0 0 auto;display:flex;align-items:center;justify-content:space-between;gap:10px;padding:6px 12px;border-bottom:1px solid var(--accent,#6366f1);background:var(--surface-2,#222);color:var(--text-1,#eee);font:12.5px/1.3 system-ui,sans-serif'
                : 'position:fixed;left:8px;right:8px;top:calc(8px + env(safe-area-inset-top,0px));z-index:80;display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 12px;border:1px solid var(--accent,#6366f1);border-radius:10px;background:var(--surface-2,#222);color:var(--text-1,#eee);font:13px/1.3 system-ui,sans-serif;box-shadow:0 4px 18px rgba(0,0,0,.35)';
            const t = doc.createElement('span'); t.textContent = 'A new version of this page is ready.';
            const b = doc.createElement('button'); b.type = 'button'; b.textContent = 'Reload';
            b.style.cssText = inline
                ? 'min-height:30px;min-width:74px;padding:0 12px;border-radius:6px;border:1px solid var(--accent,#6366f1);background:var(--surface-1,#111);color:inherit;font:inherit;font-weight:600;cursor:pointer'
                : 'min-height:36px;min-width:84px;padding:0 14px;border-radius:8px;border:1px solid var(--accent,#6366f1);background:var(--surface-1,#111);color:inherit;font:inherit;font-weight:600;cursor:pointer';
            b.onclick = () => go(hash);
            banner.append(t, b);
            if (inline) topbar.parentNode.insertBefore(banner, topbar);
            else doc.body.insertBefore(banner, doc.body.firstChild || null);
        }
        function go(hash) {
            let url;
            try { const u = new URL(win.location.href); u.searchParams.set('v', hash || String(now())); url = u.pathname + u.search + u.hash; } catch { url = null; }
            reload(url);
        }
        /** why: 'back' (the page just came to the screen), 'poll' (it has been on screen), 'online'. -> Promise<'same'|'reloaded'|'banner'|'none'> */
        async function check(why = 'poll') {
            if (!mine || inFlight || now() - last < minGapMs) return 'none';
            last = now(); inFlight = true;
            try {
                const u = new URL('/', win.location.href); u.searchParams.set('vc', String(now()));
                const r = await fetchImpl(u.pathname + u.search, { cache: 'no-store', credentials: 'same-origin', headers: { Accept: 'text/html' } });
                if (!r || !r.ok) return 'none';
                const theirs = hashOf(await r.text());
                if (!theirs) return 'none';           // not an index.html of this dashboard (a sign-in page, an error)
                if (theirs === mine) return 'same';
                if (why !== 'poll' && !busy()) { go(theirs); return 'reloaded'; }
                showBanner(theirs);
                return 'banner';
            } catch { return 'none'; } finally { inFlight = false; }
        }
        function start() {
            doc.addEventListener('visibilitychange', () => { if (doc.visibilityState === 'visible') check('back'); });
            win.addEventListener('pageshow', (e) => { if (e && e.persisted) check('back'); });
            win.addEventListener('online', () => check('online'));
            const t = setInterval(() => { if (doc.visibilityState === 'visible') check('poll'); }, 5 * 60 * 1000);
            if (t && t.unref) t.unref();
        }
        return { check, start, mine };
    }

    // on the page: a draft in the message box, or a reply still streaming, is something to keep
    function pageBusy(doc) {
        const input = doc.getElementById('user-prompt');
        if (input && String(input.value || '').trim()) return true;
        const stop = doc.getElementById('abort-btn');
        return !!(stop && !stop.classList.contains('hidden'));
    }

    const api = { hashOf, loadedHash, create, pageBusy };
    root.VersionCheck = api;
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (typeof document !== 'undefined' && typeof window !== 'undefined' && document.documentElement && root === window && !/[?&]novc=1/.test(window.location.search)) {
        try { create({ doc: document, win: window, fetchImpl: (u, o) => window.fetch(u, o), reload: (url) => window.location.replace(url || window.location.href), busy: () => pageBusy(document) }).start(); } catch { /* the page works without it */ }
    }
})(typeof globalThis !== 'undefined' ? globalThis : this);
