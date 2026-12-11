// Composer draft persistence in localStorage (2026-12-10, Kyle: unsent messages in #user-prompt must survive
// a tablet PWA kill or page reload and restore into the box).
// Drafts are stored per conversation scope ('oc:<chatId>', 'web:<sessionId>', or 'new') under STORAGE_KEY so
// switching chats keeps each chat's unsent text separate and a reload restores the draft when you return.
// A classic script, like ui/shared/composerkeys.js: sets `globalThis.ComposerDraft` for script.js, `module.exports` for tests.
(function (root) {
    'use strict';

    const STORAGE_KEY = 'lmdash.composer_drafts';
    const MAX_SCOPES = 40;

    function getStorage(storage) {
        if (storage) return storage;
        try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch { return null; }
    }

    function readAll(storage) {
        const st = getStorage(storage);
        if (!st) return {};
        try {
            const raw = st.getItem(STORAGE_KEY);
            if (!raw) return {};
            const parsed = JSON.parse(raw);
            return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
        } catch {
            return {};
        }
    }

    function writeAll(map, storage) {
        const st = getStorage(storage);
        if (!st) return false;
        const entries = Object.entries(map || {})
            .filter(([k, v]) => k && v && typeof v.text === 'string' && v.text.trim().length > 0)
            .sort((a, b) => (Number(b[1].updatedAt) || 0) - (Number(a[1].updatedAt) || 0))
            .slice(0, MAX_SCOPES);
        if (!entries.length) {
            try { st.removeItem(STORAGE_KEY); } catch { /* storage unavailable */ }
            return true;
        }
        const serialize = (list) => JSON.stringify(Object.fromEntries(list));
        try {
            st.setItem(STORAGE_KEY, serialize(entries));
            return true;
        } catch {
            // QuotaExceededError: drop older scopes and retry down to just the newest draft
            for (let n = Math.min(entries.length - 1, 10); n >= 1; n -= 1) {
                try { st.setItem(STORAGE_KEY, serialize(entries.slice(0, n))); return true; } catch { /* keep trimming */ }
            }
            return false;
        }
    }

    function get(scope, storage) {
        if (!scope) return '';
        const rec = readAll(storage)[String(scope)];
        return rec && typeof rec.text === 'string' ? rec.text : '';
    }

    function has(scope, storage) {
        return get(scope, storage).trim().length > 0;
    }

    function save(scope, text, storage, now = () => Date.now()) {
        if (!scope) return false;
        const key = String(scope);
        const val = String(text == null ? '' : text);
        const all = readAll(storage);
        if (!val.trim()) {
            if (!(key in all)) return true;
            delete all[key];
            return writeAll(all, storage);
        }
        all[key] = { text: val, updatedAt: now() };
        return writeAll(all, storage);
    }

    function clear(scope, storage) {
        if (!scope) return false;
        const key = String(scope);
        const all = readAll(storage);
        if (!(key in all)) return true;
        delete all[key];
        return writeAll(all, storage);
    }

    /**
     * Wire `#user-prompt` to localStorage draft persistence.
     *   - Restores the initial scope's draft immediately (without clobbering any text already in `input`).
     *   - Saves on `input`, `change`, `compositionend`, `pagehide`, and `visibilitychange` (hidden).
     *   - `switchTo(nextScope)` saves the outgoing scope's draft and loads `nextScope`'s draft into `input`.
     *   - `rebind(nextScope)` changes the active scope in place (e.g. a new web chat getting its first saved message)
     *     without touching `input.value`.
     */
    function create({ input, getScope, onRestore, storage, win, doc, now = () => Date.now() }) {
        const w = win || (typeof window !== 'undefined' ? window : null);
        const d = doc || (typeof document !== 'undefined' ? document : null);
        let currentScope = typeof getScope === 'function' ? getScope() : 'new';

        const notify = () => { if (typeof onRestore === 'function') { try { onRestore(); } catch { /* caller's */ } } };
        const flush = () => {
            if (!input || !currentScope) return;
            save(currentScope, input.value, storage, now);
        };

        // Restore any saved draft for the starting scope on page load
        if (input && !String(input.value || '').trim()) {
            const saved = get(currentScope, storage);
            if (saved) {
                input.value = saved;
                notify();
            }
        }

        const onInput = () => flush();
        const onPageHide = () => flush();
        const onVis = () => { if (d && d.visibilityState === 'hidden') flush(); };

        if (input && typeof input.addEventListener === 'function') {
            input.addEventListener('input', onInput);
            input.addEventListener('change', onInput);
            input.addEventListener('compositionend', onInput);
        }
        if (w && typeof w.addEventListener === 'function') w.addEventListener('pagehide', onPageHide);
        if (d && typeof d.addEventListener === 'function') d.addEventListener('visibilitychange', onVis);

        return {
            scope: () => currentScope,
            flush,
            has: (s) => has(s == null ? currentScope : s, storage),
            get: (s) => get(s == null ? currentScope : s, storage),
            save: (s, text) => save(s == null ? currentScope : s, text, storage, now),
            clear: (s) => clear(s == null ? currentScope : s, storage),
            clearCurrent: () => clear(currentScope, storage),
            switchTo(nextScope) {
                const target = nextScope || (typeof getScope === 'function' ? getScope() : 'new');
                if (target === currentScope) return;
                flush();
                currentScope = target;
                if (input) {
                    const restored = get(currentScope, storage);
                    if (input.value !== restored) {
                        input.value = restored;
                        notify();
                    }
                }
            },
            rebind(nextScope) {
                const target = nextScope || (typeof getScope === 'function' ? getScope() : 'new');
                if (target === currentScope) return;
                const oldScope = currentScope;
                currentScope = target;
                if (input && String(input.value || '').trim()) {
                    clear(oldScope, storage);
                    save(currentScope, input.value, storage, now);
                }
            },
            destroy() {
                if (input && typeof input.removeEventListener === 'function') {
                    input.removeEventListener('input', onInput);
                    input.removeEventListener('change', onInput);
                    input.removeEventListener('compositionend', onInput);
                }
                if (w && typeof w.removeEventListener === 'function') w.removeEventListener('pagehide', onPageHide);
                if (d && typeof d.removeEventListener === 'function') d.removeEventListener('visibilitychange', onVis);
            },
        };
    }

    const api = { STORAGE_KEY, MAX_SCOPES, readAll, get, has, save, clear, create };
    root.ComposerDraft = api;
    if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
