// The dashboard's agent chats from the terminal (src/agentchat.js, 2026-12-07): the first message, the owner's cookie
// (memory only), a chat's event stream and its actions -- against a fake dashboard on a free loopback port.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { McClient } from '../src/client.js';
import { AgentChats, cookieFrom, M } from '../src/agentchat.js';

const EVENTS = fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), '..', '..', 'test', 'fixtures', 'opencode-events-1.18.34.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const SID = EVENTS.find((e) => e.type === 'session.created').properties.sessionID;
const ID = 'a'.repeat(32);
const TOKEN = 'T'.repeat(43);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(cond, ms = 2000) { const t0 = Date.now(); while (!cond()) { if (Date.now() - t0 > ms) throw new Error('timeout'); await sleep(10); } }

// A fake dashboard: /api/oc/first opens a chat for one throwaway test text, anything else is plain; the chat's routes
// need the cookie it set (like lib/ocroutes.js: without it, 404).
function fakeDashboard() {
  const calls = [];
  const streams = new Set();
  let queued = [{ id: 'aaaaaaaaaaaa', text: 'also this' }];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const b = body ? JSON.parse(body) : null;
      calls.push({ method: req.method, url: req.url, cookie: req.headers.cookie || null, body: b });
      const json = (code, o, h = {}) => { res.writeHead(code, { 'Content-Type': 'application/json', ...h }); res.end(JSON.stringify(o)); };
      if (req.url === '/api/oc/status') return json(200, { enabled: true, hint: null, pinned: [] });
      if (req.url === '/api/oc/first') {
        if (b.text === 'throwaway test text') return json(200, { opencode: true, greeting: 'hi admin.', chat: { id: ID, dir: '/w/proj', title: 'proj', backend: 'opencode', queued: [] } }, { 'Set-Cookie': `oc_owner=${TOKEN}; HttpOnly; SameSite=Strict; Path=/api/oc/; Max-Age=43200` });
        if (b.text === 'too many') return json(429, { error: 'try again later' }, { 'Retry-After': '5' });
        return json(200, { plain: true });
      }
      const m = /^\/api\/oc\/chats\/([0-9a-f]{32})(?:\/(\w+))?$/.exec(req.url);
      if (!m || req.headers.cookie !== `oc_owner=${TOKEN}`) return json(404, { error: 'not found' });
      const [, , action] = m;
      if (action === 'events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ type: 'lldash.snapshot', chat: { id: ID, dir: '/w/proj', title: 'proj', queued }, state: M.initial(SID) })}\n\n`);
        streams.add(res);
        res.on('close', () => streams.delete(res));
        return undefined;
      }
      if (action === 'prompt') {
        json(200, { ok: true });
        const send = (e) => { for (const s of streams) s.write(`data: ${JSON.stringify(e)}\n\n`); };
        send({ type: 'lldash.sent', text: b.text });
        for (const e of EVENTS.filter((x) => x.type !== 'permission.asked')) send(e);
        return undefined;
      }
      if (action === 'queue') {
        if (b.id !== 'aaaaaaaaaaaa') return json(409, { error: 'already sent' });
        queued = b.delete ? [] : [{ id: b.id, text: b.text }];
        return json(200, { queued });
      }
      if (action === 'config') return json(200, { thinkLevels: ['default', 'xhigh', 'high', 'medium', 'low', 'off'], backends: [] });
      if (!action && req.method === 'DELETE') return json(200, { ok: true });
      return json(200, { ok: true });
    });
  });
  return { server, calls, streams, endStreams: () => { for (const s of streams) s.end(); } };
}

async function setup(t) {
  const f = fakeDashboard();
  await new Promise((r) => f.server.listen(0, '127.0.0.1', r));
  const client = new McClient(`http://127.0.0.1:${f.server.address().port}`);
  const changes = [];
  const chats = new AgentChats({ client, onChange: (conv, info) => changes.push(info) });
  t.after(() => { chats.closeAll(); f.endStreams(); f.server.close(); });
  return { f, client, chats, changes };
}

test('cookieFrom: the owner token from Set-Cookie lines, else null', () => {
  assert.equal(cookieFrom([`oc_owner=${TOKEN}; HttpOnly; Path=/api/oc/`]), TOKEN);
  assert.equal(cookieFrom(['other=1', 'oc_owner=short']), null);
  assert.equal(cookieFrom(null), null);
});

