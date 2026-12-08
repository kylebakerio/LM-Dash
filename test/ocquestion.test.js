'use strict';
// opencode's question tool ("ask a question") in the dashboard's agent chats (2026-12-07, Kyle). Until now serve mode
// denied it (12-04: a model called it, no UI answered, the Lab manager sat frozen 5 h). Now the dashboard's chats offer
// it with its UI: the question and its options in the chat, an answer by a click or typed, sent through opencode's API
// (POST /question/:id/reply {answers: [[label]]}) so the turn goes on; Stop still rejects it; with no answer in
// questionTimeoutMs (30 min) the agent is told to go on on its own judgment and say what it assumed -- said in the chat.
// dash-cli's Chat runner answers it too since 12-07 (dash-cli/src/ocrunner.js passes questions: true); the default stays deny.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { parseHTML } = require('linkedom');
const M = require('../ui/occhat/model.js');
const C = require('../lib/occonfig.js');
const S = require('../lib/ocsessions.js');
const OS = require('../lib/ocserve.js');

const SID = 'ses_q1';
const ASK = { type: 'question.asked', properties: { id: 'que_1', sessionID: SID, questions: [{ question: 'Which lane should the pilot run on?', header: 'Pilot lane', options: [{ label: 'laptop-3060', description: '12 GB, idle' }, { label: 'local-rocm1', description: 'after Avalon' }] }], tool: { messageID: 'm1', callID: 'c1' } } };

test('the reducer: a question asked is listed; replied or rejected, it goes', () => {
    let st = M.initial(SID);
    assert.deepStrictEqual(st.questions, []);
    st = M.reduce(st, ASK);
    assert.strictEqual(st.questions.length, 1);
    assert.strictEqual(st.questions[0].id, 'que_1');
    assert.strictEqual(st.questions[0].questions[0].header, 'Pilot lane');
    assert.strictEqual(M.reduce(st, { type: 'question.replied', properties: { sessionID: SID, requestID: 'que_1', answers: [['laptop-3060']] } }).questions.length, 0);
    assert.strictEqual(M.reduce(st, { type: 'question.rejected', properties: { sessionID: SID, requestID: 'que_1' } }).questions.length, 0);
    assert.strictEqual(M.reduce(st, { ...ASK, properties: { ...ASK.properties, sessionID: 'other' } }).questions.length, 1, 'another session\'s question is not ours');
    assert.strictEqual(M.busyLine({ ...st, busy: true }), 'working · waiting for your answer');
});

test('config: serve mode keeps the question tool only when the caller has the UI for it (questions: true), else the deny', () => {
    const TARGET = { baseURL: 'http://127.0.0.1:8095/v1', ctx: 65536, model: '/m/q.gguf', port: 8095 };
    const p = C.agentPaths(os.tmpdir(), {});
    const cli = C.buildConfig({ target: TARGET, settings: { driver: false, prompt: false }, paths: p, mode: 'serve' });
    assert.strictEqual(cli.permission.question, 'deny');
    const dash = C.buildConfig({ target: TARGET, settings: { driver: false, prompt: false }, paths: p, mode: 'serve', questions: true });
    assert.ok(!('question' in dash.permission), 'the dashboard: the tool is offered');
    assert.ok(!dash.tools || dash.tools.question !== false);
    assert.strictEqual(dash.permission.task, 'deny', 'the subagent task tool stays off');
});

