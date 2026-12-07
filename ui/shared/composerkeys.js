// The chat composer's keys (2026-12-04, Kyle: "'enter' should send the message, shift+enter should newline").
//   - Enter (also Ctrl/Cmd+Enter) sends: it clicks the Send button, so every chat mode goes the button's one way
//     (script.js submitPrompt: a model chat, an agent chat, the Lab manager), and nothing goes past a disabled button;
//   - Shift+Enter is the textarea's own newline;
//   - while an IME composition is active (isComposing, or keyCode 229 where a browser reports the composing keydown so),
//     Enter picks the candidate and nothing is sent.
// A classic script, like ui/shared/ctxlabel.js: sets `globalThis.ComposerKeys` for script.js, `module.exports` for tests.
(function (root) {
    'use strict';

    /** 'send' for a key that sends the message; null for anything else (the browser does what it does). */
    function composerKeyAction(e) {
        if (!e || e.key !== 'Enter') return null;
        if (e.isComposing || e.keyCode === 229) return null;
        if (e.shiftKey || e.altKey) return null;
        return 'send';
    }

    /** Enter in `input` sends through `button` (only while the button is enabled; never a stray newline, and never Stop on an empty input). */
    function wire(input, button) {
        if (!input || !button) return;
        input.addEventListener('keydown', (e) => {
            if (composerKeyAction(e) !== 'send') return;
            e.preventDefault();
            if (button.disabled) return;
            if (button.dataset && button.dataset.ocStop === '1' && !String(input.value || '').trim()) return;
            button.click();
        });
    }

    const api = { composerKeyAction, wire };
    root.ComposerKeys = api;
    if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
