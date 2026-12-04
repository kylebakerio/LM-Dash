'use strict';
// The chat history lists each agent chat ONCE (Kyle 12-04: "Lab manager · pinned · working" four times; "I should only ever see
// one"): script.js dedupeOcSessions, by the pin key, else the chat id; the chat on screen wins, else the newest entry.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const js = fs.readFileSync(path.join(__dirname, '..', 'script.js'), 'utf8');
const src = /function dedupeOcSessions\([\s\S]*?\n}\n/.exec(js);
const dedupe = new Function(`${src ? src[0] : ''}; return typeof dedupeOcSessions === 'function' ? dedupeOcSessions : null;`)();

test('one entry per pinned chat (and per agent chat id); plain chats untouched; the one on screen kept', () => {
    assert.ok(dedupe, 'script.js has dedupeOcSessions');
    const list = [
        { id: '100', messages: [], oc: { id: 'a'.repeat(32), pinned: 'lab' } },
        { id: '200', messages: [{ role: 'user' }] },
        { id: '300', messages: [], oc: { id: 'a'.repeat(32), pinned: 'lab' } },
        { id: '400', messages: [], oc: { id: 'b'.repeat(32), pinned: 'lab' } },
        { id: '500', messages: [], oc: { id: 'c'.repeat(32), dir: '/x' } },
        { id: '600', messages: [], oc: { id: 'c'.repeat(32), dir: '/x' } },
        { id: '700', messages: [], oc: { id: 'a'.repeat(32), pinned: 'lab' } },
    ];
    assert.deepStrictEqual(dedupe(list, '300').map((s) => s.id), ['200', '300', '600']);
    assert.deepStrictEqual(dedupe(list, '999').map((s) => s.id), ['200', '600', '700'], 'none on screen: the newest');
    assert.ok(/renderChatHistory\(\) \{[\s\S]{0,200}dedupeOcSessions\(allChatSessions, currentSessionId\)/.test(js), 'the history is deduped (and stored) every time it is drawn: on load, after an adopt');
});