test('a first message the server calls plain: nothing opens, no cookie, no chat route touched', async (t) => {
  const { f, chats } = await setup(t);
  const r = await chats.first('what is the weather', { dir: '/w/proj' });
  assert.deepEqual(r, { kind: 'plain' });
  assert.equal(chats.owner, null);
  assert.equal(chats.list().length, 0);
  assert.deepEqual(f.calls.map((c) => c.url), ['/api/oc/first']);
  assert.deepEqual(f.calls[0].body, { text: 'what is the weather', settings: { dir: '/w/proj' } });
});

test('a first message that opens a chat: the greeting, the cookie kept in memory and sent on the stream; the snapshot ends the loading', async (t) => {
  const { f, chats } = await setup(t);
  const r = await chats.first('throwaway test text', { dir: '/w/proj', permissions: 'allow' });
  assert.equal(r.kind, 'chat');
  assert.equal(r.greeting, 'hi admin.');
  assert.equal(chats.owner, TOKEN);
  const conv = r.conv;
  assert.equal(conv.title, 'agent · proj');
  await until(() => conv.state);
  assert.equal(conv.loading, null, 'the snapshot ends the loading line');
  const ev = f.calls.find((c) => c.url.endsWith('/events'));
  assert.equal(ev.cookie, `oc_owner=${TOKEN}`);
  assert.deepEqual(conv.chat.queued, [{ id: 'aaaaaaaaaaaa', text: 'also this' }]);

  await conv.prompt('please run ls', 'low');
  const p = f.calls.find((c) => c.url.endsWith('/prompt'));
  assert.deepEqual(p.body, { text: 'please run ls', variant: 'low' });
  assert.equal(p.cookie, `oc_owner=${TOKEN}`);
  await until(() => conv.state && !conv.busy && M.view(conv.state).some((e) => e.kind === 'text'));
  assert.deepEqual(M.view(conv.state).map((e) => e.kind), ['user', 'reasoning', 'tool', 'text']);
  assert.equal(M.view(conv.state)[0].from, 'you', 'lldash.sent marks the owner\'s own message');
});

test('a turn that ends counts as a reply; a question asked is said too', async (t) => {
  const { chats } = await setup(t);
  const { conv } = await chats.first('throwaway test text', {});
  await until(() => conv.state);
  assert.deepEqual(conv.handle({ type: 'session.status', properties: { sessionID: SID, status: { type: 'busy' } } }), { replied: false, asked: false });
  assert.deepEqual(conv.handle({ type: 'session.idle', properties: { sessionID: SID } }), { replied: true, asked: false });
  const asked = conv.handle({ type: 'question.asked', properties: { id: 'que_1', sessionID: SID, questions: [{ question: 'Which?', options: [{ label: 'a' }] }] } });
  assert.equal(asked.asked, true);
  conv.handle({ type: 'lldash.question', id: 'que_1', expiresAt: 12345 });
  assert.equal(conv.state.questions[0].expiresAt, 12345);
  conv.handle({ type: 'lldash.tasks', tasks: [{ title: 'x', status: 'open' }] });
  assert.equal(conv.tasks.tasks.length, 1);
  conv.handle({ type: 'lldash.queued', id: 'bbbbbbbbbbbb', text: 'later' });
  assert.equal(conv.chat.queued.at(-1).text, 'later');
  conv.handle({ type: 'lldash.queue', queued: [] });
  assert.deepEqual(conv.chat.queued, []);
  conv.handle({ type: 'lldash.error', error: 'model refused' });
  assert.equal(conv.error, 'model refused');
  conv.handle({ type: 'lldash.settings', settings: { driver: true } });
  assert.deepEqual(conv.chat.settings, { driver: true });
});

