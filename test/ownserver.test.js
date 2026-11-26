// The dashboard's own server on the lanes answer (2026-11-02). Kyle: "Monitor mode seems broken for monitoring a model
// launched in the dashboard, as if perhaps it only works now for models running externally in the test queues."
// A model started from the Launch page is no queue lane, so it never reached the lanes answer that the sidebar, Monitor's
// server cards and dash-cli print (telemetry-1029). Monitor fell back to its Live Request card, which only llama-server's
// stdout lines drive: a Strata launch read "idle" throughout, and with any queue lane listed the card is hidden. Now the
// server lists its own server too (`own: true`, lib/lanetps.js ownServerLane), sampled by the lane engine poller.
// Here: server4.js's real code (ownServerTarget / ownServerRecord / lanesLive / pollLaneEngines / engineAt, cut out of the
// file) against a FAKE engine on a local port -- Strata's GET /metrics and llama-server's /props + /slots -- then
// script.js's real sidebar + Monitor code on a stub DOM with that answer, alone and next to a queue lane.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const path = require('path');
const lt = require('../lib/lanetps');
const slotsModel = require('../lib/slots');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const script = read('script.js'), server = read('server4.js');

function sliceFn(src, name) {
    let start = src.indexOf(`\nfunction ${name}(`);
    if (start < 0) start = src.indexOf(`\nasync function ${name}(`);
    assert.ok(start >= 0, `has function ${name}`);
    let i = src.indexOf('{', src.indexOf(')', start)), depth = 0;
    for (; i < src.length; i++) {
        if (src[i] === '{') depth++;
        else if (src[i] === '}' && --depth === 0) break;
    }
    return src.slice(start + 1, i + 1);
}
function sliceConst(src, name) {
    const start = src.indexOf(`\nconst ${name} = `);
    assert.ok(start >= 0, `has const ${name}`);
    return src.slice(start + 1, src.indexOf(';\n', start) + 1);
}

// ---- a fake engine: Strata (/metrics JSON with `live`) or llama-server (/props + /slots; /metrics is not JSON) ----
function fakeEngine(kind) {
    const st = { live: { state: 'idle' }, slot: null };
    const srv = http.createServer((req, res) => {
        const json = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
        if (req.url === '/health') return json(200, { status: 'ok' });
        if (kind === 'strata' && req.url === '/metrics') return json(200, { engine: { name: 'Strata', context: 262144 }, live: st.live });
        if (kind === 'llama' && req.url === '/metrics') { res.writeHead(501); return res.end('metrics disabled'); }
        if (kind === 'llama' && req.url === '/props') return json(200, { build_info: 'b11815-abc', model_path: '/m/Qwen3.8-27B-UD-Q4_K_XL.gguf' });
        if (kind === 'llama' && req.url === '/slots') return json(200, [st.slot || { id: 0, n_ctx: 65536, is_processing: false, id_task: 1 }]);
        res.writeHead(404); res.end();
    });
    return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ st, port: srv.address().port, close: () => new Promise((r) => srv.close(r)) })));
}

