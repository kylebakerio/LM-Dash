'use strict';
// The chat composer's keys (ui/shared/composerkeys.js; Kyle 2026-12-04: "'enter' should send the message, shift+enter
// should newline"): a plain Enter sends through the Send button (every chat mode: a model chat, an agent chat, the Lab
// manager), Shift+Enter is the textarea's own newline, and an Enter that ends an IME composition only picks the candidate.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { parseHTML } = require('linkedom');

const ROOT = path.join(__dirname, '..');
const CK = require('../ui/shared/composerkeys.js');

const key = (o) => ({ key: 'Enter', shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, isComposing: false, keyCode: 13, ...o });

test('the decision: plain Enter sends; Shift+Enter, an IME composition (isComposing / keyCode 229) and other keys do not', () => {
    assert.strictEqual(CK.composerKeyAction(key({})), 'send');
    assert.strictEqual(CK.composerKeyAction(key({ ctrlKey: true })), 'send', 'Ctrl+Enter sends too');
    assert.strictEqual(CK.composerKeyAction(key({ metaKey: true })), 'send', 'Cmd+Enter sends too');
    assert.strictEqual(CK.composerKeyAction(key({ shiftKey: true })), null, 'Shift+Enter: a newline');
    assert.strictEqual(CK.composerKeyAction(key({ isComposing: true })), null, 'IME: Enter picks the candidate');
    assert.strictEqual(CK.composerKeyAction(key({ keyCode: 229 })), null, 'IME (a browser that reports keyCode 229)');
    assert.strictEqual(CK.composerKeyAction(key({ altKey: true })), null);
    assert.strictEqual(CK.composerKeyAction(key({ key: 'a', keyCode: 65 })), null);
    assert.strictEqual(CK.composerKeyAction(null), null);
});

function page(disabled = false) {
    const { window, document } = parseHTML(`<html><body><textarea id="user-prompt"></textarea><button id="submit-btn"${disabled ? ' disabled' : ''}>Send</button></body></html>`);
    const input = document.getElementById('user-prompt'), btn = document.getElementById('submit-btn');
    let clicks = 0;
    btn.addEventListener('click', () => { clicks++; });
    CK.wire(input, btn);
    const press = (o) => {
        const e = new window.Event('keydown', { bubbles: true, cancelable: true });
        Object.assign(e, key(o));
        input.dispatchEvent(e);
        return e.defaultPrevented;
    };
    return { input, btn, press, clicks: () => clicks };
}

test('wired: Enter on an empty input never clicks Stop on an active agent turn', () => {
    const p = page(false);
    p.btn.dataset.ocStop = '1';
    p.input.value = '';
    assert.strictEqual(p.press({}), true, 'no stray newline');
    assert.strictEqual(p.clicks(), 0, 'empty Enter while Stop does not abort');
    p.input.value = 'update';
    assert.strictEqual(p.press({}), true);
    assert.strictEqual(p.clicks(), 1, 'non-empty Enter submits');
});

test('wired: Enter clicks Send once (no newline); Shift+Enter and a composing Enter leave the textarea alone', () => {
    const p = page();
    assert.strictEqual(p.press({}), true, 'Enter: no newline');
    assert.strictEqual(p.clicks(), 1, 'Enter: the Send button\'s own path');
    assert.strictEqual(p.press({ shiftKey: true }), false, 'Shift+Enter: the newline goes in');
    assert.strictEqual(p.press({ isComposing: true }), false);
    assert.strictEqual(p.press({ keyCode: 229 }), false);
    assert.strictEqual(p.clicks(), 1, 'none of those sent');
});

test('wired: Enter never sends past a disabled Send button (nothing to send to yet, or a reply in flight)', () => {
    const p = page(true);
    assert.strictEqual(p.press({}), true, 'still no stray newline');
    assert.strictEqual(p.clicks(), 0);
});

test('the page wires it: composerkeys.js loads before script.js, and script.js wires #user-prompt to #submit-btn', () => {
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const ck = html.indexOf('src="./ui/shared/composerkeys.js"'), sj = html.indexOf('src="./script.js"');
    assert.ok(ck > 0 && ck < sj, 'composerkeys.js before script.js');
    const js = fs.readFileSync(path.join(ROOT, 'script.js'), 'utf8');
    assert.match(js, /ComposerKeys\.wire\(\s*document\.getElementById\('user-prompt'\)\s*,\s*document\.getElementById\('submit-btn'\)\s*\)/);
});
