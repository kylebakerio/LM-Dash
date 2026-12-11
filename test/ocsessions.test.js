'use strict';
// The dashboard's opencode chats (lib/ocsessions.js, Kyle 2026-12-01): N chats at once, each its own opencode session,
// stream, stop and state (kept on the server, so a reloaded page picks it up); one `opencode serve` per directory and
// setup, shared by the chats that match, stopped when idle; directories only under the owner's allowlist. A fake
// opencode serve here (the recorded 1.18.34 stream replayed per session): nothing starts.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const C = require('../lib/occonfig.js');
const S = require('../lib/ocsessions.js');
const M = require('../ui/occhat/model.js');

const EVENTS = fs.readFileSync(path.join(__dirname, 'fixtures', 'opencode-events-1.18.34.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const SID0 = EVENTS.find((e) => e.type === 'session.created').properties.sessionID;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let nSes = 0;
class FakeServe {
    constructor(o) { this.o = o; this.calls = []; this.listeners = new Set(); this.stopped = false; FakeServe.all.push(this); }
    async start() { return 'http://127.0.0.1:1'; }
    subscribe(dir, fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
    async createSession(dir) { nSes += 1; this.calls.push(['session', dir]); return { id: `ses_fake${nSes}` }; }
    async prompt(sid, dir, text, o) {
        this.calls.push(['prompt', sid, dir, text, o]);
        const evs = EVENTS.map((e) => JSON.parse(JSON.stringify(e).split(SID0).join(sid)).valueOf()).map((e) => {
            if (e.type === 'message.part.updated' && e.properties.part.type === 'text' && e.properties.part.text === 'please run ls') e.properties.part.text = text;
            return e;
        });
        setTimeout(() => { for (const e of evs) for (const l of this.listeners) l(e); }, 5);
    }
    async abort(sid, dir) { this.calls.push(['abort', sid, dir]); }
    async replyPermission(id, dir, r) { this.calls.push(['reply', id, dir, r]); }
    async messages(sid) { return [{ info: { id: 'msg_1', role: 'user', sessionID: sid }, parts: [{ id: 'p1', type: 'text', text: 'earlier' }] }]; }
    async stop() { this.stopped = true; this.calls.push(['stop']); }
    killNow() { this.stopped = true; }
}
FakeServe.all = [];

function setup(over = {}) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ocsessions-'));
    const p = C.agentPaths(home, { driver: '~/plug/opencode-task-driver.js', systemPromptPlugin: '~/plug/system-prompt.js', prompt: '~/prompts/p.md' });
    const put = (f, t) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, t); };
    put(p.driver, '// opencode-task-driver 0.4.4-cb2 -- built\n');
    put(p.systemPromptPlugin, '//\n');
    put(p.prompt, 'You are a coding agent.\n');
    const code = path.join(home, 'code');
    const a = path.join(code, 'proj-a'), b = path.join(code, 'proj-b');
    fs.mkdirSync(a, { recursive: true }); fs.mkdirSync(b, { recursive: true });
    fs.mkdirSync(path.join(home, 'private'));
    let target = { baseURL: 'http://127.0.0.1:8095/v1', port: 8095, ctx: 65536, model: '/m/q.gguf', engine: 'llama' };
    const m = S.createManager({ home, paths: p, allowRoots: [code], ServeImpl: FakeServe, target: async () => target, env: { PATH: '/bin', HOME: home, SECRET_TOKEN: 'x' }, sweepMs: 0, ...over });
    return { home, p, code, a, b, m, setTarget: (t) => { target = t; } };
}

test('directories: only under the allowlist (after resolving links); not a directory -> refused', async () => {
    const { m, a, home, code } = setup();
    assert.strictEqual(m.allowedDir(a), fs.realpathSync(a));
    assert.throws(() => m.allowedDir(path.join(home, 'private')), /not under/);
    fs.mkdirSync(code + '-evil');
    assert.throws(() => m.allowedDir(code + '-evil'), /not under/, 'a prefix is not a parent');
    fs.symlinkSync(path.join(home, 'private'), path.join(code, 'sneaky'));
    assert.throws(() => m.allowedDir(path.join(code, 'sneaky')), /not under/);
    assert.throws(() => m.allowedDir(path.join(code, 'nope')), /not a directory/);
    assert.throws(() => m.allowedDir('relative/dir'), /absolute/);
    assert.deepStrictEqual(S.agentDirs({ agentDirs: ['~/code', '/srv/x'] }, home), [path.join(home, 'code'), '/srv/x'], 'from dashboard.config.json agentDirs, ~ expanded');
    assert.deepStrictEqual(S.agentDirs({}, home), [], 'none configured: none');
});