test('queued messages: edit and delete by id; one already sent is the server\'s 409 in words', async (t) => {
  const { f, chats } = await setup(t);
  const { conv } = await chats.first('throwaway test text', {});
  await until(() => conv.state);
  assert.deepEqual(await conv.queueEdit('aaaaaaaaaaaa', 'also this, and that'), [{ id: 'aaaaaaaaaaaa', text: 'also this, and that' }]);
  assert.deepEqual(conv.chat.queued, [{ id: 'aaaaaaaaaaaa', text: 'also this, and that' }]);
  await assert.rejects(() => conv.queueDelete('cccccccccccc'), (err) => err.status === 409 && /already sent/.test(err.message));
  assert.deepEqual(await conv.queueDelete('aaaaaaaaaaaa'), []);
  const qcalls = f.calls.filter((c) => c.url.endsWith('/queue')).map((c) => c.body);
  assert.deepEqual(qcalls[0], { id: 'aaaaaaaaaaaa', text: 'also this, and that' });
  assert.deepEqual(qcalls[2], { id: 'aaaaaaaaaaaa', delete: true });
});

test('the question tool: an answer and a dismissal are the dashboard\'s own route', async (t) => {
  const { f, chats } = await setup(t);
  const { conv } = await chats.first('throwaway test text', {});
  await conv.answer('que_1', [['laptop-3060']]);
  await conv.dismiss('que_2');
  const q = f.calls.filter((c) => c.url.endsWith('/question')).map((c) => c.body);
  assert.deepEqual(q, [{ requestId: 'que_1', answers: [['laptop-3060']] }, { requestId: 'que_2', reject: true }]);
});

test('the server not answering, or asking to wait: the first message stays with the caller', async (t) => {
  const { chats } = await setup(t);
  const later = await chats.first('too many', {});
  assert.equal(later.kind, 'later');
  assert.equal(later.error, 'try again later');
  const dead = new AgentChats({ client: new McClient('http://127.0.0.1:9') });
  assert.deepEqual(await dead.first('anything', {}), { kind: 'none' });
});

test('a dropped stream reconnects and takes the new snapshot; a chat the dashboard lost is said once (404)', async (t) => {
  const { f, chats } = await setup(t);
  const { conv } = await chats.first('throwaway test text', {});
  await until(() => conv.state);
  const n0 = f.calls.filter((c) => c.url.endsWith('/events')).length;
  f.endStreams();
  await until(() => f.calls.filter((c) => c.url.endsWith('/events')).length > n0, 4000);
  await until(() => conv.streaming);
  chats.owner = 'X'.repeat(43);   // the dashboard no longer knows this owner: its routes answer 404
  f.endStreams();
  await until(() => /not on the dashboard any more/.test(conv.error || ''), 5000);
});

test('the history that never arrives: the loading line becomes an error after 20 s', async () => {
  let now = 0;
  const ticks = [];
  const timers = { setTimeout: () => 0, clearTimeout() {}, setInterval: (fn) => { ticks.push(fn); return 1; }, clearInterval() {} };
  const client = { openStream: () => new Promise(() => {}), request: async () => ({ ok: true, status: 200, data: {} }) };
  const chats = new AgentChats({ client, now: () => now, timers });
  const conv = chats.open({ id: ID, dir: '/w', pinned: 'lab', title: 'Lab manager' });
  assert.equal(conv.title, 'Lab manager');
  assert.deepEqual(conv.loading, { since: 0, failed: null });
  now = 21000;
  ticks[0]();
  assert.match(conv.loading.failed, /nothing arrived in 20 s/);
});

test('forget: the dashboard drops the chat (DELETE) and so does the list', async (t) => {
  const { f, chats } = await setup(t);
  const { conv } = await chats.first('throwaway test text', {});
  assert.equal(await chats.forget(conv.id), true);
  assert.equal(chats.list().length, 0);
  assert.ok(f.calls.some((c) => c.method === 'DELETE' && c.url === `/api/oc/chats/${ID}` && c.cookie === `oc_owner=${TOKEN}`));
});

// 2026-12-08: the interaction modes in a word and /mode's names (a / p / i, as llm-launch asks)
test('parseMode / modeWord: the mode ids, a word of them, their first letters; the tab title carries the word', async () => {
  const { parseMode, modeWord } = await import('../src/agentchat.js');
  assert.equal(parseMode('i'), 'interactive');
  assert.equal(parseMode('a'), 'autonomous');
  assert.equal(parseMode('plan'), 'plan-first');
  assert.equal(parseMode('Plan first'), 'plan-first');
  assert.equal(parseMode('plan-first'), 'plan-first');
  assert.equal(parseMode('loud'), null);
  assert.equal(parseMode(''), null);
  assert.equal(modeWord('plan-first'), 'plan first');
  assert.equal(modeWord(null), null);
});
