'use strict';
// The lab manager (lib/labmanager.js + lib/labinbox.js, 2026-12-04; Kyle: one long thread whatever agent runs it, a
// background inbox the agent keeps up with or catches up on when it starts, a check-in interval and a yolo box in the
// chat, risky commands asked rather than blocked). The core's pinned chat is faked here, except in the last test.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const L = require('../lib/labmanager.js');
const I = require('../lib/labinbox.js');

const DASH = (process.env.LMDASH_DIR || process.env.LLDASH_DIR) ? path.resolve(process.env.LMDASH_DIR || process.env.LLDASH_DIR) : path.resolve(__dirname, '..', '..', '..');

function setup(cfgOver = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'labmgr-'));
    const dir = path.join(root, 'manager'); fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'STATE.md'), '# Lab manager state\nFocus: official-v1 Qwen4 rows.\n');
    const inbox = path.join(root, 'inbox.jsonl');
    let cfg = { dir, inbox, thread: path.join(root, 'thread.jsonl'), ...cfgOver };
    const saved = [];
    let t = 1e12;
    const chats = { state: { live: true, busy: false, fresh: false }, delivered: [], asks: [],
        async live() { return this.state; },
        async deliver(key, text) { this.delivered.push(text); return { delivered: true }; },
        ask(key, q) { this.asks.push(q); return new Promise((r) => { this.answer = r; }); } };
    const lm = L.createLabManager({ config: () => ({ labManager: cfg }), saveConfig: async (c) => { saved.push(c); cfg = c; }, chats, logsDir: root, now: () => t });
    const ev = (kind, text, at = '2026-12-04T14:00:00Z') => fs.appendFileSync(inbox, `${JSON.stringify({ at, kind, text })}\n`);
    return { root, dir, inbox, lm, chats, saved, ev, cfg: () => cfg, advance: (ms) => { t += ms; }, at: (ms) => { t = ms; } };
}

test('catch-up: the first live tick after a start delivers everything unread at once, whatever the wake mode; then the mode holds', async () => {
    const { lm, chats, ev, advance } = setup({ wake: 'between', wakeMinutes: 60 });
    assert.strictEqual((await lm.tick()).reason, 'no events');
    ev('ended', 'ENDED 7425 done local-gpu official-v1-qwen4 (fail 1/1)');
    chats.state = { live: false, reason: 'no model is running' };
    assert.strictEqual((await lm.tick()).delivered, false, 'no agent live: the events wait');
    chats.state = { live: true, busy: false, fresh: false };   // a model launched / a lane taken over / Claude opened
    assert.strictEqual((await lm.tick()).delivered, true);
    assert.match(chats.delivered[0], /^\[lab event, automated\] catch-up: 1 event/);
    ev('started', 'STARTED 7426 local-gpu official-v1-qwen4');
    advance(2 * 60 * 60 * 1000);
    assert.strictEqual((await lm.tick()).reason, 'no item finished', 'between tests: a start alone waits');
    ev('ended', 'ENDED 7426 done local-gpu official-v1-qwen4 (pass 1/1)');
    assert.strictEqual((await lm.tick()).delivered, true, 'an item finished: in goes everything unread');
    assert.match(chats.delivered[1], /^\[lab event, automated\] 2 events/);
    assert.doesNotMatch(chats.delivered[1], /7425/, 'only the unread lines');
    ev('ended', 'ENDED 7427 done local-gpu official-v1-qwen4 (fail 1/1)');
    assert.strictEqual((await lm.tick()).reason, 'too soon', 'at most once per 60 min');
    lm.def.onStart({ backend: 'opencode' });   // a backend (re)started: catch-up again
    ev('alert', 'ALERT stall laptop-3060');
    assert.strictEqual((await lm.tick()).delivered, true);
});

