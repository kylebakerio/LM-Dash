// Chat's opencode runner (src/ocrunner.js + the /oc commands in src/modes/chat.js, 2026-12-01). A fake opencode serve
// (the recorded 1.18.34 event stream replayed) and a fake runner for the Chat view: nothing starts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { render } from 'ink-testing-library';
import { createRequire } from 'node:module';
import { OcRunner, ocEntries, RUNNER_DEFAULTS } from '../src/ocrunner.js';
import { createAppStore } from '../src/state.js';

const require = createRequire(import.meta.url);
const C = require('../../lib/occonfig.js');
const M = require('../../ui/occhat/model.js');
const EVENTS = fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), '..', '..', 'test', 'fixtures', 'opencode-events-1.18.34.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const SID = EVENTS.find((e) => e.type === 'session.created').properties.sessionID;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function labHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ocrunner-'));
  const p = C.agentPaths(home, { driver: '~/plug/opencode-task-driver.js', systemPromptPlugin: '~/plug/system-prompt.js', prompt: '~/prompts/p.md', sidebar: '~/plug/driver-tui.tsx', driverVersion: '0.4.4-cb2' });
  const put = (f, t) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, t); };
  put(p.driver, '// opencode-task-driver 0.4.4-cb2 -- built\n');
  put(p.systemPromptPlugin, '//\n');
  put(p.prompt, 'You are a coding agent.\n');
  return { home, p };
}

class FakeServe {
  constructor(o) { FakeServe.last = this; this.o = o; this.calls = []; this.listener = null; }
  async start() { this.calls.push(['start']); return 'http://127.0.0.1:1'; }
  subscribe(dir, fn) { this.listener = fn; return () => { this.listener = null; }; }
  async createSession(dir) { this.calls.push(['session', dir]); return { id: SID }; }
  async prompt(sid, dir, text, o) { this.calls.push(['prompt', sid, dir, text, o]); setTimeout(() => { for (const e of EVENTS) this.listener && this.listener(e); }, 5); }
  async abort(sid, dir) { this.calls.push(['abort', sid, dir]); }
  async replyPermission(id, dir, r) { this.calls.push(['reply', id, dir, r]); }
  async replyQuestion(id, dir, answers) { this.calls.push(['answer', id, dir, answers]); }
  async rejectQuestion(id, dir) { this.calls.push(['reject', id, dir]); }
  async stop() { this.calls.push(['stop']); }
  killNow() {}
}

test('OcRunner: a serve-mode launch (yolo by default, the configured driver + prompt), a session, a message with its variant, the stream reduced', async () => {
  const { home, p } = labHome();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ocwork-'));
  const seen = [];
  const r = new OcRunner({ dir, target: { baseURL: 'http://127.0.0.1:9/v1', port: 9, ctx: 32768, model: 'm', engine: 'llama' }, paths: p, home, env: {}, ServeImpl: FakeServe, onState: (s) => seen.push(s.status) });
  assert.deepEqual({ ...RUNNER_DEFAULTS }, { docs: false, permissions: 'allow', agent: 'build' }, 'driver / prompt: on where configured');
  assert.equal(await r.start(), true);
  const cfg = JSON.parse(FakeServe.last.o.env.OPENCODE_CONFIG_CONTENT);
  // 2026-12-07: Chat answers opencode's question tool (as the dashboard's agent chats do since 7e88ab1): it is offered
  assert.deepEqual(cfg.permission, { '*': 'allow', task: 'deny' });
  assert.ok(!cfg.provider.lldash.models['lldash-32k'].options, 'thinking default: no base level (the server template decides)');
  assert.equal(FakeServe.last.o.cwd, dir);
  await r.send('please run ls', { variant: 'low' });
  assert.deepEqual(FakeServe.last.calls.find((c) => c[0] === 'prompt'), ['prompt', SID, dir, 'please run ls', { variant: 'low' }]);
  await sleep(30);
  assert.equal(r.state.busy, false);
  const v = M.view(r.state);
  assert.deepEqual(v.map((e) => e.kind), ['user', 'reasoning', 'tool', 'text']);
  assert.equal(v[0].from, 'you');
  await r.stop();
  assert.ok(seen.includes('starting') && seen.includes('ready') && seen.at(-1) === 'stopped');
  assert.deepEqual(C.recentDirs(path.join(home, '.llama-cli', 'opencode', 'state.json')), [dir]);
});

test('OcRunner: a start that fails is an error state with the reason; nothing is left running', async () => {
  const { home, p } = labHome();
  class Broken extends FakeServe { async start() { throw new Error('opencode serve exited (1) before it listened: bad config'); } }
  const r = new OcRunner({ dir: home, target: { baseURL: 'x', port: 9, ctx: 4096, model: 'm' }, paths: p, home, env: {}, ServeImpl: Broken });
  assert.equal(await r.start(), false);
  assert.equal(r.status, 'error');
  assert.match(r.error, /bad config/);
  assert.ok(Broken.last.calls.some((c) => c[0] === 'stop'));
});

