'use strict';
// Browser-side PWA Web Push subscription manager for LM-Dash.
// Registers /sw.js, binds #push-toggle in the top bar, and lets the user enable/test/disable Lab manager push alerts.
(function (root) {
    let swReg = null;
    let subscribed = false;
    let menuEl = null;

    function b64uToUint8(base64Url) {
        const pad = '='.repeat((4 - (base64Url.length % 4)) % 4);
        const raw = atob((base64Url + pad).replace(/-/g, '+').replace(/_/g, '/'));
        const out = new Uint8Array(raw.length);
        for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
        return out;
    }

    function supported() {
        return typeof navigator !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
    }

    function updateButton(statusText) {
        const btn = document.getElementById('push-toggle');
        if (!btn) return;
        const lbl = btn.querySelector('[data-push-label]');
        if (!supported()) {
            btn.classList.add('opacity-40');
            btn.title = 'Push notifications require HTTPS / installed PWA';
            if (lbl) lbl.textContent = 'Alerts';
            return;
        }
        if (Notification.permission === 'denied') {
            btn.dataset.pushState = 'denied';
            btn.title = 'Push notifications blocked in browser settings';
            if (lbl) lbl.textContent = 'Blocked';
            return;
        }
        btn.dataset.pushState = subscribed ? 'on' : 'off';
        btn.classList.toggle('text-indigo-400', subscribed);
        btn.title = statusText || (subscribed ? 'Push alerts enabled (click to test or turn off)' : 'Enable Lab manager push alerts');
        if (lbl) lbl.textContent = subscribed ? 'Alerts on' : 'Alerts';
    }

    async function ensureReg() {
        if (!supported()) return null;
        if (swReg) return swReg;
        swReg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
        await navigator.serviceWorker.ready;
        return swReg;
    }

    async function refresh() {
        if (!supported()) { updateButton(); return false; }
        try {
            const reg = await ensureReg();
            const sub = reg ? await reg.pushManager.getSubscription() : null;
            subscribed = !!sub;
            if (sub) {
                // Keep server store in sync after a fresh browser or cleared config
                fetch('/api/push/subscribe', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ subscription: sub.toJSON(), label: navigator.userAgent.slice(0, 80) }),
                }).catch(() => {});
            }
        } catch {
            subscribed = false;
        }
        updateButton();
        return subscribed;
    }

    async function enable() {
        if (!supported()) {
            (window.uiAlert || console.warn)('Push notifications are not available in this browser context. On iOS, add LM-Dash to your Home Screen first.');
            return false;
        }
        const perm = await Notification.requestPermission();
        if (perm !== 'granted') {
            updateButton();
            return false;
        }
        const reg = await ensureReg();
        const r = await fetch('/api/push/vapid-key', { cache: 'no-store' });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const { publicKey } = await r.json();
        let sub = await reg.pushManager.getSubscription();
        if (!sub) {
            sub = await reg.pushManager.subscribe({
                userVisibleOnly: true,
                applicationServerKey: b64uToUint8(publicKey),
            });
        }
        const sr = await fetch('/api/push/subscribe', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ subscription: sub.toJSON(), label: navigator.userAgent.slice(0, 80) }),
        });
        if (!sr.ok) throw new Error(`subscribe failed (${sr.status})`);
        subscribed = true;
        updateButton();
        return true;
    }

    async function disable() {
        const reg = await ensureReg();
        const sub = reg ? await reg.pushManager.getSubscription() : null;
        if (sub) {
            const ep = sub.endpoint;
            try { await sub.unsubscribe(); } catch { /* ignore */ }
            await fetch('/api/push/unsubscribe', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ endpoint: ep }),
            }).catch(() => {});
        }
        subscribed = false;
        updateButton();
    }

    async function sendTest() {
        const r = await fetch('/api/push/test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
        return j;
    }

    function closeMenu() {
        if (menuEl && menuEl.parentNode) menuEl.parentNode.removeChild(menuEl);
        menuEl = null;
    }

    function openMenu(anchor) {
        closeMenu();
        const m = document.createElement('div');
        m.className = 'fixed z-50 rounded-lg border border-gray-700 bg-gray-900 shadow-xl p-2 text-xs text-gray-200 flex flex-col gap-1.5 min-w-[180px]';
        const rect = anchor.getBoundingClientRect();
        m.style.top = `${Math.round(rect.bottom + 6)}px`;
        m.style.right = `${Math.max(8, Math.round(window.innerWidth - rect.right))}px`;

        const status = document.createElement('div');
        status.className = 'px-2 py-1 text-[11px] text-emerald-400 font-medium';
        status.textContent = 'Push alerts active on this device';
        m.appendChild(status);

        const testBtn = document.createElement('button');
        testBtn.type = 'button';
        testBtn.className = 'text-left px-2 py-1.5 rounded hover:bg-gray-800 text-gray-200';
        testBtn.textContent = 'Send test notification';
        testBtn.onclick = async () => {
            testBtn.disabled = true;
            testBtn.textContent = 'Sending...';
            try {
                const res = await sendTest();
                testBtn.textContent = res.sent > 0 ? `Sent (${res.sent})` : (res.errors && res.errors[0] ? `Error: ${res.errors[0]}` : 'No subscribers');
            } catch (err) {
                testBtn.textContent = `Error: ${err.message}`;
            }
            setTimeout(closeMenu, 1800);
        };
        m.appendChild(testBtn);

        const offBtn = document.createElement('button');
        offBtn.type = 'button';
        offBtn.className = 'text-left px-2 py-1.5 rounded hover:bg-gray-800 text-red-400';
        offBtn.textContent = 'Turn off alerts';
        offBtn.onclick = async () => { closeMenu(); await disable(); };
        m.appendChild(offBtn);

        document.body.appendChild(m);
        menuEl = m;
        const onDoc = (ev) => {
            if (!m.contains(ev.target) && ev.target !== anchor && !anchor.contains(ev.target)) {
                closeMenu();
                document.removeEventListener('click', onDoc, true);
            }
        };
        setTimeout(() => document.addEventListener('click', onDoc, true), 0);
    }

    function init() {
        // only the bench plugin sends alerts (its Lab manager): without it the button is not shown (2026-12-07); the
        // service worker below still registers, for the installed app
        const lab = !(root.LMDash && typeof root.LMDash.hasPlugin === 'function') || root.LMDash.hasPlugin('bench');   // (an lmdash.js from before hasPlugin: shown, as before)
        const btn = document.getElementById('push-toggle');
        if (btn && !lab) { btn.hidden = true; btn.style.display = 'none'; }
        if (btn && lab) {
            btn.addEventListener('click', async () => {
                if (menuEl) { closeMenu(); return; }
                if (!subscribed) {
                    try {
                        const ok = await enable();
                        if (ok) await sendTest().catch(() => {});
                    } catch (err) {
                        updateButton(`Push error: ${err.message}`);
                    }
                } else {
                    openMenu(btn);
                }
            });
        }
        refresh();
    }

    if (typeof document !== 'undefined') {
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
        else init();
    }

    root.LmdashPush = { enable, disable, sendTest, refresh, supported };
})(window);