test('open + prompt: yolo by default, the lab setup, a minimal env; the stream lands in the chat\'s state', async () => {
    FakeServe.all = [];
    const { m, a } = setup();
    const chat = await m.open({ dir: a, settings: {} });
    assert.match(chat.id, /^[0-9a-f]{32}$/, 'an unguessable id: it is the chat\'s key');
    const sv = FakeServe.all[0];
    const cfg = JSON.parse(sv.o.env.OPENCODE_CONFIG_CONTENT);
    // 2026-12-07: the dashboard's chats answer opencode's question tool (test/ocquestion.test.js); the task tool stays off
    assert.deepStrictEqual(cfg.permission, { '*': 'allow', task: 'deny' });
    assert.strictEqual(cfg.tools.question, undefined);
    assert.strictEqual(cfg.plugin.length, 2);
    assert.strictEqual(sv.o.cwd, fs.realpathSync(a));
    assert.ok(!('SECRET_TOKEN' in sv.o.env), 'the dashboard\'s own env does not reach the agent');
    assert.strictEqual(sv.o.env.PATH, '/bin');
    const got = [];
    const unsub = m.subscribe(chat.id, (e) => got.push(e.type));
    await m.prompt(chat.id, 'please run ls', 'low');
    assert.deepStrictEqual(sv.calls.find((c) => c[0] === 'prompt').slice(3), ['please run ls', { variant: 'low' }]);
    await sleep(40);
    unsub();
    const st = m.get(chat.id).state;
    assert.deepStrictEqual(M.view(st).map((e) => e.kind), ['user', 'reasoning', 'tool', 'text']);
    assert.strictEqual(M.view(st)[0].from, 'you');
    assert.strictEqual(got[0], 'lldash.snapshot');
    assert.ok(got.includes('session.idle'));
    assert.strictEqual(m.get(chat.id).title, 'please run ls');
});

test('several chats at once: same dir + setup share one opencode serve, each its own session and state; another dir gets its own', async () => {
    FakeServe.all = [];
    const { m, a, b } = setup();
    const c1 = await m.open({ dir: a, settings: {}, owner: 'k'.repeat(64) });
    const c2 = await m.open({ dir: a, settings: {} });
    const c3 = await m.open({ dir: b, settings: {}, owner: 'k'.repeat(64) });
    const c4 = await m.open({ dir: a, settings: { driver: false } });
    assert.strictEqual(FakeServe.all.length, 3);
    assert.notStrictEqual(m.get(c1.id).sessionID, m.get(c2.id).sessionID);
    await m.prompt(c1.id, 'one', null);
    await m.prompt(c2.id, 'two', null);
    await sleep(40);
    assert.strictEqual(M.view(m.get(c1.id).state)[0].text, 'one');
    assert.strictEqual(M.view(m.get(c2.id).state)[0].text, 'two');
    assert.deepStrictEqual(M.view(m.get(c3.id).state), []);
    assert.deepStrictEqual(m.statuses([c1.id, c3.id, 'f'.repeat(32)], 'k'.repeat(64)).map((s) => s.id), [c1.id, c3.id], 'unknown ids are left out');
    await m.abort(c4.id);
    assert.ok(FakeServe.all[2].calls.some((c) => c[0] === 'abort'));
});

test('a permission answer and an abort go to the chat\'s own serve and session', async () => {
    FakeServe.all = [];
    const { m, a } = setup();
    const c = await m.open({ dir: a, settings: { permissions: 'ask' } });
    await m.reply(c.id, 'per_1', 'once');
    await m.abort(c.id);
    const calls = FakeServe.all[0].calls;
    assert.deepStrictEqual(calls.find((x) => x[0] === 'reply'), ['reply', 'per_1', fs.realpathSync(a), 'once']);
    assert.deepStrictEqual(calls.find((x) => x[0] === 'abort'), ['abort', m.get(c.id).sessionID, fs.realpathSync(a)]);
    await assert.rejects(m.reply(c.id, 'per_1', 'sure'), /once, always or reject/);
});

test('idle serves are stopped; the chat keeps its session and starts a serve again on its next message', async () => {
    FakeServe.all = [];
    let now = 0;
    const { m, a } = setup({ idleMs: 1000, now: () => now });
    const c = await m.open({ dir: a, settings: {} });
    const sid = m.get(c.id).sessionID;
    now = 500; m.sweep();
    assert.strictEqual(FakeServe.all[0].stopped, false);
    now = 5000; m.sweep();
    assert.strictEqual(FakeServe.all[0].stopped, true);
    await m.prompt(c.id, 'again', null);
    assert.strictEqual(FakeServe.all.length, 2);
    assert.strictEqual(m.get(c.id).sessionID, sid, 'the same opencode session (it is on disk)');
    assert.ok(FakeServe.all[1].calls.some((x) => x[0] === 'prompt' && x[1] === sid));
});

test('a busy serve is never swept; at the cap the least recently used idle serve makes room, all busy -> refused', async () => {
    FakeServe.all = [];
    let now = 0;
    const { m, a, b, code } = setup({ idleMs: 1000, now: () => now, maxServes: 2 });
    const c1 = await m.open({ dir: a, settings: {} });
    m.get(c1.id).state = { ...m.get(c1.id).state, busy: true };
    now = 9999; m.sweep();
    assert.strictEqual(FakeServe.all[0].stopped, false);
    const c2 = await m.open({ dir: b, settings: {} });
    m.get(c2.id).state = { ...m.get(c2.id).state, busy: true };
    const d = path.join(code, 'proj-c'); fs.mkdirSync(d);
    await assert.rejects(m.open({ dir: d, settings: {} }), /busy/);
    m.get(c2.id).state = { ...m.get(c2.id).state, busy: false };
    await m.open({ dir: d, settings: {} });
    assert.strictEqual(FakeServe.all[1].stopped, true);
    assert.strictEqual(FakeServe.all[0].stopped, false);
});