test('ocEntries: thinking + answer as one model turn, each tool call its own line', () => {
  let st = M.initial(SID, { sent: ['please run ls'] });
  for (const e of EVENTS) st = M.reduce(st, e);
  const en = ocEntries(st);
  assert.deepEqual(en.map((e) => e.kind), ['user', 'assistant', 'tool', 'assistant']);
  assert.equal(en[1].reasoning, 'I should list files.');
  assert.equal(en[1].text, '');
  assert.match(en[2].label, /^bash: ls -> done$/);
  assert.equal(en[3].text, 'Done. Here is my answer from the stub.');
});

function fakeRunnerFactory(record) {
  return async ({ dir, settings, onState }) => {
    const r = {
      dir, settings, status: 'stopped', state: null,
      snapshot() { return { status: this.status, error: null, dir, state: this.state, settings, target: { ctx: 32768, model: '/m/Qwen.gguf' } }; },
      async start() { this.status = 'ready'; this.state = M.initial(SID); onState(this.snapshot()); return true; },
      async send(text, o) {
        record.push(['send', text, o]);
        this.state = { ...M.noteSent(this.state, text), busy: true };
        onState(this.snapshot());
        const upto = EVENTS.findIndex((e) => e.type === 'permission.asked');
        for (const e of EVENTS.slice(0, upto + 1)) this.state = M.reduce(this.state, e);
        onState(this.snapshot());
      },
      async reply(id, rep) {
        record.push(['reply', id, rep]);
        const from = EVENTS.findIndex((e) => e.type === 'permission.asked') + 1;
        for (const e of EVENTS.slice(from)) this.state = M.reduce(this.state, e);
        onState(this.snapshot());
      },
      async abort() { record.push(['abort']); },
      async stop() { record.push(['stop']); this.status = 'stopped'; },
      async newSession() { record.push(['new']); this.state = M.initial('ses_new'); onState(this.snapshot()); },
    };
    record.push(['create', dir, settings]);
    return r;
  };
}

function chatView(record) {
  return import('../src/modes/chat.js').then(({ Chat }) => {
    const appStore = createAppStore();
    appStore.onConnState('live');
    appStore.onSSEEvent({ state: 'ready', model: '/m/Qwen.gguf', launchCommand: '/x/llama-server -m /m/Qwen.gguf --port 8080', launchConfig: {}, log: '' });
    const client = { getJson: async () => ({}), postJson: async () => ({}), postStream: async () => { throw new Error('the raw endpoint must not be used'); }, connect() {}, close() {} };
    return render(React.createElement(Chat, {
      client, appStore, serverUrl: 'http://localhost:3000', modeGateRef: { current: false }, onMode: () => {}, onExit: () => {}, onShowHelp: () => {},
      ocRunnerFactory: fakeRunnerFactory(record),
    }));
  });
}

async function type(view, text) { view.stdin.write(text); await sleep(20); view.stdin.write('\r'); await sleep(80); }

test('chat: /oc on <dir> switches to the opencode runner; a message goes to it with the thinking level; tools and the answer render', async (t) => {
  const record = [];
  const view = await chatView(record);
  t.after(view.unmount);
  await sleep(40);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'occhat-'));
  await type(view, `/oc on ${dir}`);
  assert.deepEqual(record[0].slice(0, 2), ['create', dir]);
  let out = view.lastFrame();
  assert.match(out, /opencode/);
  assert.ok(out.includes(path.basename(dir)), 'where it runs is on screen');
  await type(view, 'please run ls');
  assert.deepEqual(record.find((r) => r[0] === 'send'), ['send', 'please run ls', { variant: 'xhigh' }]);
  out = view.lastFrame();
  assert.match(out, /allow bash: ls\?/, 'the permission question');
  view.stdin.write('y');
  await sleep(80);
  assert.deepEqual(record.find((r) => r[0] === 'reply').slice(2), ['once']);
  out = view.lastFrame();
  assert.match(out, /bash: ls -> done/);
  assert.match(out, /Done\. Here is my answer from the stub\./);
  assert.match(out, /You: please run ls/);
});

test('chat: /oc off goes back to the raw chat and stops opencode; Esc while busy aborts', async (t) => {
  const record = [];
  const view = await chatView(record);
  t.after(view.unmount);
  await sleep(40);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'occhat-'));
  await type(view, `/oc on ${dir}`);
  await type(view, 'please run ls');
  view.stdin.write('\u001b');
  await sleep(80);
  assert.ok(record.some((r) => r[0] === 'abort'), 'Esc aborts the opencode session');
  await type(view, '/oc off');
  assert.ok(record.some((r) => r[0] === 'stop'));
  assert.doesNotMatch(view.lastFrame(), /runner: opencode/);
});

