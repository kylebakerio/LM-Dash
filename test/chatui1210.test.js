'use strict';
// 2026-12-10 Kyle asks:
// 1) Backend-specific cog settings (Claude / Gemini / local models & model-specific thinking levels; hide opencode-only & web-chat-only fields when inapplicable).
// 2) Click-to-rename sessions from the active chat switcher tab ("test · home working" -> rename "test", persists across reloads & messages).
// 3) Multiple concurrent sessions (server-side >4 non-opencode concurrent sessions, independent streams, client-side switcher concurrency).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { pathToFileURL } = require('node:url');
const { parseHTML } = require('linkedom');

const { parseAgyModels, resolveAgyModel, AgyServe } = require('../lib/agyserve');
const C = require('../lib/occonfig');
const S = require('../lib/ocsessions');
const R = require('../lib/ocroutes');
const { createGate, setPassphrase } = require('../lib/ocgate');

let ocMod = null;
async function loadOc() {
    if (ocMod) return ocMod;
    globalThis.OcChatModel = require('../ui/occhat/model.js');
    globalThis.ChatLive = require('../ui/shared/chatlive.js');
    globalThis.PageDiet = require('../ui/shared/pagediet.js');
    globalThis.window = { __OC_NO_BOOT: true };
    globalThis.document = parseHTML('<!doctype html><html><body></body></html>').document;
    ocMod = await import(pathToFileURL(path.join(__dirname, '..', 'ui', 'occhat', 'index.js')).href);
    return ocMod;
}

test('parseAgyModels groups model families + efforts and resolveAgyModel maps (family, effort) to CLI model id', () => {
    const sample = [
        '\x1b[2K\rgemini-4-neon-high             Gemini 4 Neon (High)',
        'gemini-4-neon-xhigh            Gemini 4 Neon (XHigh)',
        'gemini-4-neon-medium           Gemini 4 Neon (Medium)',
        'gemini-4-neon-low              Gemini 4 Neon (Low)',
        'gemini-4-carbon-medium         Gemini 4 Carbon (Medium)',
        'gemini-4-carbon-high           Gemini 4 Carbon (High)',
        'gemini-4-carbon-low            Gemini 4 Carbon (Low)',
        'gemini-pro-orchestrator-neon   Orchestrator (Neon)',
    ].join('\n');
    const parsed = parseAgyModels(sample);
    assert.deepStrictEqual(parsed.map((m) => m.id), ['gemini-4-neon', 'gemini-4-carbon', 'gemini-pro-orchestrator-neon']);
    assert.deepStrictEqual(parsed[0].efforts, ['low', 'medium', 'high', 'xhigh']);
    assert.deepStrictEqual(parsed[1].efforts, ['low', 'medium', 'high']);
    assert.deepStrictEqual(parsed[2].efforts, []);
    assert.strictEqual(resolveAgyModel('gemini-4-neon', 'xhigh', parsed), 'gemini-4-neon-xhigh');
    assert.strictEqual(resolveAgyModel('gemini-4-carbon', null, parsed), 'gemini-4-carbon-high');
    assert.strictEqual(resolveAgyModel('gemini-pro-orchestrator-neon', 'high', parsed), 'gemini-pro-orchestrator-neon');

    const srv = new AgyServe({ bin: 'agy', cwd: '/tmp', model: 'gemini-4-neon', modelCatalog: parsed });
    const args = srv.args('sid-1', '/tmp', 'xhigh');
    const mi = args.indexOf('--model');
    assert.ok(mi >= 0);
    assert.strictEqual(args[mi + 1], 'gemini-4-neon-xhigh');
    const ei = args.indexOf('--effort');
    assert.ok(ei >= 0);
    assert.strictEqual(args[ei + 1], 'xhigh');
});

test('occonfig normalizeSettings accepts and clears backend model ids', () => {
    const s1 = C.normalizeSettings({ model: 'gemini-4-neon' });
    assert.strictEqual(s1.model, 'gemini-4-neon');
    const s2 = C.normalizeSettings({ model: null }, { model: 'opus' });
    assert.strictEqual(s2.model, undefined);
    assert.throws(() => C.normalizeSettings({ model: 'bad model; rm -rf /' }), /model:/);
});