test('the chats survive a dashboard restart: the registry (mode 600) has them, the state comes back from opencode', async () => {
    FakeServe.all = [];
    const { m, a, home, p } = setup();
    const c = await m.open({ dir: a, settings: { thinking: 'low' } });
    const reg = S.registryFile(home);
    assert.strictEqual(fs.statSync(reg).mode & 0o777, 0o600);
    await m.stopAll();
    const m2 = S.createManager({ home, paths: p, allowRoots: [path.join(home, 'code')], ServeImpl: FakeServe, target: async () => ({ baseURL: 'x', port: 1, ctx: 4096, model: 'm' }), env: {}, sweepMs: 0 });
    assert.strictEqual(m2.get(c.id), null, 'not in memory until asked');
    const back = await m2.load(c.id);
    assert.strictEqual(back.settings.thinking, 'low');
    assert.strictEqual(M.view(back.state)[0].text, 'earlier');
    assert.strictEqual(await m2.load('0'.repeat(32)), null);
    await m2.close(c.id);
    assert.strictEqual(await S.createManager({ home, paths: p, allowRoots: [], ServeImpl: FakeServe, target: async () => null, env: {}, sweepMs: 0 }).load(c.id), null, 'closed: forgotten');
});

test('the model server changed (another model, another context): the next message moves the chat to a serve that matches', async () => {
    FakeServe.all = [];
    const { m, a, setTarget } = setup();
    const c = await m.open({ dir: a, settings: {} });
    setTarget({ baseURL: 'http://127.0.0.1:8095/v1', port: 8095, ctx: 131072, model: '/m/other.gguf', engine: 'llama' });
    await m.prompt(c.id, 'hi', null);
    assert.strictEqual(FakeServe.all.length, 2);
    assert.strictEqual(JSON.parse(FakeServe.all[1].o.env.OPENCODE_CONFIG_CONTENT).provider.lldash.models['lldash-128k'].limit.context, 131072);
});

test('no model running: open refuses with the reason', async () => {
    const { m, a } = setup({ target: async () => { throw new Error('no model is running'); } });
    await assert.rejects(m.open({ dir: a, settings: {} }), /no model is running/);
});

test('ownTarget: the dashboard\'s own server only (port by server4\'s rule, context from /props, else the launch)', async () => {
    const props = async () => ({ ok: true, json: async () => ({ default_generation_settings: { n_ctx: 32768 } }) });
    const t = await S.ownTarget({ state: 'ready', model: '/m/q.gguf', launchConfig: { engine: 'strata' }, launchCommand: 'queue-serve.sh' }, props);
    assert.deepStrictEqual([t.port, t.ctx, t.engine, t.baseURL], [8095, 32768, 'strata', 'http://127.0.0.1:8095/v1']);
    const down = async () => { throw new Error('x'); };
    assert.strictEqual((await S.ownTarget({ state: 'ready', launchConfig: { ctx: 8192 }, launchCommand: 'llama-server --port 8080' }, down)).ctx, 8192);
    await assert.rejects(S.ownTarget({ state: 'stopped' }, props), /no model is running/);
});

test('the driver\'s task list: read from its state file for the chat\'s session (the sidebar\'s rule)', async () => {
    FakeServe.all = [];
    const { m, a, home } = setup();
    const c = await m.open({ dir: a, settings: {} });
    assert.deepStrictEqual(await m.tasks(c.id), { tasks: [] });
    const dir = path.join(home, '.local', 'share', 'opencode', 'task-driver');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, m.get(c.id).sessionID + '.json'), JSON.stringify({ tasks: [{ id: 1, title: 'fix the bug', status: 'open', details: 'long' }, 'junk'] }));
    assert.deepStrictEqual(await m.tasks(c.id), { tasks: [{ id: 1, title: 'fix the bug', status: 'open' }] });
});

test('two chats opened at once in the same dir share ONE serve, started once (the second waits for it)', async () => {
    FakeServe.all = [];
    class Slow extends FakeServe { async start() { await sleep(30); this.url = 'http://127.0.0.1:1'; return this.url; } async createSession(dir) { if (!this.url) throw new Error('opencode serve is not running'); return super.createSession(dir); } }
    const { m, a } = setup({ ServeImpl: Slow });
    const [c1, c2] = await Promise.all([m.open({ dir: a, settings: {} }), m.open({ dir: a, settings: {} })]);
    assert.ok(c1.id && c2.id && c1.id !== c2.id);
    assert.strictEqual(FakeServe.all.length, 1);
});