test('chat: /oc with a directory that does not exist says so and starts nothing', async (t) => {
  const record = [];
  const view = await chatView(record);
  t.after(view.unmount);
  await sleep(40);
  await type(view, '/oc on /no/such/dir/here');
  assert.equal(record.length, 0);
  assert.match(view.lastFrame(), /not a directory/);
});

// 2026-12-07: the question tool in Chat (the dashboard's chats answer it since 7e88ab1), queued messages, the driver's tasks
const ASK = { type: 'question.asked', properties: { id: 'que_1', sessionID: SID, questions: [{ question: 'Which lane?', options: [{ label: 'laptop-3060' }] }] } };
const BUSY = { type: 'session.status', properties: { sessionID: SID, status: { type: 'busy' } } };
const IDLE = { type: 'session.idle', properties: { sessionID: SID } };

async function readyRunner(o = {}) {
  const { home, p } = labHome();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ocwork-'));
  const r = new OcRunner({ dir, target: { baseURL: 'http://127.0.0.1:9/v1', port: 9, ctx: 32768, model: 'm', engine: 'llama' }, paths: p, home, env: { XDG_DATA_HOME: path.join(home, 'xdg') }, ServeImpl: FakeServe, ...o });
  await r.start();
  return { r, home, dir, serve: FakeServe.last };
}

test('OcRunner: a question asked is answered (or dismissed) through opencode\'s own calls; it says when it goes on by itself', async () => {
  const { r, dir, serve } = await readyRunner();
  serve.listener(ASK);
  assert.equal(r.state.questions.length, 1);
  assert.ok(r.state.questions[0].expiresAt > Date.now() + 29 * 60000, 'it goes on without an answer in 30 min');
  await r.answer('que_1', [['laptop-3060']]);
  assert.deepEqual(serve.calls.find((c) => c[0] === 'answer'), ['answer', 'que_1', dir, [['laptop-3060']]]);
  await r.dismiss('que_2');
  assert.deepEqual(serve.calls.find((c) => c[0] === 'reject'), ['reject', 'que_2', dir]);
  await r.stop();
});

test('OcRunner: a question nobody answers in time: the agent is told to go on with its best judgment', async () => {
  const { r, serve } = await readyRunner({ questionTimeoutMs: 30 });
  serve.listener(ASK);
  await sleep(80);
  const a = serve.calls.find((c) => c[0] === 'answer');
  assert.ok(a, 'answered for the owner');
  assert.match(a[3][0][0], /no answer within .*: the user may be away\. Go on with your best judgment/);
  serve.listener({ ...ASK, properties: { ...ASK.properties, id: 'que_2', questions: [{ question: 'Pick', options: [{ label: 'a' }], custom: false }] } });
  await sleep(80);
  assert.ok(serve.calls.some((c) => c[0] === 'reject' && c[1] === 'que_2'), 'one that takes no typed answer is dismissed');
  await r.stop();
});

test('OcRunner: a message while a turn runs is queued; edited, deleted; the rest goes in as ONE next turn', async () => {
  const { r, serve } = await readyRunner();
  serve.listener(BUSY);
  assert.equal(r.state.busy, true);
  const a = await r.send('first extra');
  const b = await r.send('second extra');
  assert.equal(a.queued, true);
  assert.deepEqual(r.snapshot().queued.map((q) => q.text), ['first extra', 'second extra']);
  r.editQueued(b.id, 'second, changed');
  assert.throws(() => r.removeQueued('nope'), /already sent/);
  assert.equal(serve.calls.filter((c) => c[0] === 'prompt').length, 0, 'nothing sent while busy');
  serve.listener(IDLE);
  await sleep(20);
  const sent = serve.calls.filter((c) => c[0] === 'prompt');
  assert.equal(sent.length, 1);
  assert.equal(sent[0][3], 'first extra\n\nsecond, changed');
  assert.deepEqual(r.snapshot().queued, []);
  await r.stop();
});

test('OcRunner: the task driver\'s tasks for the session, from its own file', async () => {
  const { r, home } = await readyRunner({ tasksMs: 20 });
  const f = path.join(home, 'xdg', 'opencode', 'task-driver', `${SID}.json`);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify({ tasks: [{ id: 1, title: 'read the code', status: 'done' }, { id: 2, title: 'fix it', status: 'open' }] }));
  await sleep(80);
  assert.deepEqual(r.snapshot().tasks.tasks.map((t) => t.title), ['read the code', 'fix it']);
  await r.stop();
});