test('wake modes: between tests by default (30 min; an alert counts), scheduled (every N min, any events), off (only catch-up and Kyle\'s messages); busy waits', async () => {
    const s = setup();
    assert.deepStrictEqual(L.wakeOf({}), { mode: 'between', minutes: 30 }, 'the default (Kyle 12-04)');
    s.ev('tick', 'TICK idle lanes: local-3060');
    await s.lm.tick();   // the start's catch-up takes it
    s.advance(31 * 60000);
    s.ev('tick', 'TICK idle lanes: local-3060');
    assert.strictEqual((await s.lm.tick()).reason, 'no item finished');
    s.ev('alert', 'ALERT stall local-gpu');
    assert.strictEqual((await s.lm.tick()).delivered, true, 'an alert wakes it too (the tick rides along)');
    assert.match(s.chats.delivered[1], /ALERT stall local-gpu[\s\S]*last tick: .*TICK/, 'the alert and the last tick, compact (12-04)');
    const sc = setup({ wake: 'scheduled', wakeMinutes: 120 });
    sc.ev('started', 'STARTED 5 local-gpu a');
    await sc.lm.tick();
    sc.ev('started', 'STARTED 6 local-gpu b');
    sc.advance(60 * 60000);
    assert.strictEqual((await sc.lm.tick()).reason, 'too soon');
    sc.advance(61 * 60000);
    assert.strictEqual((await sc.lm.tick()).delivered, true, 'scheduled: any unread events, every 2 h');
    const o = setup({ wake: 'off' });
    o.ev('ended', 'ENDED 2 done local-gpu y');
    await o.lm.tick();
    o.ev('ended', 'ENDED 3 done local-gpu z');
    o.advance(24 * 3600 * 1000);
    assert.strictEqual((await o.lm.tick()).reason, 'wake off');
    o.chats.state = { live: true, busy: true };
    o.lm.def.onStart({});
    assert.strictEqual((await o.lm.tick()).reason, 'busy');
});