test('backends: opencode, Claude and agy are built; one the manager was not given is refused by name, before anything starts; claude and agy are detected', async () => {
    FakeServe.all = [];
    const { m, a } = setup();
    await assert.rejects(m.open({ dir: a, settings: {}, backend: 'claude' }), /claude agent is not in this version/);
    assert.strictEqual(FakeServe.all.length, 0);
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ocbk-'));
    fs.mkdirSync(path.join(home, 'bin'));
    fs.writeFileSync(path.join(home, 'bin', 'claude'), '#!/bin/sh\necho "9.9.9 (Claude Code)"\n', { mode: 0o755 });
    fs.writeFileSync(path.join(home, 'bin', 'agy'), '#!/bin/sh\necho "1.5.0"\n', { mode: 0o755 });
    const run = (f, args, o, cb) => require('child_process').execFile(f, args, o, cb);
    const det = S.createBackendDetector({ env: { PATH: path.join(home, 'bin') }, home, execFile: run });
    const first = det.list();
    assert.ok(first.every((b) => b.version == null) && first.find((b) => b.id === 'opencode'), 'answered at once, before the versions are in (never a sync call in a request)');
    await det.ready();
    const list = det.list();
    // 2026-12-04: Claude Code is built (lib/ccserve.js); a check can hold it back with a note (no token file yet)
    // 2026-12-06 (64e2a98): agy is built too (lib/agyserve.js), named Gemini (agy)
    assert.deepStrictEqual(list.map((b) => [b.id, b.installed, b.available]), [['opencode', false, false], ['claude', true, true], ['agy', true, true]]);
    assert.strictEqual(list[1].version, '9.9.9 (Claude Code)');
    assert.strictEqual(list[2].name, 'Gemini (agy)');
    assert.strictEqual(list[2].version, '1.5.0');
    const held = S.createBackendDetector({ env: { PATH: path.join(home, 'bin') }, home, execFile: run, checks: { claude: () => 'needs its token' } });
    await held.ready();
    const c = held.list().find((b) => b.id === 'claude');
    assert.deepStrictEqual([c.available, c.note], [false, 'needs its token']);
});


test('each chat keeps its owner (a hash, persisted); status answers only the owner\'s chats; no owner in what a page sees', async () => {
    FakeServe.all = [];
    const { m, a, home, p } = setup();
    const c1 = await m.open({ dir: a, settings: {}, owner: 'o'.repeat(64) });
    const c2 = await m.open({ dir: a, settings: {}, owner: 'x'.repeat(64) });
    assert.deepStrictEqual(m.statuses([c1.id, c2.id], 'o'.repeat(64)).map((c) => c.id), [c1.id]);
    assert.deepStrictEqual(m.statuses([c1.id, c2.id], null), []);
    assert.ok(!('owner' in c1) && !JSON.stringify(m.statuses([c1.id], 'o'.repeat(64))).includes('ooo'));
    let snap = null; m.subscribe(c1.id, (e) => { snap = snap || e; });
    assert.ok(!JSON.stringify(snap).includes('ooo'));
    const m2 = S.createManager({ home, paths: p, allowRoots: [path.join(home, 'code')], ServeImpl: FakeServe, target: async () => ({ baseURL: 'x', port: 1, ctx: 4096, model: 'm' }), env: {}, sweepMs: 0 });
    assert.strictEqual((await m2.load(c1.id)).owner, 'o'.repeat(64), 'after a restart too');
});

test('chats do not expire by default even after 30 days', async () => {
    FakeServe.all = [];
    let now = 0;
    const { m, a, home, p } = setup({ now: () => now });
    const c = await m.open({ dir: a, settings: {}, owner: 'o'.repeat(64) });
    now = 30 * 24 * 3600 * 1000;
    assert.ok(m.get(c.id));
    const m2 = S.createManager({ home, paths: p, allowRoots: [path.join(home, 'code')], ServeImpl: FakeServe, target: async () => ({ baseURL: 'x', port: 1, ctx: 4096, model: 'm' }), env: {}, sweepMs: 0, now: () => now });
    assert.ok(await m2.load(c.id));
});

test('a chat idle for 12 hours is forgotten when expireMs is configured', async () => {
    FakeServe.all = [];
    let now = 0;
    const { m, a, home, p } = setup({ now: () => now, expireMs: 12 * 3600 * 1000 });
    const c = await m.open({ dir: a, settings: {}, owner: 'o'.repeat(64) });
    now = 11 * 3600 * 1000; assert.ok(m.get(c.id));
    now = 13 * 3600 * 1000;
    assert.strictEqual(m.get(c.id), null);
    assert.strictEqual(await m.load(c.id), null);
    const m2 = S.createManager({ home, paths: p, allowRoots: [path.join(home, 'code')], ServeImpl: FakeServe, target: async () => ({ baseURL: 'x', port: 1, ctx: 4096, model: 'm' }), env: {}, sweepMs: 0, now: () => now, expireMs: 12 * 3600 * 1000 });
    assert.strictEqual(await m2.load(c.id), null);
});

test('a chat reloaded from the registry must still be in an allowed directory (the allowlist may have shrunk)', async () => {
    FakeServe.all = [];
    const { m, a, home, p } = setup();
    const c = await m.open({ dir: a, settings: {}, owner: 'o'.repeat(64) });
    await m.stopAll();
    const narrow = S.createManager({ home, paths: p, allowRoots: [path.join(home, 'code', 'proj-b')], ServeImpl: FakeServe, target: async () => ({ baseURL: 'x', port: 1, ctx: 4096, model: 'm' }), env: {}, sweepMs: 0 });
    const before = FakeServe.all.length;
    assert.strictEqual(await narrow.load(c.id), null);
    assert.strictEqual(FakeServe.all.length, before, 'nothing started for it');
});