// ---- server4.js's own-server path, live in a sandbox (no plugin lanes: monitor.lanes answers nothing) ----
// Since 2026-11-26 the engine sampler is lib/enginesampler.js (the own server's instance here; a plugin's lanes have theirs).
const engineSampler = require('../lib/enginesampler');
function serverPath(port, { engine }) {
    const names = ['ownServerTarget', 'ownServerRecord', 'lanesLive'];
    const code = [
        'let ownEngineProbe = { key: null, engine: null, at: 0 };',
        'const ownSampler = engineSampler.createEngineSampler({ wanted: () => true });',
        ...names.map((n) => sliceFn(server, n)),
        'return { lanesLive, pollLaneEngines: () => ownSampler.poll(), probe: () => ownEngineProbe };',
    ].join('\n');
    const env = {
        serverState: 'ready', llamaProcess: { pid: 4242 }, currentLaunchConfig: engine === 'strata' ? { engine: 'strata', port } : { port },
        currentLaunchCommand: engine === 'strata' ? 'python serve/server.py cfg.json' : `llama-server --port ${port}`,
        currentModel: '/m/Qwen3.8-Flash-Next-IQ3_S.gguf', liveProgress: {},
        lastServerTelemetry: { stats: { devices: [{ label: 'RX 7900 XTX #1', host: 'local' }, { label: 'RX 7900 XTX #2', host: 'local' }] } },
    };
    const sandbox = {
        laneTps: lt, engineSampler, path, Date,
        plugins: { call: () => [] }, lanesEdge() {},
        portFromLaunchCommand: () => port, modelNameFromPath: (p) => path.basename(String(p)).replace(/\.gguf$/, ''),
        get serverState() { return env.serverState; }, get llamaProcess() { return env.llamaProcess; },
        get currentLaunchConfig() { return env.currentLaunchConfig; }, get currentLaunchCommand() { return env.currentLaunchCommand; },
        get currentModel() { return env.currentModel; }, get liveProgress() { return env.liveProgress; }, get lastServerTelemetry() { return env.lastServerTelemetry; },
    };
    const keys = Object.keys(sandbox);
    const api = new Function('S', `with (S) { return (function () { ${code} })(); }`)(sandbox);
    return { ...api, env, keys };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('server path, Strata launched from the dashboard: its /metrics reaches the lanes answer as an `own` record', async () => {
    const eng = await fakeEngine('strata');
    try {
        const s = serverPath(eng.port, { engine: 'strata' });
        assert.equal(s.lanesLive().lanes.length, 1, 'listed from the first answer (idle until the engine is sampled)');
        eng.st.live = { state: 'generating', tok_s: 66.3, generated: 1530, prompt_tokens: 162215 };
        await s.pollLaneEngines();
        let L = s.lanesLive();
        assert.equal(L.lanes.length, 1);
        const own = L.lanes[0];
        assert.equal(own.own, true);
        assert.equal(own.lane, lt.OWN_LANE);
        assert.equal(own.engine, 'Strata');
        assert.equal(own.label, '2x RX 7900 XTX Strata');
        assert.equal(own.enginePort, eng.port);
        assert.equal(own.phase, 'gen');
        assert.deepEqual(own.shown, { gen: 66.3, prefill: null });
        assert.deepEqual({ busy: L.totals.busy, gen: L.totals.gen, servers: L.totals.servers }, { busy: true, gen: 66.3, servers: 1 });
        // reading a prompt: the engine's own mean read rate
        eng.st.live = { state: 'reading', prompt_read: 81000, prompt_total: 162215, prefill_tok_s_mean: 1274.4, prompt_tokens: 162215 };
        await s.pollLaneEngines();
        L = s.lanesLive();
        assert.equal(L.lanes[0].phase, 'prefill');
        assert.deepEqual(L.lanes[0].shown, { gen: 0, prefill: 1274.4 });
        assert.equal(L.totals.prefill, 1274.4);
        // idle: still a card (it is up), nothing shown, not busy
        eng.st.live = { state: 'idle' };
        await s.pollLaneEngines();
        L = s.lanesLive();
        assert.equal(L.lanes[0].phase, 'idle');
        assert.equal(L.totals.busy, false);
        // stopped: gone, and the answer is the old empty one
        s.env.serverState = 'stopped';
        L = s.lanesLive();
        assert.deepEqual(L.lanes, []);
        assert.equal(L.totals.busy, false);
    } finally { await eng.close(); }
});

test('server path, llama-server launched from the dashboard: its /slots generation rate reaches the lanes answer', async () => {
    const eng = await fakeEngine('llama');
    try {
        const s = serverPath(eng.port, { engine: 'llama' });
        s.lanesLive();
        const base = { id: 0, n_ctx: 65536, is_processing: true, id_task: 7, n_prompt_tokens: 4000, n_prompt_tokens_processed: 4000, n_prompt_tokens_cache: 0 };
        eng.st.slot = { ...base, next_token: [{ n_decoded: 10 }] };
        await s.pollLaneEngines();
        await sleep(400);
        eng.st.slot = { ...base, next_token: [{ n_decoded: 30 }] };
        await s.pollLaneEngines();
        const L = s.lanesLive();
        const own = L.lanes[0];
        assert.equal(own.engine, 'llama');
        assert.equal(own.phase, 'gen');
        assert.ok(own.shown.gen > 5 && own.shown.gen < 80, `gen ~50 t/s from the slot counters, got ${own.shown.gen}`);
        assert.equal(L.totals.gen, own.shown.gen);
        assert.equal(s.probe().engine, 'llama', 'what answers on the port confirms the guess');
    } finally { await eng.close(); }
});

test('ownServerLane: llama-server reading a short prompt -- /slots has no rate yet, its stdout progress line has', () => {
    const now = 1_760_000_000_000;
    const sample = { at: now - 200, src: 'slots', phase: 'prefill', gen: 0, prefill: null, progress: null, ctx: 900, ctxMax: 65536 };
    const r = lt.ownServerLane({ engine: 'llama', port: 8080, gpu: 'RTX 3060', sample, stdout: { prefillTps: 812.44, prefillProgress: 0.4 }, now });
    assert.equal(r.phase, 'prefill');
    assert.deepEqual(lt.shownRates(r), { gen: 0, prefill: 812.4 });
    assert.equal(r.prefillSrc, 'stdout');
    assert.equal(r.progress, 0.4);
    // stale sample: idle, nothing shown, no tap to speak for it
    const stale = lt.ownServerLane({ engine: 'llama', port: 8080, sample: { ...sample, at: now - 10_000 }, now });
    assert.equal(stale.phase, 'idle');
    assert.equal(stale.label, 'LL-Dash llama');
});

// ---- script.js's sidebar + Monitor code on a stub DOM (as test/sidebarmatch.test.js) ----
function fakeEl(id) {
    const cls = new Set();
    return { id, innerText: '', textContent: '', title: '', className: '', style: {}, dataset: {}, _html: '',
        get innerHTML() { return this._html; }, set innerHTML(v) { this._html = String(v); },
        classList: { add: (c) => cls.add(c), remove: (c) => cls.delete(c), toggle: (c, on) => (on ? cls.add(c) : cls.delete(c)), contains: (c) => cls.has(c) } };
}
function browser() {
    const els = new Map();
    const box = fakeEl('monitor-servers');
    let cards = new Map();
    Object.defineProperty(box, 'innerHTML', {
        get() { return box._html; },
        set(v) {
            box._html = String(v); cards = new Map();
            for (const m of box._html.matchAll(/data-lane="([^"]*)"/g)) {
                const fields = {};
                for (const f of ['label', 'phase', 'item', 'task', 'bar', 'what', 'rate']) fields[f] = fakeEl(f);
                cards.set(m[1], { querySelector: (sel) => fields[/data-f="([^"]+)"/.exec(sel)[1]], fields });
            }
        },
    });
    box.querySelector = (sel) => cards.get(/data-lane="([^"]+)"/.exec(sel)[1]) || null;
    els.set('monitor-servers', box);
    const document = { getElementById: (id) => { if (!els.has(id)) els.set(id, fakeEl(id)); return els.get(id); } };
    const fnNames = ['laneShown', 'lanesView', 'monitorLanes', 'laneTooltip', 'accumulateLaneAverages', 'laneRowsHtml', 'renderLaneSum',
        'clearLaneSum', 'applyLanesLive', 'renderMonitorServers', 'queueLanesBusy', 'showPrefillIdle'];
    const code = [
        'let laneSum = null, lanesDriveAverages = false, laneAvgLastAt = 0, laneChartStart = 0, monitorServersKey = "";',
        'let tpsChart = null, tpsHistory = [], tpsHistoryFull = [];',
        'const runningAverages = { prefillTokens: 0, prefillSeconds: 0, genTokens: 0, genSeconds: 0 };',
        sliceConst(script, 'LANES_POLL_MS'), sliceConst(script, 'LANE_SRC'), sliceConst(script, 'laneShortLabel'),
        ...fnNames.map((n) => sliceFn(script, n)),
        'return { applyLanesLive, queueLanesBusy, state: () => ({ laneSum, lanesDriveAverages, runningAverages, laneAvgLastAt }), setAvgAt: (t) => { laneAvgLastAt = t; } };',
    ].join('\n');
    const window = { dispatchEvent() {}, __lanesLive: null };
    const sandbox = {
        document, window, Event: class { constructor(t) { this.type = t; } }, CSS: { escape: (s) => s },
        TV: { labelHtml: (s) => s }, OMNI_LANE_COLORS: ['#0f0'], escapeHtml: (s) => String(s),
        isMonitorModeActive: true, sessionTickSamples: [], lastKnownServerState: 'ready', externalWasActive: false,
        renderQueueBadge() {}, resetTpsHistory() {}, updateAverageUI() {}, newPrefillReadings: () => [], refreshExpandedChartLive() {}, drawTpsChart() {},
    };
    const api = new Function(...Object.keys(sandbox), code)(...Object.values(sandbox));
    return { ...api, el: (id) => document.getElementById(id), card: (lane) => (cards.get(lane) || {}).fields || null };
}
const T0 = 1_760_000_000_000;
function ownGenerating(now, tokS = 66.3) {
    const smp = lt.parseStrataLive({ engine: { context: 262144 }, live: { state: 'generating', tok_s: tokS, generated: 900, prompt_tokens: 40000 } }, now - 300);
    return lt.ownServerLane({ engine: 'Strata', port: 8095, gpu: '2x RX 7900 XTX', model: 'Qwen3.8-Flash-Next-IQ3_S', sample: smp, now });
}
function queueLaneGenerating(now, tokS = 40.2) {
    const smp = lt.parseStrataLive({ engine: { context: 131072 }, live: { state: 'generating', tok_s: tokS, generated: 300, prompt_tokens: 9000 } }, now - 300);
    return { lane: 'laptop-4090', label: 'RTX 4090 Laptop llama', gpu: 'RTX 4090 Laptop', engine: 'llama', item: 'queue-item-1557', connected: true,
        ...lt.laneRates(lt.createLaneMeter().rates(now), smp, now) };
}

