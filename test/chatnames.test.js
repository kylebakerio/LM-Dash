'use strict';
// Chat names in the sidebar (2026-12-10, Kyle: "The chat sessions the left sidebar shows just have dates and times.
// They should be automatically named, as well, so it's easy to re-identify them"). An agent chat used to be titled by
// its folder -- on this box often a timestamped scratch folder -- and was renamed only if its first message arrived
// while the chat still had no history, so most chats kept "2026-12-10-1432". Now the server names a chat from its
// first human message (lib/ocsessions.js chatName, called in send()), and the sidebar refuses to print a stamp
// (ui/occhat/index.js chatLabel). Both hold the same rule; the last test below keeps them in step.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { chatName, looksTimed } = require('../lib/ocsessions.js');

const SESSION_JS = fs.readFileSync(path.join(__dirname, '..', 'lib', 'ocsessions.js'), 'utf8');
const CHAT_UI = fs.readFileSync(path.join(__dirname, '..', 'ui', 'occhat', 'index.js'), 'utf8');

test('a chat is named from what the owner asked, not from its folder', () => {
    assert.equal(chatName('why is the laptop running a newer polystrata but an older driver?', '/home/k/scratch/2026-12-10-1432'),
        'why is the laptop running a newer polystrata…', 'cut at a word, not left hanging on "but"');
    assert.equal(chatName('please re-run the floor row', '/home/k/code/proj'), 'please re-run the floor row');
    assert.ok(chatName('x'.repeat(400), '/home/k/code/proj').length <= 49, 'a long first line is capped');
    assert.doesNotMatch(chatName('a'.repeat(200) + ' bbbb', '/home/k/code/proj'), /\s$/, 'no trailing space');
});

test("a wake-up's feed tag is not the chat's topic", () => {
    assert.equal(chatName('[lab event, automated] catch-up: 47 events from the lane feed', '/home/k/scratch/2026-12-10-1432'),
        'catch-up: 47 events from the lane feed');
    assert.equal(chatName('[from Claude, automated] (agent: radiance helper, request req-1210) read the transcripts',
        '/home/k/scratch/tmp-1'), 'read the transcripts', 'the request header is stripped too');
});

test('nothing human to name it from: the folder if it is a word, otherwise "agent chat"', () => {
    assert.equal(chatName('', '/home/k/code/lab-manager'), 'lab-manager', 'a folder that reads as a name is kept');
    assert.equal(chatName('', '/home/k/scratch/2026-12-10-1432'), 'agent chat', 'a dated folder is not a name');
    assert.equal(chatName('2026-12-10 14:32', '/home/k/scratch/session-1a2b3c4d'), 'agent chat', 'a stamp is not a name');
    assert.equal(chatName('', ''), 'agent chat', 'and neither is nothing');
});

test('looksTimed: dates, times and ids are stamps; words are names', () => {
    for (const s of ['2026-12-10-1432', '2026-12-10T14:32:07', 'Dec 10 14:32', '12-08 9:28', 'session-1a2b', 'tmp',
        'new', 'abc123def456', '']) assert.ok(looksTimed(s), `"${s}" is a stamp`);
    for (const s of ['lab-manager', 'codebench', 'why the laptop driver differs', 'Radiance pilot on one XTX',
        'expiry-off-by-one-day']) assert.ok(!looksTimed(s), `"${s}" is a name`);
});

test('the sidebar never prints a stamp: chatLabel (ui/occhat/index.js)', async () => {
    const { chatLabel } = await import('../ui/occhat/index.js');
    assert.equal(chatLabel({ title: '2026-12-10-1432', dir: '/home/k/scratch/2026-12-10-1432' }), 'agent chat');
    assert.equal(chatLabel({ title: '', dir: '/home/k/code/proj' }), 'proj', 'a real folder names it');
    assert.equal(chatLabel({ title: 'Radiance pilot on one XTX', dir: '/home/k/code/proj' }),
        'Radiance pilot on one XTX · proj', 'its folder still shows');
    assert.equal(chatLabel({ title: 'Radiance pilot on one XTX', dir: '/home/k/code/Radiance pilot on one XTX' }),
        'Radiance pilot on one XTX', 'not printed twice');
    assert.equal(chatLabel({ pinned: 'lab', title: 'Lab manager' }), 'Lab manager', 'a pinned chat keeps its name');
    assert.equal(chatLabel({}), 'agent chat');
});

test('naming happens on any human message while the chat has no real name (and an event never names it)', () => {
    // the naming lives in runTurn, the one path every turn takes (a direct message or a queued one)
    const at = SESSION_JS.indexOf('async function runTurn(');
    const send = SESSION_JS.slice(at, SESSION_JS.indexOf('\n    async function ', at + 10));
    assert.ok(at > 0 && send.length > 500, 'runTurn found');
    assert.match(send, /if \(!automated && \(!c\.title \|\| c\.title === path\.basename\(c\.dir\) \|\| looksTimed\(c\.title\)\)/,
        'the gate: no title, a title that is just the folder, or a stamp');
    assert.match(send, /c\.title = chatName\(text, c\.dir\)/, 'named from the message');
    assert.match(send, /saveChat\(c\);\s*\}/, 'saved at once, so a restart keeps the name');
    assert.ok(!/if \(!c\.state\.messages\.length &&/.test(send), 'the old one-shot gate is gone (it needed zero history)');
    const ui = CHAT_UI.slice(CHAT_UI.indexOf('for (const conv of convs.values())'), CHAT_UI.indexOf('const show = convs.size'));
    assert.match(ui, /const t = chatLabel\(conv\.chat\)/, 'the switcher draws the label');
    assert.ok(!/conv\.chat\.title \|\| 'agent'/.test(ui), 'it no longer falls back to a raw title');
});

test('the server rule and the sidebar rule agree (the two copies of the test)', () => {
    const server = /const TIMED_NAME_RE = \/(.*)\/i;/.exec(SESSION_JS)[1];
    const client = /const TIMED_NAME_RE = \/(.*)\/i;/.exec(CHAT_UI)[1];
    assert.equal(client, server, 'one rule, two files: change both together');
    for (const s of ['2026-12-10-1432', 'session-1a2b', 'tmp', 'new', 'abc123def456']) {
        assert.ok(new RegExp(server, 'i').test(s) === new RegExp(client, 'i').test(s), `"${s}" agrees`);
    }
});