test('rebind: a browser\'s chats move to its fresh key (memory and registry)', async () => {
    FakeServe.all = [];
    const { m, a, home, p } = setup();
    const c = await m.open({ dir: a, settings: {}, owner: 'o'.repeat(64) });
    const other = await m.open({ dir: a, settings: {}, owner: 'x'.repeat(64) });
    m.rebind('o'.repeat(64), 'n'.repeat(64));
    assert.strictEqual(m.get(c.id).owner, 'n'.repeat(64));
    assert.strictEqual(m.get(other.id).owner, 'x'.repeat(64));
    const m2 = S.createManager({ home, paths: p, allowRoots: [path.join(home, 'code')], ServeImpl: FakeServe, target: async () => ({ baseURL: 'x', port: 1, ctx: 4096, model: 'm' }), env: {}, sweepMs: 0 });
    assert.strictEqual((await m2.load(c.id)).owner, 'n'.repeat(64));
});

test('no agentDirs: agent chats are off -- open says how to turn them on, nothing starts', async () => {
    FakeServe.all = [];
    const { a } = setup();
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ocsessions-off-'));
    const m = S.createManager({ home, paths: C.agentPaths(home, {}), allowRoots: [], ServeImpl: FakeServe, target: async () => ({ baseURL: 'x', port: 1, ctx: 4096, model: 'm' }), env: {}, sweepMs: 0 });
    await assert.rejects(m.open({ dir: a, settings: {} }), /agent chats are off.*agentDirs/);
    assert.strictEqual(FakeServe.all.length, 0);
});

test('without a task driver or prompt configured, a chat is plain opencode (the defaults follow what is there)', async () => {
    FakeServe.all = [];
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ocsessions-plain-'));
    const dir = path.join(home, 'work'); fs.mkdirSync(dir);
    const m = S.createManager({ home, paths: C.agentPaths(home, {}), allowRoots: [dir], ServeImpl: FakeServe, target: async () => ({ baseURL: 'x', port: 1, ctx: 4096, model: 'm' }), env: {}, sweepMs: 0 });
    const c = await m.open({ dir, settings: {} });
    const cfg = JSON.parse(FakeServe.all[0].o.env.OPENCODE_CONFIG_CONTENT);
    assert.ok(!cfg.plugin);
    // (2026-12-06, 71a89b2) serve mode always denies the subagent task tool too, driver or not (test/occonfig.test.js pins the order)
    assert.deepStrictEqual(cfg.permission, { '*': 'allow', task: 'deny' }, 'yolo by default, task disabled (the question tool is answered by the page since 12-07)');
    assert.strictEqual(c.settings.driver, false);
});

test('the owner\'s default permissions (dashboard.config.json opencode.permissions, set by the setup): "ask" makes new chats ask', async () => {
    FakeServe.all = [];
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ocsessions-ask-'));
    const dir = path.join(home, 'work'); fs.mkdirSync(dir);
    const m = S.createManager({ home, paths: C.agentPaths(home, {}), allowRoots: [dir], permissions: 'ask', ServeImpl: FakeServe, target: async () => ({ baseURL: 'x', port: 1, ctx: 4096, model: 'm' }), env: {}, sweepMs: 0 });
    await m.open({ dir, settings: {} });
    assert.deepStrictEqual(JSON.parse(FakeServe.all[0].o.env.OPENCODE_CONFIG_CONTENT).permission, { edit: 'ask', bash: 'ask', external_directory: 'ask', task: 'deny' });
});

// 2026-12-04 (Kyle typed "hello" while the lab manager's catch-up turn ran -> a second claude on the same session): one turn at a time
// per chat. A message of the owner's while a turn runs is QUEUED (said in the stream: lldash.queued; listed in the chat's summary) and
// sent as the next turn when this one ends; an automated delivery (lane events) is refused as busy and waits for the next tick.
test('one turn at a time: a second message is queued and sent when the turn ends; an automated one waits (busy)', async () => {
    FakeServe.all = [];
    const { m, a } = setup();
    const chat = await m.open({ dir: a, settings: {} });
    const seen = [];
    m.subscribe(chat.id, (e) => seen.push(e));
    const [r1, r2] = await Promise.all([m.prompt(chat.id, 'first'), m.prompt(chat.id, 'hello')]);
    assert.ok(!(r1 && r1.queued)); assert.deepStrictEqual(r2, { queued: true, ahead: 1 });
    const sv = FakeServe.all[0];
    assert.deepStrictEqual(sv.calls.filter((c) => c[0] === 'prompt').map((c) => c[3]), ['first'], 'one turn runs');
    assert.ok(seen.some((e) => e.type === 'lldash.queued' && e.text === 'hello'));
    assert.deepStrictEqual(m.statuses ? (await m.get(chat.id)).queue.map((q) => q.text) : null, ['hello']);
    await sleep(120);
    assert.deepStrictEqual(sv.calls.filter((c) => c[0] === 'prompt').map((c) => c[3]), ['first', 'hello'], 'the queued message is the next turn');
    assert.deepStrictEqual(m.get(chat.id).queue, []);
});

// 2026-12-04 (Kyle: "queued -- delivered when the current turn ends" messages were never sent): several queued messages go in
// as ONE next turn, in order, and the page's queued notes go (a snapshot with an empty queue); a newer turn already running
// takes them back into the queue instead of a second turn.
test('the queue drains: two queued messages become ONE next turn, in order; the snapshot clears the queued list', async () => {
    FakeServe.all = [];
    const { m, a } = setup();
    const chat = await m.open({ dir: a, settings: {} });
    const seen = [];
    m.subscribe(chat.id, (e) => seen.push(e));
    await Promise.all([m.prompt(chat.id, 'first'), m.prompt(chat.id, 'one'), m.prompt(chat.id, 'two')]);
    await sleep(150);
    const sv = FakeServe.all[0];
    assert.deepStrictEqual(sv.calls.filter((c) => c[0] === 'prompt').map((c) => c[3]), ['first', 'one\n\ntwo'], 'both queued messages in one turn, in order');
    assert.ok(seen.some((e) => e.type === 'lldash.snapshot' && e.chat && Array.isArray(e.chat.queued) && e.chat.queued.length === 0), 'the page is told the queue is empty');
});

