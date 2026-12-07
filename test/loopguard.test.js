'use strict';
// The agent chats' loop guard (lib/loopguard.js + lib/ocsessions.js, 2026-12-04; Kyle: "our agent mode (lab manager and
// otherwise) will need a loop handler as well"): codebench's harness/loop_guard.py rule, ported; on a loop the response
// is aborted with a note, ONE automatic nudge follows; a second loop in the same turn stops the turn. A synthetic
// looping stream; no model.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const LG = require('../lib/loopguard.js');
const C = require('../lib/occonfig.js');
const S = require('../lib/ocsessions.js');

// the 12-04 shape: a ~1.2 KB block of "I'm going to write the invoke blocks..." repeated
const UNIT = `I'm going to write the invoke blocks... [Output] OK ${'step '.repeat(236)}\n`;
const PREFIX = Array.from({ length: 300 }, (_, i) => `line ${i} of a normal answer ${i * 7919 % 1000}\n`).join('');

test('the rule matches the harness: a long exact repetition at the end, its block and count; prose is left alone', () => {
    const b = Buffer.from(PREFIX + UNIT.repeat(60));
    const [span, p] = LG.periodicSuffix(b);
    assert.strictEqual(p, Buffer.byteLength(UNIT));
    assert.ok(span >= 59 * p, `${span}`);
    assert.ok(LG.periodicSuffix(Buffer.from(`${PREFIX}${PREFIX.slice(0, 500)}tail`))[0] < 65536, 'prose: far below the rule');
    assert.strictEqual(LG.rule(), 'exact repetition: >= 65536 bytes repeating a block of <= 8192 bytes, >= 10 times', 'the harness\'s defaults');
});

test('detector: fires once a response passes 64 KiB of repeats (>= 10 copies), not before; once per response; thresholds configurable', () => {
    const d = LG.createDetector();
    let hit = null, fed = 0;
    for (let i = 0; i < 80 && !hit; i += 1) { hit = d.feed('r1', i === 0 ? PREFIX + UNIT : UNIT); fed += 1; }
    assert.ok(hit, 'fired');
    assert.ok(hit.span >= 65536 && hit.repeats >= 10);
    assert.ok(fed >= Math.ceil(65536 / Buffer.byteLength(UNIT)), `not before 64 KiB of repeats (${fed} copies)`);
    assert.match(hit.unit, /invoke blocks/);
    assert.strictEqual(d.feed('r1', UNIT.repeat(5)), null, 'once per response');
    const small = LG.createDetector({ spanMin: 4096, repeatsMin: 3, checkEvery: 256 });
    let h2 = null;
    for (let i = 0; i < 10 && !h2; i += 1) h2 = small.feed('r', UNIT);
    assert.ok(h2, 'lower thresholds fire sooner');
    const prose = LG.createDetector();
    for (let i = 0; i < 200; i += 1) assert.strictEqual(prose.feed('r', `${PREFIX.slice(i, i + 900)} ${i}\n`), null);
});

// A backend that streams a reasoning part growing by one block at a time until it is aborted; `plan` says, per prompt,
// whether it loops or answers.
class LoopServe {
    constructor() { this.calls = []; this.ls = new Set(); this.aborts = 0; LoopServe.last = this; }
    async start() {} subscribe(d, fn) { this.ls.add(fn); return () => this.ls.delete(fn); }
    async createSession() { return { id: 'ses_loop' }; }
    emit(e) { for (const l of this.ls) l(e); }
    async prompt(sid, dir, text) {
        const n = this.calls.push(text);
        const loops = LoopServe.plan[n - 1] === 'loop';
        const mid = `m${n}`;
        this.cur = { stopped: false };
        const cur = this.cur;
        this.emit({ type: 'session.status', properties: { sessionID: sid, status: { type: 'busy' } } });
        this.emit({ type: 'message.updated', properties: { info: { id: mid, sessionID: sid, role: 'assistant' } } });
        let t = 'Let me look. ';
        for (let i = 0; i < 120 && !cur.stopped; i += 1) {
            t += loops ? UNIT : `${i} distinct thought ${i * 31}\n`;
            this.emit({ type: 'message.part.updated', properties: { part: { id: `${mid}:r`, sessionID: sid, messageID: mid, type: 'reasoning', text: t } } });
            await new Promise((r) => setImmediate(r));
        }
        if (!cur.stopped) this.emit({ type: 'message.part.updated', properties: { part: { id: `${mid}:x`, sessionID: sid, messageID: mid, type: 'text', text: 'Done: next step taken.' } } });
        this.emit({ type: 'session.idle', properties: { sessionID: sid } });
    }
    async abort() { this.aborts += 1; if (this.cur) this.cur.stopped = true; }
    async messages() { return []; } async stop() {} killNow() {}
}