test('browser: the dashboard-launched model alone -- its Monitor card and the sidebar show its live rate', () => {
    const now = T0 + 10_000;
    const b = browser();
    b.applyLanesLive({ at: now, ...lt.combine([ownGenerating(now)]) });
    const c = b.card(lt.OWN_LANE);
    assert.ok(c, 'Monitor has a card for it');
    assert.equal(c.rate.textContent, '66.3 t/s');
    assert.equal(c.phase.textContent, 'generating');
    assert.equal(c.label.title, 'launched from this dashboard (port 8095)');
    assert.equal(c.task.textContent, 'launched from this dashboard');
    assert.equal(c.item.textContent, 'Qwen3.8-Flash-Next-IQ3_S');
    assert.equal(b.el('metric-gen').innerText, '66.3 t/s', 'sidebar');
    assert.equal(b.queueLanesBusy().length, 0, 'the engine pill does not call it a queue lane');
});

test('browser: the dashboard-launched model AND a queue lane -- both cards, the sidebar is their sum, averages count each once', () => {
    const now = T0 + 20_000;
    const b = browser();
    const answer = { at: now, ...lt.combine([queueLaneGenerating(now), ownGenerating(now)]) };
    assert.equal(answer.totals.gen, 106.5);
    b.applyLanesLive(answer);
    assert.equal(b.card(lt.OWN_LANE).rate.textContent, '66.3 t/s');
    assert.equal(b.card('laptop-4090').rate.textContent, '40.2 t/s');
    assert.equal(b.el('metric-gen').innerText, '106.5 t/s', 'sidebar = the two cards, each once');
    assert.equal(b.queueLanesBusy().length, 1, 'only the queue lane is a queue lane');
    // the averages integrate the sum once per tick (and the managed COMPLETION stands down meanwhile: see the source test)
    b.setAvgAt(Date.now() - 1000);
    b.applyLanesLive({ ...answer, at: now + 1000 });
    const a = b.state().runningAverages;
    assert.ok(Math.abs(a.genTokens / a.genSeconds - 106.5) < 0.01, `average gen = the sum, got ${a.genTokens / a.genSeconds}`);
    assert.ok(Math.abs(a.genSeconds - 1) < 0.2, `one second counted once, got ${a.genSeconds}`);
});