test('thinkingChoices adapts to backend and selected model efforts', async () => {
    const { thinkingChoices } = await loadOc();
    const neon = thinkingChoices('agy', null, { id: 'gemini-4-neon', label: 'Gemini 4 Neon', efforts: ['low', 'medium', 'high', 'xhigh'] });
    assert.strictEqual(neon.label, 'Thinking');
    assert.deepStrictEqual(neon.options.map((o) => o.value), ['', 'low', 'medium', 'high', 'xhigh']);
    const carbon = thinkingChoices('agy', null, { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon', efforts: ['low', 'medium', 'high'] });
    assert.deepStrictEqual(carbon.options.map((o) => o.value), ['', 'low', 'medium', 'high']);
    const orch = thinkingChoices('agy', null, { id: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)', efforts: [] });
    assert.deepStrictEqual(orch.options.map((o) => o.value), ['']);
    assert.strictEqual(orch.options[0].label, 'model default');
    const cl = thinkingChoices('claude', null, { id: 'opus', label: 'Claude Opus', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] });
    assert.strictEqual(cl.label, 'Effort');
    assert.deepStrictEqual(cl.options.map((o) => o.value), ['', 'low', 'medium', 'high', 'xhigh', 'max']);
});

test('renderView cog drawer shows backend-specific model picker and hides opencode-only chips on Claude/Gemini', async () => {
    const { renderView } = await loadOc();
    const { document } = parseHTML('<!doctype html><html><body><div id="c"></div><div id="slot"></div></body></html>');
    const host = document.getElementById('slot');
    const c = document.getElementById('c');
    const picked = [];
    const backends = [
        { id: 'opencode', name: 'opencode', available: true },
        { id: 'claude', name: 'Claude Code', available: true, models: [{ id: 'opus', label: 'Claude Opus', efforts: ['low', 'high'] }] },
        { id: 'agy', name: 'Gemini (agy)', available: true, models: [{ id: 'gemini-4-neon', label: 'Gemini 4 Neon', efforts: ['low', 'medium', 'high', 'xhigh'] }] },
    ];
    renderView(c, globalThis.OcChatModel.initial('s1'), {
        chat: { id: 'a'.repeat(32), dir: '/home', backend: 'agy', settings: { permissions: 'allow', mode: 'autonomous', driver: true, model: 'gemini-4-neon' } },
        model: 'Qwen4-35B-A3B-local',
        backends,
        modes: [{ id: 'autonomous', label: 'Autonomous' }],
        settingsHost: host,
        onModel: (m) => picked.push(m),
    });
    assert.ok(host.querySelector('[data-oc-model]'), 'Gemini chat has a model picker');
    assert.strictEqual(host.querySelector('[data-oc-chat-mode]'), null, 'Gemini chat hides opencode interaction mode');
    assert.ok(!host.textContent.includes('task driver'), 'Gemini chat hides task driver chip');
    assert.ok(!host.textContent.includes('Qwen4-35B-A3B-local'), 'Gemini chat hides local llama-server model chip');

    const sel = host.querySelector('[data-oc-model]');
    sel.options[0].selected = true;
    sel.options[1].selected = false;
    sel.onchange();
    assert.deepStrictEqual(picked, [null]);
});

test('whoOf and answering chip show specific Gemini/Claude model variants when selected', async () => {
    const { whoOf, renderView } = await loadOc();
    const { document } = parseHTML('<!doctype html><html><body><div id="c"></div><div id="status"></div></body></html>');
    const c = document.getElementById('c');
    const statusHost = document.getElementById('status');
    const backends = [
        { id: 'agy', name: 'Gemini (agy)', available: true, models: [
            { id: 'gemini-4-neon', label: 'Gemini 4 Neon', efforts: ['low', 'medium', 'high', 'xhigh'] },
            { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', efforts: ['low', 'medium', 'high', 'xhigh'] },
            { id: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)', efforts: [] },
        ] },
        { id: 'claude', name: 'Claude Code', available: true, models: [
            { id: 'opus', label: 'Claude Opus', efforts: ['low', 'high'] },
        ] },
    ];
    assert.strictEqual(whoOf({ backend: 'agy', settings: { model: 'gemini-4-neon' } }, null, backends), 'Gemini (Neon)');
    assert.strictEqual(whoOf({ backend: 'agy', settings: { model: 'gemini-4-hydrogen' } }, null, backends), 'Gemini (Hydrogen)');
    assert.strictEqual(whoOf({ backend: 'agy', settings: { model: 'gemini-pro-orchestrator-neon' } }, null, backends), 'Gemini (Orchestrator · Neon)');
    assert.strictEqual(whoOf({ backend: 'claude', settings: { model: 'opus' } }, null, backends), 'Claude Code (Opus)');
    assert.strictEqual(whoOf({ backend: 'agy', settings: {} }, null, backends), 'Gemini');

    renderView(c, globalThis.OcChatModel.initial('s1'), {
        chat: { id: 'b'.repeat(32), dir: '/home', backend: 'agy', settings: { model: 'gemini-4-neon' } },
        backends,
        statusHost,
    });
    assert.strictEqual(statusHost.querySelector('[data-oc-who]').textContent, 'answering: Gemini (Neon)');
});

function fakeAltServe() {
    let n = 0;
    return () => {
        const subs = new Set();
        const busy = new Set();
        return {
            async start() { return 'ok'; },
            async stop() {},
            killNow() {},
            async createSession() { return { id: `alt-${++n}` }; },
            subscribe(_dir, fn) { subs.add(fn); return () => subs.delete(fn); },
            async messages() { return []; },
            async abort(sid) { busy.delete(sid); for (const fn of subs) fn({ type: 'session.idle', properties: { sessionID: sid } }); },
            async prompt(sid, _dir, text) {
                busy.add(sid);
                const mid = `m-${++n}`;
                for (const fn of subs) fn({ type: 'session.status', properties: { sessionID: sid, status: { type: 'busy' } } });
                for (const fn of subs) fn({ type: 'message.updated', properties: { info: { id: mid, sessionID: sid, role: 'assistant', time: { created: Date.now() } } } });
                for (const fn of subs) fn({ type: 'message.part.updated', properties: { part: { id: `${mid}:0`, sessionID: sid, messageID: mid, type: 'text', text: `echo:${text}` } } });
                return { sid, text };
            },
            finish(sid) {
                busy.delete(sid);
                for (const fn of subs) fn({ type: 'session.idle', properties: { sessionID: sid } });
            },
        };
    };
}

test('manager.rename persists customTitle across restarts and prompts, broadcasts lldash.title, and works via /rename route', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-rename-'));
    const dir = path.join(tmp, 'proj');
    fs.mkdirSync(dir, { recursive: true });
    const makeAlt = fakeAltServe();
    const altInsts = [];
    const mgr = S.createManager({
        home: tmp,
        allowRoots: [tmp],
        sweepMs: 0,
        altBackends: { agy: (o) => { const s = makeAlt(o); altInsts.push(s); return s; } },
    });
    const chat = await mgr.open({ dir, backend: 'agy', owner: 'owner1' });
    const events = [];
    const unsub = mgr.subscribe(chat.id, (e) => events.push(e));
    const renamed = await mgr.rename(chat.id, 'Radiance Flash-Next Pilot');
    assert.strictEqual(renamed.title, 'Radiance Flash-Next Pilot');
    assert.ok(events.some((e) => e.type === 'lldash.title' && e.title === 'Radiance Flash-Next Pilot'));

    // Subsequent prompt must NOT overwrite customTitle
    await mgr.prompt(chat.id, 'another first message');
    altInsts[0].finish(mgr.get(chat.id).sessionID);
    assert.strictEqual(mgr.get(chat.id).title, 'Radiance Flash-Next Pilot');
    unsub();

    // Survives reload from registry
    const mgr2 = S.createManager({
        home: tmp,
        allowRoots: [tmp],
        sweepMs: 0,
        altBackends: { agy: makeAlt },
    });
    const reloaded = await mgr2.load(chat.id);
    assert.strictEqual(reloaded.title, 'Radiance Flash-Next Pilot');
    assert.strictEqual(reloaded.customTitle, true);
    fs.rmSync(tmp, { recursive: true, force: true });
});

test('multiple concurrent Claude/Gemini sessions run simultaneously beyond maxServes=2 without blocking each other', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-conc-'));
    const dirs = [0, 1, 2, 3].map((i) => { const d = path.join(tmp, `d${i}`); fs.mkdirSync(d, { recursive: true }); return d; });
    const serves = [];
    const mgr = S.createManager({
        home: tmp,
        allowRoots: [tmp],
        maxServes: 2,   // opencode cap is 2; 4 concurrent agy/claude chats must still run concurrently
        sweepMs: 0,
        altBackends: {
            agy: () => { const s = fakeAltServe()(); serves.push(s); return s; },
            claude: () => { const s = fakeAltServe()(); serves.push(s); return s; },
        },
    });
    const chats = [];
    for (let i = 0; i < 4; i++) {
        chats.push(await mgr.open({ dir: dirs[i], backend: i % 2 === 0 ? 'agy' : 'claude', owner: 'owner1' }));
    }
    // Start all 4 turns concurrently
    await Promise.all(chats.map((c, i) => mgr.prompt(c.id, `task ${i}`)));
    for (const c of chats) {
        assert.strictEqual(mgr.get(c.id).state.busy, true, `chat ${c.id} should be busy concurrently`);
    }
    // Finish chat 2 independently while chats 0, 1, 3 stay busy
    serves[2].finish(mgr.get(chats[2].id).sessionID);
    assert.strictEqual(mgr.get(chats[2].id).state.busy, false);
    assert.strictEqual(mgr.get(chats[0].id).state.busy, true);
    assert.strictEqual(mgr.get(chats[1].id).state.busy, true);
    assert.strictEqual(mgr.get(chats[3].id).state.busy, true);
    fs.rmSync(tmp, { recursive: true, force: true });
});

test('ocroutes POST /api/oc/chats/:id/rename renames chat behind owner cookie and rejects empty title', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-renroute-'));
    const dir = path.join(tmp, 'home');
    fs.mkdirSync(dir, { recursive: true });
    const gateFile = path.join(tmp, 'gate.json');
    setPassphrase(gateFile, 'correct horse battery staple');
    const gate = createGate({ file: gateFile });
    const mgr = S.createManager({
        home: tmp,
        allowRoots: [tmp],
        sweepMs: 0,
        altBackends: { agy: fakeAltServe() },
    });
    const parseBody = (req) => new Promise((res) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => res(b)); });
    const routes = R.createRoutes({ manager: mgr, gate, parseBody, target: async () => { throw new Error('none'); } });
    const srv = http.createServer((req, res) => { routes.handle(req, res); });
    await new Promise((res) => srv.listen(0, '127.0.0.1', res));
    const port = srv.address().port;
    const reqJson = (method, p, body, cookie = '') => new Promise((resolve, reject) => {
        const data = body ? JSON.stringify(body) : '';
        const r = http.request({ host: '127.0.0.1', port, path: p, method, headers: { ...(cookie ? { Cookie: cookie } : {}), ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) } }, (resp) => {
            let out = ''; resp.on('data', (c) => { out += c; }); resp.on('end', () => resolve({ status: resp.statusCode, headers: resp.headers, body: JSON.parse(out || '{}') }));
        });
        r.on('error', reject);
        if (data) r.write(data);
        r.end();
    });
    try {
        const first = await reqJson('POST', '/api/oc/first', { text: 'correct horse battery staple', settings: { dir, backend: 'agy' } });
        assert.strictEqual(first.status, 200);
        const cookie = (first.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');
        const cid = first.body.chat.id;
        const bad = await reqJson('POST', `/api/oc/chats/${cid}/rename`, { title: '   ' }, cookie);
        assert.strictEqual(bad.status, 400);
        const ok = await reqJson('POST', `/api/oc/chats/${cid}/rename`, { title: 'Radiance Pilot Session' }, cookie);
        assert.strictEqual(ok.status, 200);
        assert.strictEqual(ok.body.chat.title, 'Radiance Pilot Session');
    } finally {
        srv.close();
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

test('quota reached renders live countdown + end time that ticks every second and clears at expiry', async () => {
    const { renderView, tickTimes, formatCountdown, limitStatusText } = await loadOc();
    assert.strictEqual(formatCountdown(4 * 3600000 + 23 * 60000 + 12000), '4h 23m 12s');
    assert.strictEqual(formatCountdown(65000), '1m 05s');
    assert.strictEqual(formatCountdown(9000), '9s');

    const now0 = Date.parse('2026-12-11T05:00:00Z');
    const until = now0 + 125 * 1000; // 2m 05s later
    const { document } = parseHTML('<!doctype html><html><body><div id="c"></div><div id="status"></div></body></html>');
    const c = document.getElementById('c');
    const status = document.getElementById('status');
    const st = {
        ...globalThis.OcChatModel.initial('s1'),
        error: 'RESOURCE_EXHAUSTED: quota exceeded',
    };
    renderView(c, st, {
        chat: { id: 'a'.repeat(32), dir: '/home', backend: 'agy', settings: {}, limit: { backend: 'agy', name: 'Gemini (agy)', until, estimated: false } },
        statusHost: status,
        backends: [{ id: 'agy', name: 'Gemini (agy)', available: true }],
    });

    const limNode = status.querySelector('[data-oc-limit-until]');
    assert.ok(limNode, 'quota banner rendered with data-oc-limit-until');
    tickTimes(status, now0);
    assert.match(limNode.textContent, /Gemini \(agy\) quota reached — resets in 2m 05s · ends /);
    tickTimes(status, now0 + 5000);
    assert.match(limNode.textContent, /resets in 2m 00s · ends /);
    tickTimes(status, until + 1000);
    assert.match(limNode.textContent, /limit window ended \(.*\) — ready to retry/);
    assert.match(limitStatusText(until, false, now0), /resets in 2m 05s · ends /);
});

test('manager.noteLimit parses compound durations + ISO timestamps and pushes lldash.limit to active chats', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-limit-'));
    const dir = path.join(tmp, 'proj');
    fs.mkdirSync(dir, { recursive: true });
    let t = Date.parse('2026-12-11T05:00:00Z');
    const mgr = S.createManager({
        home: tmp,
        allowRoots: [tmp],
        sweepMs: 0,
        now: () => t,
        timeZone: () => 'America/Denver',
        altBackends: { agy: fakeAltServe() },
    });
    try {
        const chat = await mgr.open({ dir, backend: 'agy', owner: 'o1' });
        const events = [];
        const unsub = mgr.subscribe(chat.id, (e) => events.push(e));
        await mgr.noteLimit('agy', 'Quota exceeded; try again in 1h 15m 30s');
        const lim = mgr.limitOf('agy');
        assert.ok(lim);
        assert.strictEqual(lim.until, t + (3600 + 15 * 60 + 30) * 1000);
        const ev = events.find((e) => e.type === 'lldash.limit');
        assert.ok(ev && ev.limit && ev.limit.until === lim.until, 'lldash.limit broadcast immediately');

        await mgr.noteLimit('agy', 'Quota exhausted until 2026-12-11T09:58:11Z');
        assert.strictEqual(mgr.limitOf('agy').until, Date.parse('2026-12-11T09:58:11Z'));
        unsub();
    } finally {
        await mgr.stopAll();
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

test('chat switcher includes a + New tab button that leaves active chat and starts a new tab', async () => {
    const { window, document } = parseHTML('<!doctype html><html><body><div id="composer-card"><div id="composer-drawer" hidden><div id="composer-agent-slot"></div></div><textarea id="user-prompt"></textarea><div id="composer-mode-slot"></div></div><div id="chat-container"></div></body></html>');
    const store = new Map();
    let newChatClicks = 0;
    globalThis.OcChatModel = require('../ui/occhat/model.js');
    globalThis.ChatLive = require('../ui/shared/chatlive.js');
    globalThis.PageDiet = require('../ui/shared/pagediet.js');
    Object.assign(globalThis, {
        window, document,
        localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, v) },
        requestAnimationFrame: (f) => setTimeout(f, 0),
        EventSource: class { close() {} },
        fetch: async (u) => {
            if (String(u) === '/api/oc/status') return { ok: true, status: 200, json: async () => ({ enabled: true, hint: null, backends: [{ id: 'agy', name: 'Gemini (agy)', available: true }] }) };
            return { ok: true, status: 200, json: async () => ({}) };
        },
    });
    window.ChatHost = {
        isNewChat: () => true, isModelLoaded: () => false,
        adoptOc() {}, updateOc() {}, forgetOc() {}, syncComposer() {}, syncDraft() {},
        newChat: () => { newChatClicks += 1; },
        webState: () => ({ title: 'Chatbot', busy: false, unread: 0 }),
    };
    await import(`../ui/occhat/index.js?newtab=${Math.random()}`);
    await new Promise((r) => setTimeout(r, 30));
    window.OcChat.show({ id: 'b'.repeat(32), dir: '/home', title: 'alpha', backend: 'agy' });
    await new Promise((r) => setTimeout(r, 10));
    const sw = document.getElementById('chat-switcher');
    const newBtn = sw.querySelector('[data-oc-new-tab]');
    assert.ok(newBtn, '+ New tab button rendered in #chat-switcher');
    newBtn.onclick();
    assert.strictEqual(newChatClicks, 1);
    assert.strictEqual(window.OcChat.activeId(), null, 'leaves active agent chat onto the new tab');
});

test('reload restores working agents into #chat-switcher and anchors Lab manager on the left', async () => {
    const LAB_ID = 'l'.repeat(32), BUSY_ID = 'b'.repeat(32), IDLE_ID = 'i'.repeat(32), OTHER_ID = 'o'.repeat(32);
    const { window, document } = parseHTML('<!doctype html><html><body><div id="composer-card"><div id="composer-drawer" hidden><div id="composer-agent-slot"></div></div><textarea id="user-prompt"></textarea><div id="composer-mode-slot"></div></div><div id="chat-container"></div></body></html>');
    const store = new Map();
    const streams = [];
    class ES { constructor(u) { this.url = u; this.closed = false; streams.push(this); } close() { this.closed = true; } }
    ES.CLOSED = 2;
    globalThis.OcChatModel = require('../ui/occhat/model.js');
    globalThis.ChatLive = require('../ui/shared/chatlive.js');
    globalThis.PageDiet = require('../ui/shared/pagediet.js');
    Object.assign(globalThis, {
        window, document,
        localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, v) },
        requestAnimationFrame: (f) => setTimeout(f, 0),
        EventSource: ES,
        fetch: async (u) => {
            const url = String(u);
            if (url === '/api/oc/status') return { ok: true, status: 200, json: async () => ({ enabled: true, hint: null, backends: [{ id: 'agy', name: 'Gemini (agy)', available: true }], pinned: [{ key: 'lab', title: 'Lab manager' }] }) };
            if (url === '/api/oc/chats/status') return {
                ok: true, status: 200, json: async () => ({
                    chats: [
                        { id: BUSY_ID, dir: '/home/p', title: 'working-one', busy: true, settings: {} },
                        { id: IDLE_ID, dir: '/home/q', title: 'idle-one', busy: false, settings: {} },
                        { id: LAB_ID, dir: '/home', title: 'Lab manager', pinned: 'lab', busy: false, settings: {} },
                    ],
                }),
            };
            return { ok: true, status: 200, json: async () => ({}) };
        },
    });
    window.ChatHost = {
        isNewChat: () => true, isModelLoaded: () => false,
        ocIds: () => [], restoreOc() {}, adoptOc() {}, updateOc() {}, forgetOc() {}, newChat() {}, syncComposer() {}, syncDraft() {},
        webState: () => ({ title: 'Chatbot', busy: false, unread: 0 }),
    };
    await import(`../ui/occhat/index.js?restoreworking=${Math.random()}`);
    await new Promise((r) => setTimeout(r, 40));
    const sw = document.getElementById('chat-switcher');
    assert.ok(sw && !sw.hidden, '#chat-switcher auto-shows on reload when Lab manager or working agents exist');
    assert.deepStrictEqual([...sw.querySelectorAll('[data-conv]')].map((b) => b.getAttribute('data-conv')), [LAB_ID, 'web', BUSY_ID], 'Lab manager anchored leftmost, idle agent excluded, busy agent auto-populated');
    assert.ok(sw.querySelector(`[data-conv="${LAB_ID}"]`).classList.contains('oc-tab-pinned'));
    assert.match(sw.querySelector(`[data-conv="${BUSY_ID}"]`).textContent, /working/);
    assert.ok(streams.some((s) => s.url.includes(BUSY_ID) && !s.closed), 'working agent SSE stream auto-started');

    window.OcChat.show({ id: OTHER_ID, dir: '/home/z', title: 'opened-later', backend: 'agy' });
    await new Promise((r) => setTimeout(r, 15));
    assert.deepStrictEqual([...sw.querySelectorAll('[data-conv]')].map((b) => b.getAttribute('data-conv')), [LAB_ID, 'web', BUSY_ID, OTHER_ID], 'Lab manager stays anchored leftmost even as other chats open');
    window.OcChat.leave();
});

