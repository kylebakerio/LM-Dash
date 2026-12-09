// The chat composer's settings menu (the cog) and the "web calls" toggle (2026-12-08, Kyle on a tablet: "the web calls should
// just be a toggle, not a number ... the cog button doesn't reliably seem to toggle down the menu").
//   - webCallsOn / webCallsStore: web calls are ON (no limit per answer, the default since 12-04) or OFF (no web tools). The
//     value was a number once (0 off, N = up to N, -1 unlimited); a saved 0 still reads as off, any other number as on.
//   - wire: the cog opens the menu and closes it again; a tap or click outside the composer closes it; Esc closes it (and is
//     then the menu's, not the agent Stop that Esc in the message box means with a turn running). The cog toggles on the
//     pointer's release, with the pointer captured, and the click that follows is swallowed: a tablet's browser either
//     drops the click when the box above shrinks between press and release (the message box loses focus), or sends both;
//     either way ONE toggle. Press does not move focus off the message box (mousedown's default), so nothing shifts.
//     A click with no pointer press before it (the keyboard, a screen reader) toggles on its own.
// A classic script, like ui/shared/composerkeys.js: sets `globalThis.ComposerDrawer` for script.js, `module.exports` for tests.
(function (root) {
    'use strict';

    /** The saved value of the old number box -> is web calls on? Nothing saved (or unreadable): on, the default. */
    function webCallsOn(saved) {
        if (saved == null || saved === '') return true;
        const n = parseInt(saved, 10);
        return !Number.isFinite(n) || n !== 0;
    }
    /** What is kept: the old number box's own two values, so an older page reads it the same way. */
    function webCallsStore(on) { return on ? '-1' : '0'; }

    /**
     * wire({ doc, cog, drawer, card, setOpen }) -> { toggle, close }. `setOpen(bool)` opens or closes the menu (script.js
     * setComposerDrawer); `drawer.hidden` says whether it is open; `card` is the composer (a press inside it is not "outside").
     */
    function wire({ doc, cog, drawer, card, setOpen, now = () => Date.now() }) {
        if (!doc || !cog || !drawer || typeof setOpen !== 'function') return null;
        const isOpen = () => !drawer.hidden;
        const toggle = () => setOpen(!isOpen());
        const close = () => { if (isOpen()) setOpen(false); };
        let pressed = false;    // a pointer went down on the cog and has not come up
        let swallow = 0;        // when the toggle on release was made: the click after it is the same tap
        const SWALLOW_MS = 3000;   // a slow e-ink screen can send the click long after the release; a keyboard press is never this soon after a tap

        // keep the message box focused: a press on the cog must not blur it (the box shrinks, the keyboard goes, the cog moves)
        cog.addEventListener('mousedown', (e) => { if (typeof e.preventDefault === 'function') e.preventDefault(); });
        cog.addEventListener('pointerdown', (e) => {
            if (e.button != null && e.button > 0) return;   // a right or middle press is not a tap
            pressed = true;
            swallow = 0;   // a new tap: whatever the last one left is spent
            if (e.pointerId != null && typeof cog.setPointerCapture === 'function') { try { cog.setPointerCapture(e.pointerId); } catch { /* not capturable */ } }
        });
        cog.addEventListener('pointerup', (e) => {
            if (!pressed) return;
            pressed = false;
            if (e.pointerId != null && typeof cog.releasePointerCapture === 'function') { try { cog.releasePointerCapture(e.pointerId); } catch { /* already released */ } }
            swallow = now();
            toggle();
        });
        cog.addEventListener('pointercancel', () => { pressed = false; });
        cog.addEventListener('click', (e) => {
            if (swallow && now() - swallow < SWALLOW_MS) { swallow = 0; if (e && typeof e.preventDefault === 'function') e.preventDefault(); return; }
            swallow = 0;
            toggle();
        });

        // a press outside the composer closes it. At PRESS time and for the composer as a whole: the mode buttons inside it
        // rebuild themselves in their own click, so a check at click time would find a node that is no longer in the page.
        const inside = (t) => !!t && ((card && card.contains(t)) || cog.contains(t) || drawer.contains(t));
        doc.addEventListener('pointerdown', (e) => { if (isOpen() && !inside(e.target)) close(); }, true);
        // Esc closes it first (capture, before the message box's own Esc, which stops a running agent turn)
        doc.addEventListener('keydown', (e) => {
            if (e.key !== 'Escape' || !isOpen()) return;
            if (typeof e.preventDefault === 'function') e.preventDefault();
            if (typeof e.stopPropagation === 'function') e.stopPropagation();
            const was = doc.activeElement;
            close();
            // focus in a field of the menu it closes goes to the cog (it would be lost); the message box keeps its own
            try { if (was && drawer.contains(was) && typeof cog.focus === 'function') cog.focus({ preventScroll: true }); } catch { /* not focusable */ }
        }, true);
        return { toggle, close };
    }

    const api = { webCallsOn, webCallsStore, wire };
    root.ComposerDrawer = api;
    if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