// A backend that takes input mid-turn (Claude Code's inject): the owner's message goes into the RUNNING turn, never queued.
test('a backend with inject(): the owner\'s message during a turn goes into that turn (no queue, no second turn)', async () => {
    FakeServe.all = [];
    const injected = [];
    FakeServe.prototype.inject = function inject(sid, text) { injected.push([sid, text]); return true; };
    try {
        const { m, a } = setup();
        const chat = await m.open({ dir: a, settings: {} });
        const seen = [];
        m.subscribe(chat.id, (e) => seen.push(e));
        const [, r2] = await Promise.all([m.prompt(chat.id, 'first'), m.prompt(chat.id, 'also this')]);
        assert.deepStrictEqual(r2, { injected: true });
        assert.deepStrictEqual(injected.map((x) => x[1]), ['also this']);
        assert.ok(seen.some((e) => e.type === 'lldash.sent' && e.text === 'also this'));
        await sleep(120);
        assert.deepStrictEqual(FakeServe.all[0].calls.filter((c) => c[0] === 'prompt').map((c) => c[3]), ['first'], 'no second turn');
        assert.deepStrictEqual(m.get(chat.id).queue || [], []);
    } finally { delete FakeServe.prototype.inject; }
});

// 12-04 (Kyle: "I need a stop/interrupt functionality here"): Kyle's Stop is said in the chat ("stopped by you"); "Send now"
// (interrupt) stops the running turn first and its message is the next turn, never queued behind it.
test('Stop by the owner leaves "[stopped by you]"; interrupt stops the running turn and sends the message as the next turn', async () => {
    FakeServe.all = [];
    const { m, a } = setup();
    const chat = await m.open({ dir: a, settings: {} });
    const c = m.get(chat.id);
    c.turn = true; c.state = { ...c.state, busy: true, status: 'busy' };   // a turn runs
    const sv = FakeServe.all[0];
    sv.abort = async (sid) => { sv.calls.push(['abort', sid]); setTimeout(() => { for (const l of sv.listeners) l({ type: 'session.idle', properties: { sessionID: sid } }); }, 20); };
    await m.abort(chat.id, { owner: true });
    assert.ok(M.view(m.get(chat.id).state).some((x) => x.kind === 'user' && /^\[stopped by you/.test(x.text)));
    await sleep(60);
    c.turn = true; c.state = { ...c.state, busy: true, status: 'busy' };
    const r = await m.prompt(chat.id, 'do this instead', null, { interrupt: true });
    assert.ok(!(r && (r.queued || r.injected)), 'not queued behind the running turn');
    assert.deepStrictEqual(sv.calls.filter((x) => x[0] === 'abort' || x[0] === 'prompt').map((x) => x[0] === 'prompt' ? x[3] : 'abort'), ['abort', 'abort', 'do this instead']);
});

test('Stop always ends a turn even when blocked on a tool that ignores abort (never emits session.idle), and unblocks queued messages', async () => {
    FakeServe.all = [];
    const { m, a } = setup({ abortWaitMs: 60 });
    const chat = await m.open({ dir: a, settings: {} });
    const sv1 = FakeServe.all[0];
    // Simulate a turn hung waiting on a tool: abort() returns, but session.idle never fires.
    sv1.abort = async (sid) => { sv1.calls.push(['abort', sid]); };
    const c = m.get(chat.id);
    c.turn = true;
    c.state = { ...c.state, busy: true, status: 'busy', permissions: [{ id: 'p1', permission: 'question', patterns: [] }] };
    const qRes = await m.prompt(chat.id, 'after stop');
    assert.deepStrictEqual(qRes, { queued: true, ahead: 1 });
    await m.abort(chat.id, { owner: true });
    assert.strictEqual(sv1.stopped, true, 'wedged serve is stopped when no other chat is busy');
    assert.strictEqual(c.state.busy, false, 'chat is no longer stuck busy');
    assert.strictEqual(c.turn, false, 'turn lock is released');
    assert.deepStrictEqual(c.state.permissions, [], 'stale permission prompt cleared');
    assert.ok(M.view(c.state).some((x) => x.kind === 'user' && /^\[stopped by you/.test(x.text)));
    // Queued message drains on a fresh serve.
    await sleep(80);
    assert.strictEqual(FakeServe.all.length, 2, 'fresh serve started for the drained message');
    assert.ok(FakeServe.all[1].calls.some((x) => x[0] === 'prompt' && x[3] === 'after stop'));
});

test('onActivity and hasBusyOpencode track active opencode chats so takeover idle give-back does not kill the server mid-chat', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-act-'));
    const proj = path.join(tmp, 'proj'); fs.mkdirSync(proj);
    let activity = 0;
    const m = S.createManager({
        home: tmp, allowRoots: [tmp], target: async () => ({ baseURL: 'http://127.0.0.1:8097/v1', ctx: 131072, model: 'm' }),
        ServeImpl: class extends FakeServe { async prompt() { /* stays busy until abort */ } },
        onActivity: () => { activity += 1; }, sweepMs: 0, abortWaitMs: 60,
    });
    const chat = await m.open({ dir: proj });
    assert.strictEqual(m.hasBusyOpencode(), false);
    await m.prompt(chat.id, 'hello');
    assert.ok(activity >= 1, 'onActivity fired on prompt');
    assert.strictEqual(m.hasBusyOpencode(), true, 'busy opencode chat reported');
    await m.abort(chat.id, { owner: true });
    assert.strictEqual(m.hasBusyOpencode(), false, 'idle after abort');
    await m.stopAll();
});

// 12-07 (Kyle: "it says that card is generating, yet I haven't been able to access the lab agent transcript"): after a
// restart a chat is not in memory until asked; the page's event stream subscribed with get() only, got nothing (no
// snapshot, no events) and stayed blank while sends (which load the chat) still worked.
test('subscribe loads a chat that is not in memory yet: the snapshot still arrives', async () => {
    FakeServe.all = [];
    const { m, a, home, p } = setup();
    const c = await m.open({ dir: a, settings: {} });
    await m.stopAll();
    const m2 = S.createManager({ home, paths: p, allowRoots: [path.join(home, 'code')], ServeImpl: FakeServe, target: async () => ({ baseURL: 'x', port: 1, ctx: 4096, model: 'm' }), env: {}, sweepMs: 0 });
    assert.strictEqual(m2.get(c.id), null, 'not in memory');
    const got = [];
    m2.subscribe(c.id, (e) => got.push(e.type));
    for (let i = 0; i < 50 && !got.length; i += 1) await new Promise((r) => setTimeout(r, 10));
    assert.deepStrictEqual(got.slice(0, 1), ['lldash.snapshot']);
    assert.ok(m2.get(c.id), 'loaded by the subscription');
});

// 2026-12-07 (Kyle: "add the edit and delete for queued messages"): a queued message is changed or taken out before it is
// delivered, by its id; once it went in (the turn ended and the queue drained) both answer 409 "already sent".
test('queued messages: edited and deleted by id before delivery; the edited text is what goes in; 409 once sent', async () => {
    class HoldServe extends FakeServe {
        async prompt(sid, dir, text, o) { this.calls.push(['prompt', sid, dir, text, o]); this.held = () => FakeServe.prototype.prompt.call({ calls: [], listeners: this.listeners }, sid, dir, text, o); }
        release() { const h = this.held; this.held = null; if (h) h(); }
    }
    FakeServe.all = [];
    const { m, a } = setup({ ServeImpl: HoldServe });
    const chat = await m.open({ dir: a, settings: {} });
    const seen = [];
    m.subscribe(chat.id, (e) => seen.push(e));
    await m.prompt(chat.id, 'first');
    await m.prompt(chat.id, 'keep me');
    await m.prompt(chat.id, 'typo here');
    await m.prompt(chat.id, 'drop me');
    const qs = m.get(chat.id).queue;
    assert.deepStrictEqual(qs.map((q) => q.text), ['keep me', 'typo here', 'drop me']);
    assert.ok(qs.every((q) => /^[0-9a-f]{12}$/.test(q.id)), 'each queued message has an id');
    assert.ok(seen.some((e) => e.type === 'lldash.queued' && e.id === qs[0].id && e.text === 'keep me'), 'the stream names it');
    const afterEdit = await m.editQueued(chat.id, qs[1].id, 'fixed text');
    assert.deepStrictEqual(afterEdit.map((q) => q.text), ['keep me', 'fixed text', 'drop me']);
    const afterDelete = await m.removeQueued(chat.id, qs[2].id);
    assert.deepStrictEqual(afterDelete.map((q) => q.text), ['keep me', 'fixed text']);
    assert.deepStrictEqual(seen.filter((e) => e.type === 'lldash.queue').map((e) => e.queued.map((q) => q.text)), [['keep me', 'fixed text', 'drop me'], ['keep me', 'fixed text']]);
    await assert.rejects(m.editQueued(chat.id, qs[1].id, '   '), (e) => e.status === 400 && /empty/.test(e.message));
    await assert.rejects(m.removeQueued(chat.id, qs[2].id), (e) => e.status === 409 && /already sent \(or removed\)/.test(e.message));
    // the turn ends: the queue goes in as one turn, with the edit and without the deleted one
    const sv = FakeServe.all[0];
    sv.release();
    await sleep(150);
    assert.deepStrictEqual(sv.calls.filter((c) => c[0] === 'prompt').map((c) => c[3]), ['first', 'keep me\n\nfixed text']);
    await assert.rejects(m.editQueued(chat.id, qs[0].id, 'too late'), (e) => e.status === 409);
    assert.deepStrictEqual(m.get(chat.id).queue, []);
});

// 2026-12-07 (ai-5b: a turn failed 12-07 03:40Z with "Model not found: lldash/lldash-128k. Did you mean: lldash-256k?"):
// after the served model's context changes, opencode still reads the model ids of the session's older messages; 3c4f1fb
// aliased six standard keys only. Every key the chat's session used (any window: 103k, 224k, ...) stays an alias of the
// live model -- remembered across a dashboard restart -- and the config's own model is always the running server's.
test('model aliases: every key the session used stays an alias of the live model, also after a restart; the model is the running server\'s', async () => {
    FakeServe.all = [];
    const { m, a, home, setTarget } = setup();
    const chat = await m.open({ dir: a, settings: {} });
    await m.prompt(chat.id, 'first');
    await sleep(80);
    // the session's history names a model of an earlier, odd window (the chat's window was set to 105472 once)
    const sv0 = FakeServe.all[0];
    const sid = m.get(chat.id).sessionID;
    for (const l of sv0.listeners) l({ type: 'message.updated', properties: { info: { id: 'old1', sessionID: sid, role: 'assistant', providerID: 'lldash', modelID: 'lldash-103k' } } });
    // the served model changes: 262k
    setTarget({ baseURL: 'http://127.0.0.1:8097/v1', port: 8097, ctx: 262144, model: '/m/Avalon.gguf', engine: 'llama' });
    await m.prompt(chat.id, 'after the switch');
    await sleep(80);
    const cfgOf = (sv) => JSON.parse(sv.o.env.OPENCODE_CONFIG_CONTENT);
    const cfg = cfgOf(FakeServe.all[FakeServe.all.length - 1]);
    assert.strictEqual(cfg.model, 'lldash/lldash-256k', 'the running server\'s');
    const models = cfg.provider.lldash.models;
    assert.ok(models['lldash-103k'], 'the odd window the session used is an alias');
    assert.ok(models['lldash-64k'], 'and the one it used before the switch');
    assert.strictEqual(models['lldash-103k'].limit.context, 262144, 'aliases ARE the live model');
    // a dashboard restart: the chat is reloaded with what its session used
    const m2 = S.createManager({ home, paths: C.agentPaths(home, { driver: '~/plug/opencode-task-driver.js', systemPromptPlugin: '~/plug/system-prompt.js', prompt: '~/prompts/p.md' }), allowRoots: [path.join(home, 'code')], ServeImpl: FakeServe,
        target: async () => ({ baseURL: 'http://127.0.0.1:8097/v1', port: 8097, ctx: 131072, model: '/m/Qwen4.gguf', engine: 'llama' }), env: { PATH: '/bin', HOME: home }, sweepMs: 0 });
    await m2.load(chat.id);
    await m2.prompt(chat.id, 'after the restart');
    await sleep(80);
    const cfg2 = cfgOf(FakeServe.all[FakeServe.all.length - 1]);
    assert.strictEqual(cfg2.model, 'lldash/lldash-128k');
    assert.ok(cfg2.provider.lldash.models['lldash-103k'] && cfg2.provider.lldash.models['lldash-256k'], 'remembered across the restart');
});

// 2026-12-07: the manager's info() is what GET /api/oc/status and a chat's config tell the page -- the defaults (driver
// and prompt on where their files are) and their labels. A second `info` key (the serve/chat counts, 12-01) shadowed
// it from 12-02 on: the settings read "Task driver (none configured)", unticked, and a Save turned the driver and the
// prompt OFF for every new chat (the 8 GB kit's agent chats ran plain).
test('info(): the defaults and the driver / prompt labels, with the serve and chat counts', () => {
    const { m } = setup();
    const i = m.info();
    assert.strictEqual(i.defaults.driver, true, 'the driver is on by default where its file is');
    assert.strictEqual(i.defaults.prompt, true);
    assert.match(String(i.driver), /driver/i, 'the driver is named');
    assert.ok(i.prompt, 'the prompt is named');
    assert.strictEqual(i.serves, 0);
    assert.strictEqual(i.chats, 0);
});

test('"/" in agentDirs allows any folder (Kyle 12-10)', async () => {
    const { m, home } = setup({ allowRoots: ['/'] });
    assert.strictEqual(m.allowedDir(path.join(home, 'private')), fs.realpathSync(path.join(home, 'private')));
    assert.strictEqual(m.allowedDir('/'), '/');
});

test('ownTarget: the served model id comes from /v1/models and opencode sends it (Radiance rejects any other name)', async () => {
    const f = async (url) => String(url).endsWith('/v1/models')
        ? { ok: true, json: async () => ({ data: [{ id: 'qwen4-35b-a3b' }] }) }
        : { ok: true, json: async () => ({ default_generation_settings: { n_ctx: 32768 } }) };
    const t = await S.ownTarget({ state: 'ready', model: '/m/q.rad', launchConfig: {}, launchCommand: 'llama-server --port 18080' }, f);
    assert.strictEqual(t.servedId, 'qwen4-35b-a3b');
    const cfg = C.buildConfig({ target: t, paths: {} });
    for (const k of Object.keys(cfg.provider.lldash.models)) assert.strictEqual(cfg.provider.lldash.models[k].id, 'qwen4-35b-a3b');
    const noModels = async (url) => String(url).endsWith('/v1/models') ? { ok: false } : { ok: true, json: async () => ({ default_generation_settings: { n_ctx: 8192 } }) };
    const t2 = await S.ownTarget({ state: 'ready', launchConfig: {}, launchCommand: 'llama-server --port 8080' }, noModels);
    assert.strictEqual(t2.servedId, null);
    assert.strictEqual(C.buildConfig({ target: t2, paths: {} }).provider.lldash.models['lldash-8k'].id, undefined);
});