test('stacked switcher chips show Chatbot, L/G/C badges, fixed width styles, reading/thinking/working phases, and blue/green/yellow dots', async () => {
    const LOC = 'a'.repeat(32), GEM = 'g'.repeat(32), CLD = 'c'.repeat(32);
    const { window, document } = parseHTML('<!doctype html><html><head></head><body><div id="composer-card"><div id="composer-drawer" hidden><div id="composer-agent-slot"></div></div><textarea id="user-prompt"></textarea><div id="composer-mode-slot"></div></div><div id="chat-container"></div></body></html>');
    const store = new Map();
    const streams = [];
    class ES { constructor(u) { this.url = u; this.closed = false; streams.push(this); } close() { this.closed = true; } emit(e) { if (!this.closed && this.onmessage) this.onmessage({ data: JSON.stringify(e) }); } }
    ES.CLOSED = 2;
    globalThis.OcChatModel = require('../ui/occhat/model.js');
    globalThis.ChatLive = require('../ui/shared/chatlive.js');
    globalThis.PageDiet = require('../ui/shared/pagediet.js');
    Object.assign(globalThis, {
        window, document,
        localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, v) },
        requestAnimationFrame: (f) => setTimeout(f, 0),
        EventSource: ES,
        fetch: async (u) => {
            if (String(u) === '/api/oc/status') return { ok: true, status: 200, json: async () => ({ enabled: true, hint: null, backends: [{ id: 'opencode', name: 'opencode', available: true }, { id: 'agy', name: 'Gemini (agy)', available: true }, { id: 'claude', name: 'Claude Code', available: true }] }) };
            return { ok: true, status: 200, json: async () => ({}) };
        },
    });
    window.ChatHost = {
        isNewChat: () => true, isModelLoaded: () => false,
        adoptOc() {}, updateOc() {}, forgetOc() {}, newChat() {}, syncComposer() {}, syncDraft() {},
        webState: () => ({ title: 'Chatbot', busy: false, done: false, unread: 0 }),
    };
    await import(`../ui/occhat/index.js?chips=${Math.random()}`);
    await new Promise((r) => setTimeout(r, 20));
    const css = [...document.querySelectorAll('style')].map((s) => s.textContent).join('\n');
    assert.match(css, /\.oc-switch\{[^}]*flex-wrap:wrap/, 'switcher stacks chips instead of sideways scrolling');
    assert.match(css, /\.oc-tab\{[^}]*width:13\.75rem/, 'fixed chip width avoids CSS thrashing');
    assert.match(css, /\.oc-tab-words\{[^}]*width:4\.4rem/, 'fixed phase word width prevents jitter');
    assert.match(css, /\.oc-tab\.is-busy \.oc-tab-dot\{[^}]*background:#3b82f6[^}]*animation:oc-dot/, 'blue pulsing dot when doing work');
    assert.match(css, /\.oc-tab\.is-done \.oc-tab-dot\{[^}]*background:#22c55e/, 'green dot on completed turn');
    assert.match(css, /\.oc-tab\.is-asking \.oc-tab-dot\{[^}]*background:#eab308/, 'yellow dot when waiting on you');

    window.OcChat.show({ id: LOC, dir: '/home/l', title: 'local-ses', backend: 'opencode' });
    const esLoc = streams[streams.length - 1];
    esLoc.emit({ type: 'lldash.snapshot', chat: { id: LOC, title: 'local-ses', backend: 'opencode', dir: '/home/l' }, state: { ...globalThis.OcChatModel.initial('sL'), busy: true, status: 'busy' } });
    await new Promise((r) => setTimeout(r, 10));
    window.OcChat.show({ id: GEM, dir: '/home/g', title: 'gem-ses', backend: 'agy' });
    const esGem = streams[streams.length - 1];
    esGem.emit({ type: 'lldash.snapshot', chat: { id: GEM, title: 'gem-ses', backend: 'agy', dir: '/home/g' }, state: { ...globalThis.OcChatModel.initial('sG'), busy: false, status: 'idle', messages: [{ info: { id: 'm1', role: 'assistant' }, parts: [{ type: 'text', text: 'hi' }] }] } });
    await new Promise((r) => setTimeout(r, 10));
    window.OcChat.show({ id: CLD, dir: '/home/c', title: 'cld-ses', backend: 'claude' });
    const esCld = streams[streams.length - 1];
    esCld.emit({ type: 'lldash.snapshot', chat: { id: CLD, title: 'cld-ses', backend: 'claude', dir: '/home/c' }, state: { ...globalThis.OcChatModel.initial('sC'), busy: true, status: 'busy', questions: [{ id: 'q1', questions: [{ question: 'Go?' }] }] } });
    await new Promise((r) => setTimeout(r, 10));

    const sw = document.getElementById('chat-switcher');
    assert.strictEqual(sw.querySelector('[data-conv="web"] .oc-tab-title').textContent, 'Chatbot');
    assert.strictEqual(sw.querySelector('[data-conv="web"] .oc-tab-kind').textContent, 'L');
    assert.strictEqual(sw.querySelector(`[data-conv="${LOC}"] .oc-tab-kind`).textContent, 'L');
    assert.strictEqual(sw.querySelector(`[data-conv="${GEM}"] .oc-tab-kind`).textContent, 'G');
    assert.strictEqual(sw.querySelector(`[data-conv="${CLD}"] .oc-tab-kind`).textContent, 'C');
    assert.ok(sw.querySelector(`[data-conv="${GEM}"]`).classList.contains('is-done'), 'completed turn gets green dot');
    assert.ok(sw.querySelector(`[data-conv="${CLD}"]`).classList.contains('is-asking'), 'waiting on you gets yellow dot');
    assert.strictEqual(sw.querySelector(`[data-conv="${CLD}"] .oc-tab-words`).textContent, 'waiting');

    // Phase switches: reading -> thinking -> working -> done
    esLoc.emit({ type: 'lldash.progress', progress: { state: 'reading', done: 100, total: 1000 } });
    await new Promise((r) => setTimeout(r, 10));
    assert.strictEqual(sw.querySelector(`[data-conv="${LOC}"] .oc-tab-words`).textContent, 'reading');
    assert.ok(sw.querySelector(`[data-conv="${LOC}"]`).classList.contains('is-busy'));

    esLoc.emit({ type: 'lldash.progress', progress: { state: 'waiting' } });
    esLoc.emit({ type: 'message.updated', properties: { info: { id: 'a1', sessionID: 'sL', role: 'assistant' } } });
    esLoc.emit({ type: 'message.part.updated', properties: { part: { id: 'r1', sessionID: 'sL', messageID: 'a1', type: 'reasoning', text: 'pondering...' } } });
    await new Promise((r) => setTimeout(r, 10));
    assert.strictEqual(sw.querySelector(`[data-conv="${LOC}"] .oc-tab-words`).textContent, 'thinking');

    esLoc.emit({ type: 'message.part.updated', properties: { part: { id: 'r1', sessionID: 'sL', messageID: 'a1', type: 'reasoning', text: 'pondering...', time: { end: 1 } } } });
    esLoc.emit({ type: 'message.part.updated', properties: { part: { id: 't1', sessionID: 'sL', messageID: 'a1', type: 'tool', tool: 'read', state: { status: 'running', input: { filePath: 'a.js' } } } } });
    await new Promise((r) => setTimeout(r, 10));
    assert.strictEqual(sw.querySelector(`[data-conv="${LOC}"] .oc-tab-words`).textContent, 'reading');

    esLoc.emit({ type: 'message.part.updated', properties: { part: { id: 't1', sessionID: 'sL', messageID: 'a1', type: 'tool', tool: 'read', state: { status: 'completed', input: { filePath: 'a.js' }, output: 'ok' } } } });
    esLoc.emit({ type: 'message.part.updated', properties: { part: { id: 't2', sessionID: 'sL', messageID: 'a1', type: 'tool', tool: 'edit', state: { status: 'running', input: { filePath: 'a.js' } } } } });
    await new Promise((r) => setTimeout(r, 10));
    assert.strictEqual(sw.querySelector(`[data-conv="${LOC}"] .oc-tab-words`).textContent, 'working');

    esLoc.emit({ type: 'session.status', properties: { sessionID: 'sL', status: { type: 'idle' } } });
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(sw.querySelector(`[data-conv="${LOC}"]`).classList.contains('is-done'));
    window.OcChat.leave();
});

test('page refresh restores the active agent chat from sessionStorage and reconnects its stream after transient closure', async () => {
    const GEM = 'd'.repeat(32);
    const { window, document } = parseHTML('<!doctype html><html><body><div id="composer-card"><div id="composer-drawer" hidden><div id="composer-agent-slot"></div></div><textarea id="user-prompt"></textarea><div id="composer-mode-slot"></div></div><div id="chat-container"></div></body></html>');
    const lStore = new Map();
    const sStore = new Map([['occhat.active', GEM]]);
    const streams = [];
    class ES {
        constructor(u) { this.url = u; this.readyState = 1; this.closed = false; streams.push(this); }
        close() { this.closed = true; this.readyState = 2; }
        emit(e) { if (!this.closed && this.onmessage) this.onmessage({ data: JSON.stringify(e) }); }
        drop() { this.readyState = 2; if (this.onerror) this.onerror(); }
    }
    ES.CLOSED = 2;
    globalThis.OcChatModel = require('../ui/occhat/model.js');
    globalThis.ChatLive = require('../ui/shared/chatlive.js');
    globalThis.PageDiet = require('../ui/shared/pagediet.js');
    Object.assign(globalThis, {
        window, document,
        localStorage: { getItem: (k) => (lStore.has(k) ? lStore.get(k) : null), setItem: (k, v) => lStore.set(k, v), removeItem: (k) => lStore.delete(k) },
        sessionStorage: { getItem: (k) => (sStore.has(k) ? sStore.get(k) : null), setItem: (k, v) => sStore.set(k, v), removeItem: (k) => sStore.delete(k) },
        requestAnimationFrame: (f) => setTimeout(f, 0),
        EventSource: ES,
        fetch: async (u) => {
            const url = String(u);
            if (url === '/api/oc/status') return { ok: true, status: 200, json: async () => ({ enabled: true, hint: null, backends: [{ id: 'agy', name: 'Gemini (agy)', available: true }] }) };
            if (url === '/api/oc/chats/status') return { ok: true, status: 200, json: async () => ({ chats: [{ id: GEM, dir: '/home', title: 'multi-device', backend: 'agy', busy: true, settings: {} }] }) };
            if (url === `/api/oc/chats/${GEM}/config`) return { ok: true, status: 200, json: async () => ({ backends: [{ id: 'agy', name: 'Gemini (agy)', available: true }], defaults: {} }) };
            return { ok: true, status: 200, json: async () => ({}) };
        },
    });
    window.ChatHost = {
        isNewChat: () => true, isModelLoaded: () => false,
        ocIds: () => [], restoreOc() {}, adoptOc() {}, updateOc() {}, forgetOc() {}, newChat() {}, syncComposer() {}, syncDraft() {},
        webState: () => ({ title: 'Chatbot', busy: false, unread: 0 }),
    };
    await import(`../ui/occhat/index.js?ssrestore=${Math.random()}`);
    await new Promise((r) => setTimeout(r, 40));

    assert.strictEqual(window.OcChat.activeId(), GEM, 'reopens active session from sessionStorage after refresh');
    assert.strictEqual(streams.length, 1);
    streams[0].emit({ type: 'lldash.snapshot', chat: { id: GEM, title: 'multi-device', backend: 'agy', dir: '/home' }, state: { ...globalThis.OcChatModel.initial('sG'), busy: true, status: 'busy' } });
    await new Promise((r) => setTimeout(r, 15));

    // Simulate stream closing during server restart, then decorate() recovering when server returns
    streams[0].drop();
    await new Promise((r) => setTimeout(r, 15));
    await window.OcChat.decorateHistory();
    await new Promise((r) => setTimeout(r, 20));
    assert.strictEqual(streams.length, 2, 'decorateHistory reopened closed active SSE stream');
    streams[1].emit({ type: 'lldash.snapshot', chat: { id: GEM, title: 'multi-device', backend: 'agy', dir: '/home' }, state: { ...globalThis.OcChatModel.initial('sG'), busy: true, status: 'busy' } });
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(!document.getElementById('chat-container').textContent.includes('not on the dashboard any more'), 'transient stream error cleared on snapshot');

    window.OcChat.leave();
    assert.strictEqual(sStore.get('occhat.active'), undefined, 'leave clears sessionStorage active chat');
});

test('answering button owns model/cards popup, cog keeps non-model settings only, inactive Chatbot chip stays hidden, and Gemini hides local options', async () => {
    const LAB = 'e'.repeat(32);
    const { window, document } = parseHTML('<!doctype html><html><body><div id="composer-card"><div id="composer-drawer" hidden><div id="composer-agent-slot"></div><div class="composer-drawer-extras"><select id="chat-thinking"><option value="" selected>default</option></select></div><div id="composer-drawer-foot"></div></div><div id="composer-status-slot" hidden></div><textarea id="user-prompt"></textarea><div id="composer-mode-slot"></div></div><div id="chat-container"></div><div id="chat-switcher" hidden></div></body></html>');
    const store = new Map();
    const streams = [];
    class ES {
        constructor(u) { this.url = u; this.readyState = 1; streams.push(this); }
        close() { this.readyState = 2; }
        emit(e) { if (this.onmessage) this.onmessage({ data: JSON.stringify(e) }); }
    }
    ES.CLOSED = 2;
    globalThis.OcChatModel = require('../ui/occhat/model.js');
    globalThis.ChatLive = require('../ui/shared/chatlive.js');
    globalThis.PageDiet = require('../ui/shared/pagediet.js');
    globalThis.LMDash = { hasPlugin: (p) => p === 'bench' };
    Object.assign(globalThis, {
        window, document,
        localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) },
        sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
        requestAnimationFrame: (f) => setTimeout(f, 0),
        EventSource: ES,
        fetch: async (u) => {
            const url = String(u);
            if (url === '/api/oc/status') return {
                ok: true, status: 200, json: async () => ({
                    enabled: true, hint: null, roots: ['/code'],
                    pinned: [{ key: 'lab', title: 'Lab manager', backend: 'opencode' }],
                    backends: [
                        { id: 'opencode', name: 'opencode', available: true },
                        { id: 'agy', name: 'Gemini (agy)', available: true, models: [{ id: 'g3p', label: 'Gemini 3 Pro', efforts: ['low', 'high'] }] },
                    ],
                }),
            };
            if (url === `/api/oc/chats/${LAB}/config`) return {
                ok: true, status: 200, json: async () => ({
                    backends: [
                        { id: 'opencode', name: 'opencode', available: true },
                        { id: 'agy', name: 'Gemini (agy)', available: true, models: [{ id: 'g3p', label: 'Gemini 3 Pro', efforts: ['low', 'high'] }] },
                    ],
                    defaults: {}, model: { model: '/m/Qwen4.gguf', ctx: 65536 },
                }),
            };
            return { ok: true, status: 200, json: async () => ({}) };
        },
    });
    window.ChatHost = {
        isNewChat: () => true, isModelLoaded: () => false,
        setDrawerOpen() {}, ocIds: () => [], restoreOc() {}, adoptOc() {}, updateOc() {}, forgetOc() {}, newChat() {}, syncComposer() {}, syncDraft() {},
        webState: () => ({ title: 'Chatbot', busy: false, done: false, unread: 0, active: false }),
    };
    await import(`../ui/occhat/index.js?sep=${Math.random()}`);
    await new Promise((r) => setTimeout(r, 30));

    // Switch to Agent mode + Gemini before sending a message
    document.querySelector('[data-oc-mode="agent"]').onclick();
    const whoNew = document.querySelector('#composer-status-slot [data-oc-who]');
    assert.ok(whoNew && whoNew.tagName === 'BUTTON', 'answering chip is an interactive button in new Agent mode');
    whoNew.onclick();
    const mPop = document.getElementById('oc-model-pop');
    assert.strictEqual(mPop.hidden, false, 'clicking answering opens #oc-model-pop');
    const newBkSel = mPop.querySelector('[data-oc-backend]');
    const agyOpt = [...newBkSel.options].find((o) => o.value === 'agy');
    assert.ok(agyOpt);
    agyOpt.selected = true;
    newBkSel.onchange();
    assert.strictEqual(mPop.querySelector('[data-oc-takeover]'), null, 'Gemini hides Choose card(s) / lanes in answering popup');
    assert.strictEqual(document.querySelector('.composer-drawer-extras').hidden, true, 'cog hides Chatbot extras in Agent mode');

    // Open a Lab manager chat using Gemini (agy) while carrying localModel/card/onBusy/laneBorrow controls from server
    window.OcChat.show({ id: LAB, dir: '/lab', pinned: 'lab', title: 'Lab manager', backend: 'agy' });
    await new Promise((r) => setTimeout(r, 20));
    streams[streams.length - 1].emit({
        type: 'lldash.snapshot',
        chat: {
            id: LAB, dir: '/lab', pinned: 'lab', title: 'Lab manager', backend: 'agy', settings: {},
            controls: [
                { key: 'yolo', type: 'checkbox', label: 'yolo', value: true },
                { key: 'wake', type: 'select', label: 'Wake', value: 'between', options: [['between', 'between']] },
                { key: 'localModel', type: 'info', label: 'local model', value: 'Qwen4' },
                { key: 'card', type: 'info', label: 'card', value: 'no card held' },
                { key: 'onBusy', type: 'select', label: 'When the card is busy', value: 'takeover', options: [['takeover', 'takeover']] },
                { key: 'laneBorrow', type: 'select', label: 'Between-runs GPU borrow', value: 'off', options: [['off', 'off']] },
            ],
        },
        state: globalThis.OcChatModel.initial('sLab'),
    });
    await new Promise((r) => setTimeout(r, 30));

    // Unused Chatbot tab omitted when Lab chat is active and Chatbot has no active session
    const sw = document.getElementById('chat-switcher');
    assert.ok(sw.querySelector(`[data-conv="${LAB}"]`), 'Lab manager stays pinned in top switcher');
    assert.strictEqual(sw.querySelector('[data-conv="web"]'), null, 'unused Chatbot chip is not pinned when inactive');

    // Cog (#composer-agent-slot) has ONLY non-model Lab settings (yolo, Wake); NO backend/model/local controls
    const slot = document.getElementById('composer-agent-slot');
    assert.ok(slot.querySelector('[data-oc-control="yolo"]'));
    assert.ok(slot.querySelector('[data-oc-control="wake"]'));
    assert.strictEqual(slot.querySelector('[data-oc-backend]'), null);
    assert.strictEqual(slot.querySelector('[data-oc-model]'), null);
    assert.strictEqual(slot.querySelector('[data-oc-control="localModel"]'), null);
    assert.strictEqual(slot.querySelector('[data-oc-control="card"]'), null);
    assert.strictEqual(slot.querySelector('[data-oc-control="onBusy"]'), null);
    assert.strictEqual(slot.querySelector('[data-oc-control="laneBorrow"]'), null);

    // Answering popup (#oc-model-pop) holds backend + Gemini model + Thinking effort, and hides ALL local-model/card controls
    document.querySelector('#composer-status-slot [data-oc-who]').onclick();
    assert.strictEqual(mPop.hidden, false);
    assert.ok(mPop.querySelector('[data-oc-backend]'));
    assert.ok(mPop.querySelector('[data-oc-model]'));
    assert.ok(mPop.querySelector('[data-oc-model-thinking]'));
    assert.strictEqual(mPop.querySelector('[data-oc-control="localModel"]'), null, 'Gemini hides localModel');
    assert.strictEqual(mPop.querySelector('[data-oc-control="card"]'), null, 'Gemini hides card');
    assert.strictEqual(mPop.querySelector('[data-oc-control="onBusy"]'), null, 'Gemini hides onBusy');
    assert.strictEqual(mPop.querySelector('[data-oc-control="laneBorrow"]'), null, 'Gemini hides laneBorrow');
    assert.strictEqual(mPop.querySelector('[data-oc-takeover]'), null, 'Gemini hides Choose card(s) / lanes');
    assert.strictEqual(mPop.querySelector('[data-oc-ctx]'), null, 'Gemini hides opencode compaction ctx');
});

