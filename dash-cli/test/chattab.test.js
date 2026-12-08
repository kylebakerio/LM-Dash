// The Chat tab's new-reply count (2026-12-07; the web's "Chat, 2 new replies" badge) and Chat's help, which lists the
// lab-only commands only with the bench plugin -- and never a word about how an agent chat opens.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { render } from 'ink-testing-library';
import { tabLayout } from '../src/components/statusbar.js';
import { Help } from '../src/components/help.js';
import { createAppStore } from '../src/state.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('the Chat tab says how many replies came while another mode was in front; the click map follows it', () => {
  const plain = tabLayout('mode1');
  assert.equal(plain[2].text, '   3 Chat ');
  const t = tabLayout('mode1', { chatUnread: 2 });
  assert.equal(t[2].text, '   3 Chat (2 new) ');
  assert.equal(tabLayout('mode1', { chatUnread: 1 })[2].text, '   3 Chat (1 new) ');
});

test('the app: a reply while Monitor shows counts on the Chat tab; opening Chat clears it', async (t) => {
  const { default: App } = await import('../src/app.js');
  const appStore = createAppStore();
  appStore.onConnState('live');
  appStore.onSSEEvent({ state: 'ready', model: '/m/test.gguf', launchCommand: '/x/llama-server -m /m/test.gguf --port 8097', launchConfig: {}, log: '' });
  const enc = new TextEncoder();
  const client = {
    getJson: async () => ({}), postJson: async () => ({}), request: async () => ({ ok: true, status: 200, data: { enabled: true }, setCookies: [] }),
    postStream: async () => ({ body: new ReadableStream({ start(c) { setTimeout(() => { c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: 'done' }, finish_reason: 'stop' }] })}\n\n`)); c.close(); }, 300); } }) }),
    connect() {}, close() {},
  };
  const view = render(React.createElement(App, { client, appStore, serverUrl: 'http://127.0.0.1:3000' }));
  t.after(view.unmount);
  await sleep(50);
  view.stdin.write('3');
  await sleep(50);
  view.stdin.write('a question');
  await sleep(20);
  view.stdin.write('\r');
  await sleep(50);
  view.stdin.write('/1');
  await sleep(20);
  view.stdin.write('\r');
  await sleep(5600);   // the reply ends; the stats wait (up to 5 s) runs out
  assert.match(view.lastFrame(), /3 Chat \(1 new\)/);
  view.stdin.write('3');
  await sleep(80);
  assert.doesNotMatch(view.lastFrame(), /\(1 new\)/);
});

test('Chat\'s help: /agent always; /lab and /keep only with the bench plugin', () => {
  const off = render(React.createElement(Help, { mode: 'mode3' })).lastFrame();
  assert.match(off, /\/agent on \[dir\]/);
  assert.doesNotMatch(off, /\/lab|\/keep/);
  const on = render(React.createElement(Help, { mode: 'mode3', lab: true })).lastFrame();
  assert.match(on, /\/lab/);
  assert.match(on, /\/keep/);
});

// Kyle 12-04: an agent chat opens by a SILENT handshake -- no text the terminal shows may hint that it takes a phrase.
// The chat-facing files (not the set-up command that sets it on the machine: agentpass.js, setup.js, cli.js).
test('no user-visible chat string mentions a passphrase', () => {
  const here = path.dirname(new URL(import.meta.url).pathname);
  for (const f of ['src/modes/chat.js', 'src/chatview.js', 'src/agentchat.js', 'src/takeover.js', 'src/ocrunner.js', 'src/components/help.js', 'src/components/statusbar.js', 'src/app.js']) {
    const src = fs.readFileSync(path.join(here, '..', f), 'utf8');
    const lits = src.match(/'[^'\n]*'|"[^"\n]*"|`[^`]*`/g) || [];
    const bad = lits.filter((x) => /pass ?phrase|password to (open|unlock)|secret word|magic word/i.test(x));
    assert.deepEqual(bad, [], `${f}: ${bad.join(' | ')}`);
  }
});
