// Chat's 12-07 update in the TUI (src/modes/chat.js): the dashboard's agent chats (Agent / Lab modes and their silent
// first message), several conversations with a switcher and new-reply counts, queued messages, the agent's questions,
// the plan panel, the prompt-reading line, the restart line, and the lab-only take-over clock -- against a fake
// dashboard client (nothing leaves the process).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { render } from 'ink-testing-library';
import { createAppStore } from '../src/state.js';
import { AgentChats, M } from '../src/agentchat.js';
import { Chat } from '../src/modes/chat.js';

const EVENTS = fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), '..', '..', 'test', 'fixtures', 'opencode-events-1.18.34.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const SID = EVENTS.find((e) => e.type === 'session.created').properties.sessionID;
const ID = 'b'.repeat(32);
const TOKEN = 'K'.repeat(43);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function type(view, text) { view.stdin.write(text); await sleep(25); view.stdin.write('\r'); await sleep(120); }

// A fake dashboard client: the agent chat routes (first, events, prompt, queue, question...), /api/chat (the raw chat),
// /api/launch/lanes + the take-over's posts, /api/launch/resume. Every call is recorded.
function fakeClient({ first = 'plain', pinned = [], lanes = [], resume = null, status = {} } = {}) {
  const calls = [];
  const streams = [];
  const enc = new TextEncoder();
  let queued = [];
  const push = (e) => { for (const c of streams) c.enqueue(enc.encode(`data: ${JSON.stringify(e)}\n\n`)); };
  const client = {
    calls, push,
    async request(method, p, body, o = {}) {
      calls.push([method, p, body, (o.headers || {}).Cookie || null]);
      const ok = (data, extra = {}) => ({ ok: true, status: 200, data, setCookies: [], retryAfter: null, ...extra });
      if (p === '/api/oc/status') return ok({ enabled: true, hint: null, pinned, backends: [{ id: 'opencode', name: 'opencode', available: true }], defaults: { driver: true, prompt: false, permissions: 'allow' }, driver: 'task driver 0.4.4', prompt: null, ...status });
      if (p === '/api/oc/first') {
        if (first === 'none') { const e = new Error('no answer'); e.network = true; throw e; }
        if (first === 'plain') return ok({ plain: true });
        return ok({ opencode: true, greeting: 'hi admin.', chat: { id: ID, dir: '/w/proj', title: body.settings.pinned ? 'Lab manager' : 'proj', backend: 'opencode', pinned: body.settings.pinned || null, settings: body.settings.pinned ? {} : { mode: body.settings.mode || (status.defaults && status.defaults.mode) || null } } }, { setCookies: [`oc_owner=${TOKEN}; Path=/api/oc/`] });
      }
      if (p.endsWith('/queue')) {
        if (!queued.some((q) => q.id === body.id)) return { ok: false, status: 409, data: { error: 'that message was already sent (or removed): it is no longer queued' }, setCookies: [] };
        queued = body.delete ? queued.filter((q) => q.id !== body.id) : queued.map((q) => (q.id === body.id ? { ...q, text: body.text } : q));
        return ok({ queued });
      }
      if (p.endsWith('/config')) return ok({ thinkLevels: ['default', 'xhigh', 'high', 'medium', 'low', 'off'], model: { model: '/m/Qwen4-35B.gguf', ctx: 131072 } });
      return ok({ ok: true });
    },
    async openStream(p, o = {}) {
      calls.push(['STREAM', p, null, (o.headers || {}).Cookie || null]);
      const body = new ReadableStream({ start(c) { streams.push(c); } });
      setTimeout(() => push({ type: 'lldash.snapshot', chat: { id: ID, dir: '/w/proj', queued }, state: M.initial(SID) }), 5);
      return { ok: true, status: 200, body };
    },
    getJson: async (p) => { calls.push(['GET', p]); if (p === '/api/launch/lanes') return { lanes }; if (p === '/api/launch/resume') return resume || { state: 'idle' }; return {}; },
    postJson: async (p, b) => { calls.push(['POST', p, b]); return { ok: true, giveBackAt: lanes[0] && lanes[0].giveBackAt }; },
    postStream: async (p, b) => {
      calls.push(['STREAM-POST', p, b]);
      const e2 = new TextEncoder();
      return { body: new ReadableStream({ start(c) { c.enqueue(e2.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: 'a plain answer' } }] })}\n\ndata: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`)); c.close(); } }) };
    },
    connect() {}, close() {},
    setQueued(q) { queued = q; },
  };
  return client;
}

function mount(client, { plugins = [], visible = true, onUnread = () => {}, rows = 30, columns = 100 } = {}) {
  const appStore = createAppStore();
  appStore.onConnState('live');
  appStore.onSSEEvent({ state: 'ready', model: '/m/test.gguf', launchCommand: '/x/llama-server -m /m/test.gguf --port 8097', launchConfig: {}, log: '' });
  appStore.onPlugins({ plugins: plugins.map((name) => ({ name })) });
  const agents = new AgentChats({ client });
  const props = { client, appStore, serverUrl: 'http://127.0.0.1:3000', modeGateRef: { current: false }, onMode: () => {}, onExit: () => {}, onShowHelp: () => {}, onUnread, visible, agentChats: agents };
  const view = render(React.createElement(Chat, props));
  // ink-testing-library's stdout is 100 columns and says no rows: the terminal's size for this test
  Object.defineProperty(view.stdout, 'columns', { value: columns, configurable: true });
  Object.defineProperty(view.stdout, 'rows', { value: rows, configurable: true });
  view.rerender(React.createElement(Chat, props));
  return { view, appStore, agents, rerender: (o) => view.rerender(React.createElement(Chat, { ...props, ...o })) };
}

test('plain mode (the default): a first message is a plain chat message; the dashboard\'s first-message route is never asked', async (t) => {
  const client = fakeClient({ first: 'chat' });
  const { view } = mount(client);
  t.after(view.unmount);
  await sleep(50);
  await type(view, 'hello there');
  await sleep(300);
  assert.ok(!client.calls.some((c) => c[1] === '/api/oc/first'));
  assert.ok(client.calls.some((c) => c[0] === 'STREAM-POST' && c[1] === '/api/chat'));
  assert.match(view.lastFrame(), /a plain answer/);
});

test('Agent mode, a message the dashboard calls plain: it goes on as the plain chat it is, and nothing is said', async (t) => {
  const client = fakeClient({ first: 'plain' });
  const { view } = mount(client);
  t.after(view.unmount);
  await sleep(50);
  await type(view, '/agent on /w/proj');
  await type(view, 'what is 2+2');
  await sleep(300);
  const first = client.calls.find((c) => c[1] === '/api/oc/first');
  assert.deepEqual(first[2], { text: 'what is 2+2', settings: { dir: '/w/proj', permissions: 'allow' } });
  const chat = client.calls.find((c) => c[1] === '/api/chat');
  assert.ok(chat, 'sent to the model');
  assert.equal(chat[2].messages.at(-1).content, 'what is 2+2');
  const out = view.lastFrame();
  assert.match(out, /You: what is 2\+2/);
  assert.match(out, /a plain answer/);
  assert.doesNotMatch(out, /hi admin|agent chat|not accepted|did not match/i);
});

test('Agent mode, a chat that opens: the greeting, the loading line until its history, then a second conversation in the switcher; Tab goes back', async (t) => {
  const client = fakeClient({ first: 'chat' });
  const { view, agents } = mount(client);
  t.after(view.unmount);
  await sleep(50);
  await type(view, '/agent on /w/proj');
  view.stdin.write('the throwaway words');
  await sleep(25);
  view.stdin.write('\r');
  await sleep(2);
  await sleep(150);
  let out = view.lastFrame();
  assert.match(out, /hi admin\./);
  assert.doesNotMatch(out, /the throwaway words/, 'the first message itself is never shown');
  assert.equal(agents.owner, TOKEN, 'the owner cookie, in memory');
  assert.ok(client.calls.some((c) => c[0] === 'STREAM' && c[3] === `oc_owner=${TOKEN}`));
  assert.match(out, / 1 chat {2}2 agent · proj/, 'the switcher');
  assert.match(out, /answering: Qwen4-35B/);
  await type(view, 'please run ls');
  const p = client.calls.find((c) => c[1].endsWith('/prompt'));
  assert.deepEqual(p[2], { text: 'please run ls', variant: 'xhigh' });
  client.push({ type: 'lldash.sent', text: 'please run ls' });
  for (const e of EVENTS) client.push(e);
  await sleep(150);
  out = view.lastFrame();
  assert.match(out, /You: please run ls/);
  assert.match(out, /\$ \[(done|waiting for your approval|running)[^\]]*\] bash: ls/);
  view.stdin.write('\t');
  await sleep(80);
  assert.match(view.lastFrame(), /type a message and press enter/, 'Tab: the raw chat again');
});

test('a dashboard that does not answer the first message: the text stays in the input, unsent', async (t) => {
  const client = fakeClient({ first: 'none' });
  const { view } = mount(client);
  t.after(view.unmount);
  await sleep(50);
  await type(view, '/agent on /w/proj');
  await type(view, 'keep me here');
  await sleep(100);
  const out = view.lastFrame();
  assert.match(out, /❯ keep me here/);
  assert.match(out, /the dashboard did not answer: try again/);
  assert.ok(!client.calls.some((c) => c[1] === '/api/chat'), 'never sent to the model');
});

async function openAgent(t, o = {}) {
  const client = fakeClient({ first: 'chat', ...o });
  const m = mount(client, o);
  t.after(m.view.unmount);
  await sleep(50);
  await type(m.view, o.lab ? '/lab' : '/agent on /w/proj');
  await type(m.view, 'the throwaway words');
  await sleep(100);
  return { client, ...m };
}

test('queued messages: listed with their numbers; /edit changes one (Enter saves), /del takes one out, a sent one is said', async (t) => {
  const { client, view } = await openAgent(t);
  client.setQueued([{ id: 'aaaaaaaaaaaa', text: 'also this' }]);
  client.push({ type: 'lldash.queued', id: 'aaaaaaaaaaaa', text: 'also this' });
  client.push({ type: 'session.status', properties: { sessionID: SID, status: { type: 'busy' } } });
  await sleep(80);
  assert.match(view.lastFrame(), /queued 1 -- delivered when the current turn ends: also this/);
  await type(view, '/edit 1');
  assert.match(view.lastFrame(), /✎ also this/);
  view.stdin.write(', and that');
  await sleep(30);
  view.stdin.write('\r');
  await sleep(100);
  assert.deepEqual(client.calls.filter((c) => c[1].endsWith('/queue')).at(-1)[2], { id: 'aaaaaaaaaaaa', text: 'also this, and that' });
  assert.match(view.lastFrame(), /queued 1 changed/);
  await type(view, '/del 1');
  assert.deepEqual(client.calls.filter((c) => c[1].endsWith('/queue')).at(-1)[2], { id: 'aaaaaaaaaaaa', delete: true });
  client.setQueued([{ id: 'cccccccccccc', text: 'x' }]);
  client.push({ type: 'lldash.queue', queued: [{ id: 'dddddddddddd', text: 'gone already' }] });
  await sleep(50);
  await type(view, '/del 1');
  assert.match(view.lastFrame(), /already sent/);
});

test('the agent\'s question: its options numbered; a number answers it with the option\'s label; /dismiss rejects', async (t) => {
  const { client, view } = await openAgent(t);
  client.push({ type: 'session.status', properties: { sessionID: SID, status: { type: 'busy' } } });
  client.push({ type: 'question.asked', properties: { id: 'que_1', sessionID: SID, questions: [{ header: 'Pilot lane', question: 'Which lane?', options: [{ label: 'laptop-3060', description: 'idle' }, { label: 'local-rocm1' }] }] } });
  await sleep(100);
  const out = view.lastFrame();
  assert.match(out, /\? The agent asks/);
  assert.match(out, /1\) laptop-3060 — idle/);
  assert.match(out, /2 agent · proj · waiting for you/, 'the switcher says it waits');
  await type(view, '2');
  assert.deepEqual(client.calls.filter((c) => c[1].endsWith('/question')).at(-1)[2], { requestId: 'que_1', answers: [['local-rocm1']] });
  await type(view, '/dismiss');
  assert.deepEqual(client.calls.filter((c) => c[1].endsWith('/question')).at(-1)[2], { requestId: 'que_1', reject: true });
});

test('a reply that finishes off screen: "1 new" on its tab; while another mode shows, the Chat tab is told', async (t) => {
  const unread = [];
  const { client, view, rerender } = await openAgent(t, { onUnread: (n) => unread.push(n) });
  client.push({ type: 'session.status', properties: { sessionID: SID, status: { type: 'busy' } } });
  await sleep(50);
  view.stdin.write('\t');   // the raw chat on screen
  await sleep(50);
  client.push({ type: 'session.idle', properties: { sessionID: SID } });
  await sleep(80);
  assert.match(view.lastFrame(), /2 agent · proj · 1 new/);
  rerender({ visible: false });
  await sleep(30);
  client.push({ type: 'session.status', properties: { sessionID: SID, status: { type: 'busy' } } });
  client.push({ type: 'session.idle', properties: { sessionID: SID } });
  await sleep(80);
  assert.equal(unread.at(-1), 1, 'one reply while Chat was hidden');
  rerender({ visible: true });
  await sleep(50);
  assert.equal(unread.at(-1), 0, 'back on Chat: the tab is clear');
});

test('the plan panel: the driver\'s tasks and the todos, folded to one line at the top; ^p opens it', async (t) => {
  const { client, view } = await openAgent(t);
  client.push({ type: 'lldash.tasks', tasks: [{ title: 'read', status: 'done' }, { title: 'fix the bug', status: 'open' }] });
  client.push({ type: 'todo.updated', properties: { sessionID: SID, todos: [{ content: 'write the test', status: 'in_progress' }] } });
  await sleep(80);
  assert.match(view.lastFrame(), /▸ plan · tasks 1\/2 · todo 0\/1 · now: write the test/);
  view.stdin.write('\u0010');   // ^p
  await sleep(60);
  const out = view.lastFrame();
  assert.match(out, /▾ plan/);
  assert.match(out, /• fix the bug/);
});

test('the prompt being read: a bar with its words while the turn runs on the dashboard\'s own model', async (t) => {
  const { client, view, appStore } = await openAgent(t);
  client.push({ type: 'session.status', properties: { sessionID: SID, status: { type: 'busy' } } });
  appStore.onSSEEvent({ state: 'ready', model: '/m/test.gguf', external: null, log: 'PREFILL_PROGRESS:0.40:800.00:4000:900.00' });
  await sleep(80);
  assert.match(view.lastFrame(), /reading the prompt · 40% · 4,000 new tokens · 900 t\/s/);
});

test('after a dashboard restart: the model coming back, or why not, with /relaunch', async (t) => {
  const client = fakeClient({ resume: { state: 'failed', model: '/m/a.gguf', error: 'out of memory', canRelaunch: true } });
  const { view } = mount(client);
  t.after(view.unmount);
  await sleep(80);
  assert.match(view.lastFrame().replace(/\s*\n\s*/g, ' '), /could not be started again: out of memory · \/relaunch/);
  await type(view, '/relaunch');
  assert.ok(client.calls.some((c) => c[0] === 'POST' && c[1] === '/api/launch/resume'));
});

test('without the bench plugin: no Lab mode, no /keep, not one request to the lane routes', async (t) => {
  const GIVE = new Date(Date.now() + 30 * 60000).toISOString();
  const client = fakeClient({ pinned: [{ key: 'lab', title: 'Lab manager' }], lanes: [{ lane: 'local-rocm1', state: 'yours', card: 'RX 7900 XTX #2', giveBackAt: GIVE, keep: { post: '/api/lanes/takeover/keep', minutes: 30, maxAheadMinutes: 180 }, presence: { post: '/api/lanes/takeover/presence' } }] });
  const { view } = mount(client, { plugins: [] });
  t.after(view.unmount);
  await sleep(80);
  await type(view, '/lab');
  assert.match(view.lastFrame(), /unknown command: \/lab/);
  await type(view, '/keep');
  assert.match(view.lastFrame(), /unknown command: \/keep/);
  view.stdin.write('x');
  await sleep(50);
  assert.ok(!client.calls.some((c) => /\/api\/launch\/lanes|\/api\/lanes\//.test(String(c[1]))), JSON.stringify(client.calls.map((c) => c[1])));
  assert.doesNotMatch(view.lastFrame(), /goes back to tests/);
});

test('with the bench plugin: the Lab manager through /lab; the take-over line, presence on a key, /keep', async (t) => {
  const GIVE = new Date(Date.now() + 30 * 60000).toISOString();
  const lanes = [{ lane: 'local-rocm1', state: 'yours', card: 'AMD Radeon RX 7900 XTX #2', giveBackAt: GIVE, keep: { post: '/api/lanes/takeover/keep', body: { lane: 'local-rocm1' }, minutes: 30, maxAheadMinutes: 180 }, presence: { post: '/api/lanes/takeover/presence' } }];
  const { client, view } = await openAgent(t, { plugins: ['bench'], pinned: [{ key: 'lab', title: 'Lab manager', backend: 'claude' }], lanes, lab: true });
  const first = client.calls.find((c) => c[1] === '/api/oc/first');
  assert.deepEqual(first[2].settings, { pinned: 'lab' }, 'Lab: the pinned chat\'s key, no folder');
  let out = view.lastFrame();
  assert.match(out, /Lab manager/);
  assert.match(out, /RX 7900 XTX #2 goes back to tests at \d{1,2}:\d{2} · \/keep: 30 more min/);
  assert.ok(client.calls.some((c) => c[0] === 'POST' && c[1] === '/api/lanes/takeover/presence'), 'a key in Chat is use of the card');
  await type(view, '/keep');
  assert.ok(client.calls.some((c) => c[0] === 'POST' && c[1] === '/api/lanes/takeover/keep'));
  out = view.lastFrame();
  assert.doesNotMatch(out, /unknown command/);
});

test('a narrow terminal: no row is wider than it, the input scrolls instead of wrapping', async (t) => {
  const { client, view } = await openAgent(t, { columns: 60, rows: 24 });
  client.push({ type: 'question.asked', properties: { id: 'que_1', sessionID: SID, questions: [{ header: 'A rather long header', question: 'A question that is long enough to need more than one row at sixty columns?', options: [{ label: 'the first option', description: 'with a description that is long' }] }] } });
  view.stdin.write('x'.repeat(150));
  await sleep(120);
  const lines = view.lastFrame().split('\n');
  for (const l of lines) assert.ok(l.length <= 100, l);
  assert.ok(lines.length <= 24, `${lines.length} rows`);
});

test('/agent says what a new agent chat gets: the dashboard\'s own defaults (its task driver on where it has one) unless changed here', async (t) => {
  const client = fakeClient();
  const { view } = mount(client);
  t.after(view.unmount);
  await sleep(50);
  await type(view, '/agent');
  let out = view.lastFrame();
  assert.match(out, /task driver 0\.4\.4 on/);
  assert.match(out, /prompt off/);
  await type(view, '/agent driver off');
  await type(view, '/agent');
  out = view.lastFrame();
  assert.match(out, /task driver 0\.4\.4 off/);
});

// 2026-12-08 (Kyle: "Mode picker in dash yes"): /mode -- the dashboard's interaction modes (the 8 GB kit's plugin) for the
// agent chat on screen (from its next message) and for new ones; its mode in a word on its tab; none elsewhere
const MODES = [{ id: 'autonomous', label: 'as autonomously as possible', untested: false, note: 'works on its own' },
  { id: 'plan-first', label: 'plan first', untested: true, note: 'asks up front' }, { id: 'interactive', label: 'interactive', untested: true, note: 'asks as it goes' }];
test('/mode: the modes the dashboard offers; a new agent chat starts in the pick, the one on screen changes from its next message', async (t) => {
  const client = fakeClient({ first: 'chat', status: { modes: MODES, defaults: { driver: true, prompt: false, permissions: 'allow', mode: 'autonomous' } } });
  const { view } = mount(client);
  t.after(view.unmount);
  await sleep(50);
  await type(view, '/mode');
  let out = view.lastFrame();
  assert.match(out, /new agent chats: autonomous/);
  assert.match(out, /interactive .*asks as it goes; it asks in the chat/);
  await type(view, '/mode i');
  assert.match(view.lastFrame(), /new agent chats: interactive/);
  await type(view, '/agent on /w/proj');
  view.stdin.write('the throwaway words'); await sleep(25); view.stdin.write('\r'); await sleep(200);
  const first = client.calls.find((c) => c[1] === '/api/oc/first');
  assert.equal(first[2].settings.mode, 'interactive', 'the new chat starts in the pick');
  assert.match(view.lastFrame(), /agent · proj · interactive/, 'its tab says its mode');
  await type(view, '/mode plan');
  const post = client.calls.find((c) => c[0] === 'POST' && String(c[1]).endsWith('/settings'));
  assert.deepEqual(post && post[2], { settings: { mode: 'plan-first' } });
  assert.match(view.lastFrame(), /this agent chat: plan first \(from its next message\)/);
  await type(view, '/mode loud');
  assert.match(view.lastFrame(), /usage: \/mode autonomous \| plan \| interactive/);
});

test('/mode where the dashboard has no modes (the lab): said, nothing sent', async (t) => {
  const client = fakeClient();
  const { view } = mount(client);
  t.after(view.unmount);
  await sleep(50);
  await type(view, '/mode interactive');
  assert.match(view.lastFrame(), /no interaction modes on this dashboard/);
  assert.ok(!client.calls.some((c) => String(c[1]).endsWith('/settings')));
});