test('phone PWA keeps attach button outside mobile-hidden secondary row and respects viewport-fit=cover + visualViewport height + safe-area insets', () => {
    const dashDir = path.resolve(__dirname, '..');
    const html = fs.readFileSync(path.join(dashDir, 'index.html'), 'utf8');
    const css = fs.readFileSync(path.join(dashDir, 'vendor', 'tailwind.css'), 'utf8');
    const { document } = parseHTML(html);

    const vp = document.querySelector('meta[name="viewport"]');
    assert.ok(vp && /viewport-fit=cover/.test(vp.getAttribute('content') || ''), 'viewport-fit=cover set for notch/home-bar PWAs');
    assert.match(html, /--app-h/, 'visualViewport height synced into --app-h');
    assert.ok(document.getElementById('chat-container').classList.contains('min-h-0'), '#chat-container allows flex shrinking on mobile');

    const attach = document.getElementById('attach-image-btn');
    const secondary = document.getElementById('composer-secondary');
    const toolbar = document.getElementById('composer-toolbar');
    assert.ok(attach && toolbar.contains(attach), '#attach-image-btn stays inside #composer-toolbar');
    assert.ok(!secondary.contains(attach), '#attach-image-btn moved out of #composer-secondary so phones (<768px) always see it');

    assert.match(css, /env\(safe-area-inset-top/, 'topbar accounts for safe-area-inset-top');
    assert.match(css, /#chat-input-bar\{[^}]*env\(safe-area-inset-bottom/, 'composer bottom respects safe-area-inset-bottom');
});