test('source: the managed COMPLETION does not add to the averages the lanes answer already drives; the public file leaves the own record out', () => {
    assert.match(script, /if \(!lanesDriveAverages\) saveMetricsToAverages\(payload\.promptTps, payload\.genTps, payload\.promptTokens, payload\.genTokens\);/);
    // the public file is written from the bench plugin's own lane records, which never hold the dashboard's server
    assert.match(read('plugins/bench/lib/lanes.js') /* TRANSITIONAL-BENCH */, /const recs = lanes\(\);[^\n]*\n\s*const pub = recs\.map\(/);
    assert.match(server, /prefillTps: ownListed \? null : \(liveProgress\.prefillTps \?\? null\), lanes \}/);
    assert.match(sliceFn(server, 'lanesForMonitor'), /\.\.\.\(l\.own \? \{ own: true \} : \{\}\)/);
    // a queue lane whose engine IS the dashboard's server is shown once, as the lane
    assert.match(sliceFn(server, 'lanesLive'), /if \(own && !lanes\.some\(\(l\) => l\.enginePort && l\.enginePort === own\.port\)\)/);
});

test('dash-cli: the own record is labelled LL-Dash, and a line of only it does not say "queue"', async () => {
    const { lanesLine } = await import('../dash-cli/src/format.js');
    const now = T0 + 30_000;
    const own = { ...ownGenerating(now), shown: lt.shownRates(ownGenerating(now)) };
    assert.equal(lanesLine([own]), 'server: LL-Dash (2x RX 7900 XTX Strata) gen 66.3 t/s');
    const q = { ...queueLaneGenerating(now), shown: lt.shownRates(queueLaneGenerating(now)) };
    assert.equal(lanesLine([q, own]), 'queue: laptop-4090 (RTX 4090 Laptop llama) gen 40.2 t/s   LL-Dash (2x RX 7900 XTX Strata) gen 66.3 t/s');
});