test('Kyle\'s message carries the unread events (cursor moves only once it reached the agent); a fresh session gets the seed', async () => {
    const { lm, ev, dir } = setup();
    ev('ended', 'ENDED 7351 done local-rocm1 official-v1 (fail 1/1)');
    let pre = lm.def.prelude({ automated: false, fresh: false, backend: 'claude' });
    assert.match(pre, /lab events since the last turn[\s\S]*local-rocm1: 1 ended \(fail 1\): 7351 fail 1\/1/);
    lm.def.sent({ ok: false });   // never reached the agent
    pre = lm.def.prelude({ automated: false, fresh: false, backend: 'claude' });
    assert.match(pre, /7351 fail 1\/1/, 'still unread');
    lm.def.sent({ ok: true });
    assert.strictEqual(lm.def.prelude({ automated: false, fresh: false, backend: 'claude' }), null, 'read now');
    lm.def.record({ role: 'owner', text: 'what failed overnight?' });
    lm.def.record({ role: 'assistant', text: 'Two Qwen4 fails: clubapp pull-1000-row-cap.', tools: ['Bash: sqlite3 x -> done'], backend: 'claude' });
    const seed = lm.def.prelude({ automated: true, fresh: true, backend: 'opencode' });
    assert.match(seed, /You \(local model\) are taking over the ONE long-running lab manager thread/);
    assert.match(seed, /THE LAB LOG[\s\S]*bin\/lablog <words>[\s\S]*bin\/lablog show N/, 'the seed says how to find the rest');
    assert.match(seed, /Focus: official-v1 Qwen4 rows/, 'STATE.md, the running summary');
    assert.match(seed, /### #\d+ Kyle[\s\S]*what failed overnight\?[\s\S]*### #\d+ manager \(Claude Code\)[\s\S]*clubapp[\s\S]*tools: Bash: sqlite3/);
    assert.match(seed, new RegExp(path.join(path.dirname(dir), 'thread.jsonl').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), 'where the whole thread is');
    assert.strictEqual(seed.split('7351 fail 1/1').length, 2, 'the events Kyle\'s message carried are in the thread once; an automated message carries its own');
});

test('the seed is compact: older records one line each, the last ones in full (reaching back to Kyle\'s last 4 messages), capped', () => {
    const recs = Array.from({ length: 40 }, (_, i) => ({ at: '2026-12-04T10:00:00Z', role: i % 2 ? 'assistant' : 'owner', backend: 'claude', text: `turn ${i} ${'y'.repeat(3000)}`, _n: i + 1 }));
    const seed = L.seedText({ recs, stateText: 'S', threadFile: '/t.jsonl', turns: 6, backend: 'claude' });
    assert.match(seed, /Earlier records \(one line each, 32;/);
    assert.match(seed, /The last 8 records in full/, 'the last 6, and back to Kyle\'s 4th-last message');
    assert.match(seed, /### #40 manager \(Claude Code\)[\s\S]*turn 39/);
    assert.ok(seed.length < 36000 + 4000 + 2000, `bounded (${seed.length})`);
    const big = Array.from({ length: 40 }, (_, i) => ({ at: '2026-12-04T10:00:00Z', role: i % 2 ? 'assistant' : 'owner', backend: 'claude', text: `turn ${i} ${'y'.repeat(9000)}`, _n: i + 1 }));
    const s2 = L.seedText({ recs: big, stateText: 'S', threadFile: '/t.jsonl', turns: 12, backend: 'claude' });
    assert.ok(s2.length < 36000 + 4000 + 6000 + 2000, `the window is capped too (${s2.length})`);
    assert.match(s2, /\[\.\.\. cut: bin\/lablog show 40\]/, 'a cut reply says where the rest is');
});

// 12-08 switch test: Kyle's message, then 13 lane-event batches, then a switch: the new agent got him only as a 160-char
// digest line and his decision was cut at "Thu". Now his last messages stay in full whatever the events in between.
test('lane events never push Kyle\'s message out of the seed; an unanswered message is flagged; #N is lablog\'s line number', () => {
    const { lm, root } = setup();
    const decision = `${'Some background on why this matters. '.repeat(8)}My decision: hold its pass 3 until Thursday.`;
    lm.def.record({ role: 'owner', text: decision, backend: 'claude' });
    lm.def.record({ role: 'assistant', text: 'Confirmed: pass 3 held until Thursday.', backend: 'claude' });
    for (let i = 0; i < 13; i += 1) lm.def.record({ role: 'event', text: `[lab event, automated] batch ${i}: ${'x'.repeat(900)}` });
    lm.def.record({ role: 'owner', text: 'and the Avalon run?', backend: 'claude' });
    lm.def.record({ role: 'assistant', text: 'partial', error: 'You have hit your usage limit', backend: 'claude' });
    const seed = lm.def.prelude({ automated: false, fresh: true, backend: 'agy' });
    assert.match(seed, /You \(Gemini\)/);
    assert.ok(seed.includes('hold its pass 3 until Thursday.'), 'his message whole');
    assert.match(seed, /UNANSWERED: Kyle's last message \(#16,[\s\S]*Claude Code turn ended with: You have hit your usage limit/);
    assert.ok(seed.length < 20000, `events shortened (${seed.length})`);
    // the seed's #N for Kyle's decision = the line lablog numbers it by (blank lines count)
    const file = path.join(root, 'thread.jsonl');
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    const n = Number(/### #(\d+) Kyle, [^\n]*\nSome background/.exec(seed)[1]);
    assert.match(lines[n - 1], /until Thursday/);
    const { execFileSync } = require('child_process');
    const lablog = path.join(os.homedir(), 'AI/experiment-1/sweeps/lab-manager/bin/lablog');
    if (fs.existsSync(lablog)) {
        const out = execFileSync(lablog, ['show', String(n)], { env: { ...process.env, LABLOG_THREAD: file }, encoding: 'utf8' });
        assert.match(out, new RegExp(`=== #${n} .* Kyle\\n[\\s\\S]*until Thursday`));
    }
    const done = L.seedText({ recs: [{ role: 'owner', text: 'q', _n: 1 }, { role: 'assistant', text: 'a', backend: 'agy' }], stateText: '', threadFile: '/t', backend: 'claude' });
    assert.ok(!/UNANSWERED/.test(done), 'an answered message is not flagged');
});

test('Gemini (agy) with yolo off: the prompt list ASKS through the shims on its PATH (deny only for file edits, or with no shims); yolo on: none', async () => {
    const { lm, dir } = setup({ yolo: false });
    let o = lm.def.backendOptions('agy');
    for (const r of ['command(git push)', 'command(pkill)', 'command(killall)', 'command(gh)', 'command(hf upload)', `write_file(${os.homedir()}/code/codebench/tasks)`]) assert.ok(o.deny.includes(r), `no shims: deny ${r}`);
    assert.strictEqual(o.pathPrepend, undefined);
    fs.mkdirSync(path.join(dir, 'shims')); fs.writeFileSync(path.join(dir, 'shims', 'git'), '#!/bin/sh\n');
    o = lm.def.backendOptions('agy');
    assert.deepStrictEqual(o.pathPrepend, [path.join(dir, 'shims')]);
    assert.ok(!o.deny.some((r) => r.startsWith('command(')), 'commands ask, not deny');
    assert.ok(o.deny.includes(`write_file(${os.homedir()}/code/codebench/tasks)`), 'file edits: deny (no ask path for agy\'s file tool)');
    assert.strictEqual(o.permissions, 'allow');
    const { lm: on } = setup({ yolo: true });
    assert.strictEqual(on.def.backendOptions('agy').deny, undefined);
});

test('labels: each reply names its agent (Claude Code, Gemini, the local model by name)', () => {
    assert.strictEqual(L.agentLabel('claude'), 'Claude Code');
    assert.strictEqual(L.agentLabel('agy'), 'Gemini');
    assert.strictEqual(L.agentLabel('opencode', 'Qwen4-35B-A3B-UD-IQ4_XS'), 'local: Qwen4-35B-A3B-UD-IQ4_XS');
    const msgs = L.toMessages([{ role: 'assistant', backend: 'opencode', model: 'Qwen4-35B-A3B-UD-IQ4_XS', text: 'x' }, { role: 'assistant', backend: 'agy', text: 'y' }, { role: 'assistant', backend: 'claude', text: 'z' }]);
    assert.deepStrictEqual(msgs.map((m) => m.info.agent), ['local: Qwen4-35B-A3B-UD-IQ4_XS', 'Gemini', 'claude']);
});

test('the thread shows as the chat: Kyle\'s messages as his, events as follow-ups, the agent\'s text and tool lines', () => {
    const msgs = L.toMessages([
        { at: '2026-12-04T10:00:00Z', role: 'owner', text: 'hi' },
        { at: '2026-12-04T10:01:00Z', role: 'event', text: '[lab event, automated] 1 event' },
        { at: '2026-12-04T10:02:00Z', role: 'assistant', text: 'nothing to do', tools: ['Bash: ls -> done', 'Read: STATE.md -> error: gone'] },
        { at: '2026-12-04T10:03:00Z', role: 'note', text: 'agent switched to opencode' }]);
    assert.deepStrictEqual(msgs.map((m) => [m.info.role, m.info.from || null]), [['user', 'owner'], ['user', null], ['assistant', null], ['user', null]]);
    assert.deepStrictEqual(msgs[2].parts.map((p) => [p.type, p.tool || null, p.state ? p.state.status : null]), [['tool', 'Bash', 'completed'], ['tool', 'Read', 'error'], ['text', null, null]]);
});

test('controls: yolo (default on), the wake mode and its minutes are saved to dashboard.config.json labManager; the local model is shown', async () => {
    const { lm, saved, cfg } = setup({ minWakeMinutes: 10, checkIn: 10 });
    const c0 = Object.fromEntries(lm.def.controls().map((c) => [c.key, c.value]));
    assert.deepStrictEqual(c0, { yolo: true, wake: 'between', wakeMinutes: '30', localModel: 'not chosen (Claude only)' }, 'no yolo key = on; between tests, 30 min');
    await lm.def.control('yolo', false);
    await lm.def.control('wake', 'scheduled');
    await lm.def.control('wakeMinutes', '120');
    await assert.rejects(() => lm.def.control('wake', 'often'), /wake: one of/);
    await assert.rejects(() => lm.def.control('wakeMinutes', '7'), /wake minutes: one of/);
    await assert.rejects(() => lm.def.control('nope', 1), /no control/);
    assert.strictEqual(saved.length, 3);
    assert.deepStrictEqual([cfg().yolo, cfg().wake, cfg().wakeMinutes], [false, 'scheduled', 120]);
    assert.ok(!('minWakeMinutes' in cfg()) && !('checkIn' in cfg()), 'the old keys go');
    assert.strictEqual(lm.yolo(), false);
    assert.strictEqual(lm.def.controls().find((c) => c.key === 'wakeMinutes').label, 'every');
});

test('any running local model is accepted for the lab manager (no allowlist); Claude remains default agent when unset', () => {
    const unset = setup().lm;
    assert.strictEqual(unset.def.defaultBackend(), 'claude');
    assert.strictEqual(unset.def.refuse({ backend: 'opencode', target: { model: '/m/Qwen4-35B-A3B-UD-IQ4_XS.gguf' } }), null);
    assert.strictEqual(unset.def.refuse({ backend: 'opencode', target: { model: 'Qwen3.8-Flash-Next-Avalon-IQ3KS' } }), null);
    assert.strictEqual(unset.def.refuse({ backend: 'opencode', target: { model: '/m/Inkling-2-Mini-UD-IQ4_XS.gguf' } }), null);
    assert.strictEqual(unset.def.refuse({ backend: 'claude', target: null }), null);
    const byProfile = setup({ launchProfile: 'opt · Qwen4 1 XTX' });
    assert.strictEqual(byProfile.lm.def.launchProfile(), 'opt · Qwen4 1 XTX');
    assert.strictEqual(byProfile.lm.def.refuse({ backend: 'opencode', target: { model: '/x/Qwen3.8-Flash-Next-Avalon-IQ3KS-00001-of-00033.gguf' } }), null);
});

test('the prompt list: Claude asks on git push / pkill / killall / gh / hf upload and codebench tasks + sysprompts edits; opencode asks on the same; yolo off asks on everything', () => {
    const { lm } = setup();
    const c = lm.def.backendOptions('claude');
    for (const r of ['Bash(git push:*)', 'Bash(pkill:*)', 'Bash(killall:*)', 'Bash(gh:*)', 'Bash(hf upload:*)', `Edit(/${os.homedir()}/code/codebench/tasks/**)`, `Write(/${os.homedir()}/code/codebench/harness/sysprompts/**)`]) assert.ok(c.ask.includes(r), r);
    // Kyle 12-04: two tiers. yolo on = nothing asks; off = everything runs except the prompt list
    assert.strictEqual(c.permissions, 'bypass', 'yolo on: claude\'s bypass mode');
    assert.deepStrictEqual(c.addDirs, [`${os.homedir()}/AI`, `${os.homedir()}/code`, '/data'], 'the lab\'s trees are working folders');
    assert.deepStrictEqual(lm.def.backendOptions('opencode').permission, { '*': 'allow' }, 'yolo on: opencode asks nothing');
    const lab = lm.def.controls().find((x) => x.key === 'yolo').label;
    assert.match(lab, /^yolo: nothing asks \(off: everything runs except git push, pkill, killall, gh, hf upload, edits under codebench\/tasks\/, edits under harness\/sysprompts\/, which ask me first\)$/);
    assert.ok(!/passphrase/i.test(lab));
    const offLm = setup({ yolo: false }).lm;
    assert.strictEqual(offLm.def.backendOptions('claude').permissions, 'allow', 'yolo off: claude runs all but the ask rules');
    assert.ok(offLm.def.backendOptions('claude').ask.includes('Bash(gh:*)'));
    const o = offLm.def.backendOptions('opencode').permission;
    assert.ok(!('*' in o), 'no top-level "*": merged over the global config it lands last and overrides every ask');
    assert.strictEqual(o.external_directory, 'allow');
    assert.strictEqual(o.bash['*'], 'allow');
    for (const k of ['git push', 'git push *', 'pkill *', 'gh *', 'hf upload *']) assert.strictEqual(o.bash[k], 'ask', k);
    assert.strictEqual(o.edit['*codebench/tasks/*'], 'ask');
    assert.strictEqual(o.edit['*harness/sysprompts/*'], 'ask');
    assert.deepStrictEqual(Object.keys(o.bash)[0], '*', 'opencode: the last match wins, so "*" comes first');
});

test('opencode takes the prompt list as its permission config (the serve\'s config file)', () => {
    const C = require(path.join(DASH, 'lib', 'occonfig.js'));
    const perm = L.promptRules({}).opencode;
    const cfg = C.buildConfig({ target: { baseURL: 'http://127.0.0.1:1/v1', ctx: 65536, model: 'm', port: 1 }, settings: { driver: false, prompt: false, permissions: 'allow' }, paths: C.agentPaths(os.tmpdir(), {}), permission: perm });
    assert.deepStrictEqual(cfg.permission, perm);
});

test('labq\'s questions: asked in the chat, answered only there; the route reports the state', async () => {
    const { lm, chats } = setup();
    const id = lm.ask({ title: 'labq: release cloud item 6172', detail: 'POST ...' });
    assert.strictEqual(lm.answer(id).state, 'pending');
    assert.match(chats.asks[0].title, /cloud item 6172/);
    chats.answer('reject');
    await new Promise((r) => setImmediate(r));
    assert.strictEqual(lm.answer(id).state, 'reject');
    assert.strictEqual(lm.answer('nope'), null);
});

test('with the core: switching the lab manager\'s agent keeps its thread and seeds the new one; the thread file is 0600', async () => {
    const S = require(path.join(DASH, 'lib', 'ocsessions.js'));
    const C = require(path.join(DASH, 'lib', 'occonfig.js'));
    const { lm, root, dir } = setup({ localModel: 'm' });
    const calls = [];
    class Fake {
        constructor(o) { this.o = o; this.ls = new Set(); }
        async start() {} subscribe(d, fn) { this.ls.add(fn); return () => this.ls.delete(fn); }
        async createSession() { return { id: `ses_${Math.random().toString(36).slice(2)}` }; }
        async prompt(sid, d, text, o = {}) {
            calls.push({ backend: this.o.options && this.o.options.ask ? 'claude' : 'opencode', text, preamble: o.preamble || null });
            const emit = (e) => { for (const l of this.ls) l(e); };
            emit({ type: 'session.status', properties: { sessionID: sid, status: { type: 'busy' } } });
            setTimeout(() => {
                emit({ type: 'message.updated', properties: { info: { id: `a${calls.length}`, sessionID: sid, role: 'assistant' } } });
                emit({ type: 'message.part.updated', properties: { part: { id: `a${calls.length}:0`, sessionID: sid, messageID: `a${calls.length}`, type: 'text', text: `answer ${calls.length}` } } });
                emit({ type: 'session.idle', properties: { sessionID: sid } });
            }, 5);
        }
        async abort() {} async messages() { return []; } async stop() {} killNow() {}
    }
    const pins = new Map([['lab', lm.def]]);
    const m = S.createManager({ home: root, paths: C.agentPaths(root, {}), allowRoots: [], ServeImpl: Fake, pins, sweepMs: 0, env: { PATH: '/bin', HOME: root },
        target: async () => ({ baseURL: 'http://127.0.0.1:1/v1', port: 1, ctx: 65536, model: 'm', engine: 'llama' }), altBackends: { claude: (o) => new Fake(o) } });
    const until = async (fn) => { const t0 = Date.now(); while (!fn()) { if (Date.now() - t0 > 3000) throw new Error('timeout'); await new Promise((r) => setTimeout(r, 10)); } };
    const c = await m.openPinned({ key: 'lab', owner: 'o', backend: 'claude' });
    assert.strictEqual(c.dir, fs.realpathSync(dir));
    await m.prompt(c.id, 'status please');
    await until(() => !m.get(c.id).state.busy);
    await m.switchBackend(c.id, 'opencode');
    await m.prompt(c.id, 'and you?');
    await until(() => !m.get(c.id).state.busy);
    assert.match(calls[1].preamble, /You \(local model\) are taking over[\s\S]*### #\d+ Kyle[\s\S]*status please[\s\S]*### #\d+ manager \(Claude Code\)[\s\S]*answer 1/);
    const thread = fs.readFileSync(path.join(root, 'thread.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.deepStrictEqual(thread.map((r) => r.role), ['owner', 'assistant', 'note', 'owner', 'assistant']);
    assert.strictEqual(fs.statSync(path.join(root, 'thread.jsonl')).mode & 0o777, 0o600);
    const reopened = S.createManager({ home: root, paths: C.agentPaths(root, {}), allowRoots: [], ServeImpl: Fake, pins, sweepMs: 0, env: { PATH: '/bin', HOME: root },
        target: async () => { throw new Error('no model is running'); }, altBackends: { claude: (o) => new Fake(o) } });
    const back = await reopened.load(c.id);
    assert.deepStrictEqual(back.state.messages.filter((x) => x.info.role !== 'assistant').map((x) => x.parts[0].text), ['status please', '[agent switched to the local model (opencode)]', 'and you?'],
        'after a restart the whole thread shows, even with no model to run opencode');
});

// 2026-12-04 (Kyle: "a giant scrolling wall of text"): a wake is COMPACT -- a line per lane (what ended with its outcome, what started and
// still runs), the alerts, the last tick, and where the raw lines are -- never every raw line. details(): the raw lines, for the page's
// "show events (N)" fold only (not sent to the agent).
test('a wake message is a few lines: per lane what ended (outcomes) and what still runs, alerts, the raw file named; raw lines apart', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'labcompact-'));
    const file = path.join(root, 'i.jsonl');
    const ib = I.createInbox({ file, cursorFile: path.join(root, 'c.json') });
    const lines = [];
    for (let i = 0; i < 30; i += 1) {
        lines.push({ at: '2026-12-04T10:00:00Z', kind: 'started', text: `STARTED ${100 + i} local-gpu official-v1-qwen4-task-${i}` });
        lines.push({ at: '2026-12-04T10:30:00Z', kind: 'ended', text: `ENDED ${100 + i} done local-gpu official-v1-qwen4-task-${i} (${i % 3 ? 'pass' : 'fail'} 1/1)` });
    }
    lines.push({ at: '2026-12-04T11:00:00Z', kind: 'started', text: 'STARTED 999 laptop-3060 still-running-item' });
    lines.push({ at: '2026-12-04T11:00:00Z', kind: 'alert', text: 'ALERT stall laptop-4090' });
    lines.push({ at: '2026-12-04T11:05:00Z', kind: 'tick', text: 'TICK local-rocm1 idle 30 min' });
    const text = ib.compose(lines, { catchUp: true });
    const n = text.split('\n').length;
    assert.ok(n <= 10, `${n} lines:\n${text}`);
    assert.ok(text.length <= 1600, `${text.length} chars`);
    assert.match(text, /^\[lab event, automated\] catch-up: 63 events/);
    assert.match(text, /local-gpu: 30 ended \(pass 20, fail 10\)/);
    assert.match(text, /laptop-3060: running 999 still-running-item/);
    assert.match(text, /ALERT stall laptop-4090/);
    assert.match(text, /TICK local-rocm1 idle 30 min/);
    assert.ok(text.includes(file), 'where the raw lines are');
    assert.doesNotMatch(text, /official-v1-qwen4-task-17/, 'no raw line per item');
    const d = ib.details(lines);
    assert.strictEqual(d.length, 63); assert.match(d[1], /ENDED 100 done local-gpu/);
});

// 2026-12-04: the feed's per-item DIGEST lines (sweeps/watchers/lab_item_digest.py) are what a wake reads first -- each one its own line
// (clipped), the newest 6, the rest counted; never folded into "other".
test('a wake lists the per-item digests (newest 6, the rest counted) under the per-lane lines', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'labdig-'));
    const ib = I.createInbox({ file: path.join(root, 'i.jsonl'), cursorFile: path.join(root, 'c.json') });
    const lines = [];
    for (let i = 0; i < 8; i += 1) {
        lines.push({ at: '2026-12-04T10:30:00Z', kind: 'ended', text: `ENDED ${200 + i} done local-gpu cand-${i} (pass 1/1)` });
        lines.push({ at: '2026-12-04T10:30:00Z', kind: 'digest', text: `DIGEST ${200 + i} local-gpu Qwen4 128k L3 [driver-b5: B5] | t${i}@L3 pass targets 1/1 regr 0 | 5m00s in 1k out 1k tools 3` });
    }
    const text = ib.compose(lines);
    assert.match(text, /local-gpu: 8 ended \(pass 8\)/);
    assert.match(text, /\n- DIGEST 207 local-gpu Qwen4/); assert.match(text, /\n- DIGEST 202 /);
    assert.doesNotMatch(text, /DIGEST 201 /, 'the newest 6');
    assert.match(text, /\+2 more digests/);
    assert.doesNotMatch(text, /other:/);
    assert.ok(text.split('\n').length <= 12, text);
});

// 2026-12-07 (Kyle: "timestamps on chat messages"): the thread's records carry `at`; the chat's history keeps it as each
// message's time, so the Lab manager's older turns show their time too, not only the live ones.
test('toMessages: each record\'s time (at) is its message\'s created time; a record without one has none', () => {
    const { toMessages } = require('../lib/labmanager');
    const out = toMessages([
        { at: '2026-12-07T22:49:00.000Z', role: 'owner', text: 'hi' },
        { at: '2026-12-07T22:49:30.000Z', role: 'assistant', text: 'hello', tools: ['bash: ls -> done'], backend: 'opencode' },
        { role: 'note', text: 'stopped by you' },
    ]);
    assert.strictEqual(out[0].info.time.created, Date.parse('2026-12-07T22:49:00.000Z'));
    assert.strictEqual(out[1].info.time.created, Date.parse('2026-12-07T22:49:30.000Z'));
    assert.strictEqual(out[2].info.time, undefined);
});

test('the Lab manager\'s own opencode session never gets the driver\'s edge-check turn (0.4.4b: settings.edgeCheck false)', () => {
    const o = setup();
    assert.equal(o.lm.def.settings.edgeCheck, false);
    assert.equal(o.lm.def.settings.improveCheck, false, '0.4.4c: nor the improvements line');
});

// 12-08 (Kyle: a cron tool for the manager): a due cron (bin/labcron's file) wakes the manager through the same path as the
// lane events, labelled, whatever the wake mode; it is marked fired only once delivered, and fires once per occurrence.
test('crons: a due one is delivered in its own labelled block (even with wake off), fired once; daily = once a day, never before it was set', async () => {
    const CR = require('../lib/labcron.js');
    const { lm, chats, root, at } = setup({ wake: 'off', timeZone: 'America/Denver' });
    const t = Date.parse('2026-12-09T15:30:00Z');   // 8:30 AM Denver
    const doc = { crons: [
        { id: 'upstream-digest', name: 'Upstream digest', kind: 'daily', at: '08:00', prompt: 'Run the digest and tell Kyle what matters.', enabled: true, created_at: '2026-12-08T03:00:00Z', updated_at: '2026-12-08T03:00:00Z' },
        { id: 'later', name: 'later', kind: 'once', at: '2026-12-09T23:00:00Z', prompt: 'not yet', enabled: true, created_at: '2026-12-09T00:00:00Z' },
        { id: 'new-daily', name: 'set after 8', kind: 'daily', at: '08:00', prompt: 'p', enabled: true, created_at: '2026-12-09T15:10:00Z', updated_at: '2026-12-09T15:10:00Z' },
    ] };
    fs.writeFileSync(path.join(root, 'crons.json'), JSON.stringify(doc));
    const cr = CR.createCrons({ file: path.join(root, 'crons.json'), stateFile: path.join(root, 'crons-state.json'), logFile: path.join(root, 'crons-log.jsonl'), now: () => t, tz: 'America/Denver' });
    // the same code on a dashboard in another zone: its 8:00 is that zone's (Berlin 8:00 = 07:00Z)
    assert.strictEqual(new Date(CR.zoneAt(t, 8, 0, 'Europe/Berlin')).toISOString(), '2026-12-09T07:00:00.000Z');
    assert.deepStrictEqual(cr.due().map((c) => [c.id, c.at]), [['upstream-digest', '2026-12-09T15:00:00.000Z']], '8:00 AM Denver = 15:00Z; the one set at 8:10 waits for tomorrow');
    at(t);
    const r = await lm.tick();
    assert.strictEqual(r.delivered, true, JSON.stringify(r));
    const text = chats.delivered.pop();
    assert.match(text, /^\[lab cron, automated\] \(cron upstream-digest: Upstream digest, daily, due 2026-12-09T15:00:00.000Z\)\nRun the digest/);
    assert.match(text, /A scheduled wake-up from the crons file \(bin\/labcron\)/);
    lm.def.record({ role: 'event', text });
    const rec = fs.readFileSync(path.join(root, 'thread.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).pop();
    assert.deepStrictEqual([rec.source, rec.crons], ['cron', ['upstream-digest']]);
    assert.deepStrictEqual(cr.due(), [], 'fired: not again today');
    const tomorrow = CR.createCrons({ file: path.join(root, 'crons.json'), stateFile: path.join(root, 'crons-state.json'), logFile: path.join(root, 'crons-log.jsonl'), now: () => t + 24 * 3600 * 1000, tz: 'America/Denver' });
    assert.deepStrictEqual(tomorrow.due().map((c) => c.id), ['upstream-digest', 'later', 'new-daily'], 'next day: the daily ones again, and the one-time one whose time came');
});

test('a cron and a Claude request in one wake: the request leads (its reply is still recorded), the record names both', async () => {
    const { lm, chats, root, at } = setup();
    const t = Date.parse('2026-12-09T15:30:00Z');
    at(t);
    fs.writeFileSync(path.join(root, 'crons.json'), JSON.stringify({ crons: [{ id: 'digest', name: 'digest', kind: 'once', at: '2026-12-09T15:00:00Z', prompt: 'read it', enabled: true, created_at: '2026-12-09T00:00:00Z' }] }));
    fs.writeFileSync(path.join(root, 'requests.jsonl'), `${JSON.stringify({ id: 'req-1', at: '2026-12-09T15:20:00Z', from: 'claude', agent: 'helper', text: 'queue x' })}\n`);
    const r = await lm.tick();
    assert.strictEqual(r.delivered, true, JSON.stringify(r));
    const text = chats.delivered.pop();
    assert.match(text, /^\[from Claude, automated\] \(agent: helper, request req-1\)[\s\S]*\[lab cron, automated\] \(cron digest: digest/);
    lm.def.record({ role: 'event', text });
    lm.def.record({ role: 'assistant', text: 'queued x; digest read', backend: 'claude' });
    const recs = fs.readFileSync(path.join(root, 'thread.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.deepStrictEqual([recs[0].requests, recs[0].crons], [['req-1'], ['digest']]);
    const replies = fs.readFileSync(path.join(root, 'replies.jsonl'), 'utf8');
    assert.match(replies, /"kind":"reply".*"id":"req-1"|"id":"req-1".*"kind":"reply"/);
});