test('the serve: replyQuestion and rejectQuestion are opencode\'s own calls', async (t) => {
    const calls = [];
    const srv = http.createServer((req, res) => {
        let body = '';
        req.on('data', (c) => { body += c; });
        req.on('end', () => { calls.push([req.method, new URL(req.url, 'http://x').pathname, body ? JSON.parse(body) : null]); res.writeHead(200, { 'content-type': 'application/json' }); res.end('true'); });
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    t.after(() => srv.close());
    const sv = new OS.OcServe({ bin: 'opencode', cwd: '/w', env: {} });
    sv.url = `http://127.0.0.1:${srv.address().port}`;
    await sv.replyQuestion('que_1', '/w', [['laptop-3060']]);
    await sv.rejectQuestion('que_2', '/w');
    assert.deepStrictEqual(calls, [['POST', '/question/que_1/reply', { answers: [['laptop-3060']] }], ['POST', '/question/que_2/reject', null]]);
});

class FakeServe {
    constructor(o) { this.o = o; this.calls = []; this.listeners = new Set(); FakeServe.all.push(this); }
    async start() { return 'http://127.0.0.1:1'; }
    subscribe(dir, fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
    async createSession() { return { id: SID }; }
    async prompt() { setTimeout(() => this.emit({ type: 'session.status', properties: { sessionID: SID, status: { type: 'busy' } } }), 2); }
    emit(e) { for (const l of this.listeners) l(e); }
    async abort(sid, dir) { this.calls.push(['abort', sid]); }
    async replyQuestion(id, dir, answers) { this.calls.push(['answer', id, answers]); }
    async rejectQuestion(id) { this.calls.push(['reject', id]); }
    async replyPermission() {}
    async messages() { return []; }
    async stop() {}
    killNow() {}
}
FakeServe.all = [];
function manager(over = {}) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ocquestion-'));
    const dir = path.join(home, 'work'); fs.mkdirSync(dir);
    const m = S.createManager({ home, paths: C.agentPaths(home, {}), allowRoots: [dir], ServeImpl: FakeServe, target: async () => ({ baseURL: 'x', port: 1, ctx: 4096, model: 'm' }), env: {}, sweepMs: 0, ...over });
    return { m, dir };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('the manager: the dashboard\'s chats offer the tool; an answer goes to opencode; the question carries when it goes on without one', async () => {
    FakeServe.all = [];
    const { m, dir } = manager({ questionTimeoutMs: 60000 });
    const chat = await m.open({ dir, settings: {} });
    const cfg = JSON.parse(FakeServe.all[0].o.env.OPENCODE_CONFIG_CONTENT);
    assert.ok(!('question' in cfg.permission), 'offered');
    const seen = [];
    m.subscribe(chat.id, (e) => seen.push(e));
    await m.prompt(chat.id, 'go');
    await sleep(10);
    const before = Date.now();
    FakeServe.all[0].emit(ASK);
    const q = m.get(chat.id).state.questions[0];
    assert.ok(q.expiresAt >= before + 59000 && q.expiresAt <= Date.now() + 60000, 'when it goes on without an answer');
    assert.ok(seen.some((e) => e.type === 'lldash.question' && e.id === 'que_1' && e.expiresAt === q.expiresAt), 'the page is told');
    await m.answerQuestion(chat.id, 'que_1', [['laptop-3060']]);
    assert.deepStrictEqual(FakeServe.all[0].calls, [['answer', 'que_1', [['laptop-3060']]]]);
    await assert.rejects(m.answerQuestion(chat.id, 'que_1', 'not a list'), /answers/);
    await m.rejectQuestion(chat.id, 'que_9');
    assert.deepStrictEqual(FakeServe.all[0].calls.pop(), ['reject', 'que_9']);
    m.stopTimer();
});

test('the manager: no answer in time -> the agent is told to go on and say what it assumed; the chat says so; Stop rejects instead', async () => {
    FakeServe.all = [];
    const { m, dir } = manager({ questionTimeoutMs: 30 });
    const chat = await m.open({ dir, settings: {} });
    await m.prompt(chat.id, 'go');
    await sleep(10);
    FakeServe.all[0].emit(ASK);
    await sleep(60);
    const [call] = FakeServe.all[0].calls.filter((c) => c[0] === 'answer');
    assert.ok(call, 'answered for the owner');
    assert.match(call[2][0][0], /no answer .*go on with your best judgment.*assum/i);
    const v = M.view(m.get(chat.id).state);
    assert.ok(v.some((e) => e.kind === 'user' && /question: no answer in/.test(e.text)), 'said in the chat');
    // a question that does not take a typed answer is rejected instead
    FakeServe.all[0].emit({ ...ASK, properties: { ...ASK.properties, id: 'que_2', questions: [{ ...ASK.properties.questions[0], custom: false }] } });
    await sleep(60);
    assert.ok(FakeServe.all[0].calls.some((c) => c[0] === 'reject' && c[1] === 'que_2'));
    // Stop: the timer goes (opencode's own pending questions are rejected by the serve's abort)
    FakeServe.all[0].emit({ ...ASK, properties: { ...ASK.properties, id: 'que_3' } });
    await m.abort(chat.id, { owner: true });
    await sleep(60);
    assert.ok(!FakeServe.all[0].calls.some((c) => c[1] === 'que_3'), 'no late answer after Stop');
    m.stopTimer();
});

function root() { const { document } = parseHTML('<html><body><div id="c"></div></body></html>'); return document.getElementById('c'); }
const CHAT = { id: 'a'.repeat(32), dir: '/w', settings: {} };

test('the view: the question with its options; a click answers it; several picks or a typed answer go with Send; Dismiss rejects', async () => {
    const { renderView } = await import('../ui/occhat/index.js');
    const r = root();
    const answered = [], dismissed = [];
    let st = M.reduce({ ...M.initial(SID), busy: true }, ASK);
    st = { ...st, questions: st.questions.map((q) => ({ ...q, expiresAt: Date.now() + 30 * 60000 })) };
    const opts = { chat: CHAT, onStop: () => {}, onAnswer: (id, a) => answered.push([id, a]), onDismiss: (id) => dismissed.push(id) };
    renderView(r, st, opts);
    const box = r.querySelector('[data-oc-question="que_1"]');
    assert.ok(box);
    assert.match(box.textContent, /Pilot lane/);
    assert.match(box.textContent, /Which lane should the pilot run on\?/);
    assert.match(box.textContent, /12 GB, idle/);
    assert.match(box.textContent, /goes on without an answer at/, 'the timeout in words');
    const opt = [...box.querySelectorAll('[data-oc-option]')];
    assert.deepStrictEqual(opt.map((b) => b.getAttribute('data-oc-option')), ['laptop-3060', 'local-rocm1']);
    opt[0].click();
    assert.deepStrictEqual(answered, [['que_1', [['laptop-3060']]]], 'one question, one pick: answered at once');
    assert.ok(box.querySelector('[data-oc-answer-send]').disabled, 'sent: no second answer');
    // typed (another question)
    const typedSt = M.reduce({ ...M.initial(SID), busy: true }, { ...ASK, properties: { ...ASK.properties, id: 'que_t' } });
    const r3 = root();
    renderView(r3, typedSt, opts);
    const b3 = r3.querySelector('[data-oc-question="que_t"]');
    b3.querySelector('[data-oc-answer-text]').value = 'the 4090 laptop instead';
    b3.querySelector('[data-oc-answer-send]').click();
    assert.deepStrictEqual(answered[1], ['que_t', [['the 4090 laptop instead']]]);
    box.querySelector('[data-oc-answer-dismiss]').click();
    assert.deepStrictEqual(dismissed, ['que_1']);
    // several picks (multiple): toggled, then Send
    const multi = M.reduce({ ...M.initial(SID), busy: true }, { ...ASK, properties: { ...ASK.properties, id: 'que_m', questions: [{ ...ASK.properties.questions[0], multiple: true }] } });
    const r2 = root();
    renderView(r2, multi, opts);
    const b2 = r2.querySelector('[data-oc-question="que_m"]');
    for (const b of b2.querySelectorAll('[data-oc-option]')) b.click();
    assert.strictEqual(answered.length, 2, 'not sent on a click');
    assert.match(b2.querySelector('[data-oc-option="laptop-3060"]').textContent, /^✓ /, 'a pick says so in words');
    b2.querySelector('[data-oc-answer-send]').click();
    assert.deepStrictEqual(answered[2], ['que_m', [['laptop-3060', 'local-rocm1']]]);
    assert.match(r2.querySelector('[data-oc-busy]').textContent, /waiting for your answer/);
});

test('the route: POST /api/oc/chats/:id/question {requestId, answers} or {requestId, reject: true}', async (t) => {
    const R = require('../lib/ocroutes.js');
    const G = require('../lib/ocgate.js');
    const ID = 'c'.repeat(32);
    const calls = [];
    const mgr = {
        roots: () => [], get: (id) => (id === ID ? { id, owner: mgr.owner } : null), async load() { return null; },
        async open(o) { mgr.owner = o.owner; return { id: ID, dir: o.dir, title: 'x', settings: {} }; },
        async answerQuestion(id, rq, a) { calls.push(['answer', id, rq, a]); }, async rejectQuestion(id, rq) { calls.push(['reject', id, rq]); },
        statuses: () => [], rebind() {},
    };
    const gf = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ocq-')), 'gate.json');
    G.setPassphrase(gf, 'phrase-for-a-test-only');
    const parseBody = (req) => new Promise((res) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => res(b)); });
    const routes = R.createRoutes({ manager: mgr, gate: G.createGate({ file: gf }), parseBody, backends: () => [], target: async () => ({}) });
    const srv = http.createServer(async (req, res) => { if (!(await routes.handle(req, res))) { res.writeHead(404); res.end(); } });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    t.after(() => srv.close());
    const base = `http://127.0.0.1:${srv.address().port}`;
    const post = (u, b, h = {}) => fetch(base + u, { method: 'POST', headers: { 'Content-Type': 'application/json', ...h }, body: JSON.stringify(b) });
    const first = await post('/api/oc/first', { text: 'phrase-for-a-test-only', settings: { dir: '/w' } });
    const H = { Cookie: (first.headers.get('set-cookie') || '').split(';')[0] };
    assert.strictEqual((await post(`/api/oc/chats/${ID}/question`, { requestId: 'que_1', answers: [['a']] }, H)).status, 200);
    assert.strictEqual((await post(`/api/oc/chats/${ID}/question`, { requestId: 'que_1', reject: true }, H)).status, 200);
    assert.strictEqual((await post(`/api/oc/chats/${ID}/question`, { answers: [['a']] }, H)).status, 400, 'which question?');
    assert.deepStrictEqual(calls, [['answer', ID, 'que_1', [['a']]], ['reject', ID, 'que_1']]);
});