function mk(extra = {}) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'loopguard-'));
    const code = path.join(home, 'code', 'p'); fs.mkdirSync(code, { recursive: true });
    const events = [];
    const m = S.createManager({ home, paths: C.agentPaths(home, {}), allowRoots: [path.join(home, 'code')], ServeImpl: LoopServe, sweepMs: 0, env: { PATH: '/bin', HOME: home },
        target: async () => ({ baseURL: 'http://127.0.0.1:1/v1', port: 1, ctx: 65536, model: 'm', engine: 'llama' }), onLoop: (e) => events.push(e), nudgeWaitMs: 2000, ...extra });
    return { m, code, events };
}
const until = async (fn, ms = 8000) => { const t0 = Date.now(); while (!fn()) { if (Date.now() - t0 > ms) throw new Error('timeout'); await new Promise((r) => setTimeout(r, 10)); } };

test('a looping reply is aborted, noted in the chat, and nudged ONCE; the nudged reply carries on', async () => {
    LoopServe.plan = ['loop', 'ok'];
    const { m, code, events } = mk();
    const c = await m.open({ dir: code, settings: {} });
    await m.prompt(c.id, 'fix the bug');
    await until(() => LoopServe.last.calls.length === 2 && !m.get(c.id).state.busy);
    const s = LoopServe.last;
    assert.strictEqual(s.aborts, 1, 'the looping generation was aborted');
    assert.strictEqual(s.calls[1], 'Your last reply repeated the same text; stop, and take the next concrete step.');
    assert.deepStrictEqual(events.map((e) => e.action), ['nudged']);
    assert.ok(events[0].repeats >= 10 && events[0].period === Buffer.byteLength(UNIT));
    const texts = m.get(c.id).state.messages.flatMap((x) => x.parts.filter((p) => p.type === 'text').map((p) => p.text));
    assert.ok(texts.some((t) => /^\[loop guard: the reply repeated a \d+-byte block/.test(t)), 'a visible note in the chat');
    assert.ok(texts.includes('Done: next step taken.'));
    assert.ok(!(m.get(c.id).state.sent || []).includes(s.calls[1]), 'the nudge is not shown as typed by the owner');
});

test('it loops again after the nudge: the turn stops and is raised; the next message of the owner starts afresh', async () => {
    LoopServe.plan = ['loop', 'loop', 'loop', 'ok'];
    const { m, code, events } = mk();
    const c = await m.open({ dir: code, settings: {} });
    await m.prompt(c.id, 'fix the bug');
    await until(() => events.length === 2 && !m.get(c.id).state.busy);
    await new Promise((r) => setTimeout(r, 50));
    assert.strictEqual(LoopServe.last.calls.length, 2, 'no third automatic message');
    assert.deepStrictEqual(events.map((e) => e.action), ['nudged', 'stopped']);
    assert.match(m.get(c.id).state.error, /looped again after the nudge.*your call/);
    assert.strictEqual(m.get(c.id).state.loopStopped, true, 'the banner');
    await m.prompt(c.id, 'try once more');
    await until(() => events.length === 3 && LoopServe.last.calls.length === 4 && !m.get(c.id).state.busy);
    assert.strictEqual(events[2].action, 'nudged', 'a new turn gets its own nudge');
});

test('the loop guard can be turned off (opencode.loopGuard {off: true})', async () => {
    LoopServe.plan = ['loop'];
    const { m, code, events } = mk({ loopGuard: { off: true } });
    const c = await m.open({ dir: code, settings: {} });
    await m.prompt(c.id, 'go');
    await until(() => !m.get(c.id).state.busy);
    assert.deepStrictEqual([events.length, LoopServe.last.aborts], [0, 0]);
});

test('the lab manager: each trigger audited; a stop raised as an alert line in the lab\'s alerts file', () => {
    const L = require('../plugins/bench/lib/labmanager.js');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'labloop-'));
    const thread = path.join(root, 'logs', 'lab-manager', 'thread.jsonl');
    const lm = L.createLabManager({ config: () => ({ labManager: { dir: root, thread } }), saveConfig: async () => {}, chats: {}, logsDir: root });
    const ev = { at: '2026-12-04T10:00:00Z', backend: 'opencode', rule: LG.rule(), span: 70000, period: 1236, repeats: 56.6, unit: UNIT };
    const auditOf = () => fs.readFileSync(path.join(root, 'logs', 'lab-manager', 'audit.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    lm.def.loop({ ...ev, action: 'nudged' });
    assert.ok(!fs.existsSync(path.join(root, 'logs', 'lanewatch.alerts')), 'a nudge is not an alert');
    assert.deepStrictEqual(auditOf().filter((a) => a.kind === 'push-notify'), [], 'nor a push');
    lm.def.loop({ ...ev, action: 'stopped' });
    const audit = auditOf();
    assert.deepStrictEqual(audit.filter((a) => a.kind === 'loop-guard').map((a) => [a.kind, a.action]), [['loop-guard', 'nudged'], ['loop-guard', 'stopped']]);
    // (2026-12-06, f7a3a55: Web Push alerts) a stop is also pushed, and each push audited -- here push is not configured: sent 0
    assert.deepStrictEqual(audit.filter((a) => a.kind === 'push-notify').map((a) => [a.tag, a.urgency, a.sent]), [['lab-loop', 'high', 0]]);
    assert.strictEqual(audit.length, 3);
    assert.match(fs.readFileSync(path.join(root, 'logs', 'lanewatch.alerts'), 'utf8'), /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d.* LAB-MANAGER LOOP: .*looped again after the automatic nudge/);
});
