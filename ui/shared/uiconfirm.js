'use strict';
// IN-PAGE CONFIRM (2026-12-09, Kyle: no alert/confirm dialogs; a raw confirm() blocked his phone at 2:16 AM): a small
// modal in the page, never the browser's blocking dialog. uiConfirm(text, {ok, cancel}) -> Promise<boolean>. Enter = ok,
// Escape or a tap outside = cancel. Every page that asks loads this file (index.html, the posts editor); script.js and the plugins call window.uiConfirm.
function uiConfirmImpl(text, { ok = 'OK', cancel = 'Cancel' } = {}) {
    return new Promise((resolve) => {
        const wrap = document.createElement('div');
        wrap.setAttribute('role', 'dialog'); wrap.setAttribute('aria-modal', 'true'); wrap.dataset.uiConfirm = '1';
        wrap.style.cssText = 'position:fixed;inset:0;z-index:9999;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.55);padding:16px';
        const box = document.createElement('div');
        box.style.cssText = 'max-width:520px;width:100%;background:var(--surface-1,#1f2937);color:var(--text,#e5e7eb);border:1px solid var(--border,#374151);border-radius:10px;padding:14px 16px;font-size:14px;line-height:1.45;box-shadow:0 10px 30px rgba(0,0,0,.4)';
        const msg = document.createElement('div'); msg.style.cssText = 'white-space:pre-wrap;overflow-wrap:anywhere;margin-bottom:12px'; msg.textContent = String(text);
        const row = document.createElement('div'); row.style.cssText = 'display:flex;gap:8px;justify-content:flex-end';
        const no = document.createElement('button'); no.type = 'button'; no.className = 'btn btn-sm'; no.textContent = cancel || '';
        if (cancel == null) no.style.display = 'none';
        const yes = document.createElement('button'); yes.type = 'button'; yes.className = 'btn btn-primary btn-sm'; yes.textContent = ok;
        row.append(no, yes); box.append(msg, row); wrap.appendChild(box);
        const done = (v) => { document.removeEventListener('keydown', key, true); wrap.remove(); resolve(v); };
        const key = (e) => { if (e.key === 'Escape') { e.preventDefault(); done(false); } else if (e.key === 'Enter') { e.preventDefault(); done(true); } };
        no.onclick = () => done(false); yes.onclick = () => done(true);
        wrap.addEventListener('click', (e) => { if (e.target === wrap) done(false); });
        document.addEventListener('keydown', key, true);
        document.body.appendChild(wrap);
        yes.focus();
    });
}
window.uiConfirm = uiConfirmImpl;

// the same in-page box with one button, for a message (never the browser's blocking alert()); -> Promise<void>
window.uiAlert = (text) => uiConfirmImpl(text, { ok: 'OK', cancel: null }).then(() => undefined);
