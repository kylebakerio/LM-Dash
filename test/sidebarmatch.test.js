'use strict';
// THE SIDEBAR == MONITOR == LANES LIVE (2026-10-29). Kyle: "currently seeing 0 t/s generating on the side telemetry bar
// but monitor is showing 60-80 t/s" and "I don't understand why monitor and the sidebar telemetry should have diverging
// codepaths. it seems like they should 'just match' automatically."
// The case: a queue `shell` item served Strata on a port of its own with no record proxy. The lane's
// engine (found through its process tree) said generating at 76 t/s; its tap said nothing, so lib/lanetps.js laneRates
// left `active: false`; script.js's sidebar skipped every lane with active === false, and Monitor's server cards (which
// never read `active`) showed it.
// Here: the server's rule (lib/lanetps.js shownRates / totalsOf, `active`), and the browser's real code -- the functions
// below are cut out of script.js and run against a stub DOM -- fed ONE lanes answer, must print the same numbers in the
// sidebar and in Monitor's cards, for answers from this server and from one started before the change (script.js is
// live on reload, server4.js only after a restart). dash-cli's TOKENS rows (format.js tokensView) are checked against
// the same answer.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const lt = require('../plugins/bench/lib/lanetps') /* TRANSITIONAL-BENCH */;

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const script = read('script.js'), server = read('server4.js');
const T0 = 1_760_000_000_000;

// ---- cut functions / consts out of script.js (a classic browser script, no exports) ----
function sliceFn(src, name) {
    const start = src.indexOf(`\nfunction ${name}(`);
    assert.ok(start >= 0, `script.js has function ${name}`);
    let i = src.indexOf('{', src.indexOf(')', start)), depth = 0;
    for (; i < src.length; i++) {
        if (src[i] === '{') depth++;
        else if (src[i] === '}' && --depth === 0) break;
    }
    return src.slice(start + 1, i + 1);
}
function sliceConst(src, name) {
    const start = src.indexOf(`\nconst ${name} = `);
    assert.ok(start >= 0, `script.js has const ${name}`);
    return src.slice(start + 1, src.indexOf(';\n', start) + 1);
}

// ---- a stub DOM: getElementById elements, and Monitor's box whose innerHTML builds one card per data-lane ----
function fakeEl(id) {
    const cls = new Set();
    return { id, innerText: '', textContent: '', title: '', className: '', style: {}, dataset: {}, _html: '',
        get innerHTML() { return this._html; }, set innerHTML(v) { this._html = String(v); },
        classList: { add: (c) => cls.add(c), remove: (c) => cls.delete(c), toggle: (c, on) => (on ? cls.add(c) : cls.delete(c)), contains: (c) => cls.has(c) } };
}
function fakeMonitorBox() {
    const box = fakeEl('monitor-servers');
    let cards = new Map();
    Object.defineProperty(box, 'innerHTML', {
        get() { return box._html; },
        set(v) {
            box._html = String(v);
            cards = new Map();
            for (const m of box._html.matchAll(/data-lane="([^"]*)"/g)) {
                const fields = {};
                for (const f of ['label', 'phase', 'item', 'task', 'bar', 'what', 'rate']) fields[f] = fakeEl(f);
                cards.set(m[1], { querySelector: (sel) => fields[/data-f="([^"]+)"/.exec(sel)[1]], fields });
            }
        },
    });
    box.querySelector = (sel) => cards.get(/data-lane="([^"]+)"/.exec(sel)[1]) || null;
    box.cards = () => cards;
    return box;
}

/** script.js's sidebar + Monitor code, live in a sandbox. -> { applyLanesLive, el(id), card(lane), state() } */
function browser({ monitor = true, ticks = [] } = {}) {
    const els = new Map();
    const box = fakeMonitorBox();
    els.set('monitor-servers', box);
    const document = { getElementById: (id) => { if (!els.has(id)) els.set(id, fakeEl(id)); return els.get(id); } };
    const fnNames = ['laneShown', 'lanesView', 'monitorLanes', 'laneTooltip', 'accumulateLaneAverages', 'laneRowsHtml', 'renderLaneSum',
        'clearLaneSum', 'applyLanesLive', 'renderMonitorServers', 'queueLanesBusy', 'showPrefillIdle'];
    const code = [
        'let laneSum = null, lanesDriveAverages = false, laneAvgLastAt = 0, laneChartStart = 0, monitorServersKey = "";',
        'let tpsChart = null, tpsHistory = [], tpsHistoryFull = [];',
        'const runningAverages = { prefillTokens: 0, prefillSeconds: 0, genTokens: 0, genSeconds: 0 };',
        sliceConst(script, 'LANES_POLL_MS'),   // const LANES_POLL_MS = ..., LANES_IDLE_POLL_MS = ...;
        sliceConst(script, 'LANE_SRC'),
        sliceConst(script, 'laneShortLabel'),
        ...fnNames.map((n) => sliceFn(script, n)),
        'return { applyLanesLive, queueLanesBusy, state: () => ({ laneSum, lanesDriveAverages, runningAverages }) };',
    ].join('\n');
    const window = { dispatchEvent() {}, __lanesLive: null };
    const sandbox = {
        document, window, Event: class { constructor(t) { this.type = t; } }, CSS: { escape: (s) => s },
        TV: { labelHtml: (s) => s }, OMNI_LANE_COLORS: ['#0f0'], escapeHtml: (s) => String(s),
        isMonitorModeActive: monitor, sessionTickSamples: ticks.map((lanes, i) => ({ t: T0 + i, lanes })),
        lastKnownServerState: 'stopped', externalWasActive: false,
        renderQueueBadge() {}, resetTpsHistory() {}, updateAverageUI() {}, newPrefillReadings: () => [], refreshExpandedChartLive() {}, drawTpsChart() {},
    };
    const api = new Function(...Object.keys(sandbox), code)(...Object.values(sandbox));
    const card = (lane) => { const c = box.cards().get(lane); return c ? c.fields : null; };
    return { ...api, window, el: (id) => document.getElementById(id), card, box };
}
const num = (text) => (/^-?[\d.]+/.test(String(text)) ? parseFloat(text) : null);

// ---- lanes answers: this server's (lanetps end to end), and one from a server started before 2026-10-29 ----
function newServerAnswer(rawLanes, now) { return { at: now, ...lt.combine(rawLanes) }; }
function oldServerAnswer(rawLanes, now) {
    // what combine() returned before: no `shown`, no `totals`, and `active` straight from the tap meter
    const lanes = rawLanes.map((l) => { const c = { ...l }; delete c.shown; return c; });
    return { at: now, combined: lanes.length >= 2, gen: 0, prefill: 0, lanes };
}
// The shell item's lane: a tap with no frames at all (no proxy) and a fresh Strata /metrics sample.
function shellLane(now, tokS = 76.3) {
    const meter = lt.createLaneMeter().rates(now);
    const smp = lt.parseStrataLive({ engine: { context: 262144 }, live: { state: 'generating', tok_s: tokS, generated: 812, prompt_tokens: 30000 } }, now - 300);
    return { lane: 'local-gpu', label: '2x RX 7900 XTX Strata', gpu: '2x RX 7900 XTX', engine: 'Strata', item: 'shell-item-1', connected: false,
        ...lt.laneRates(meter, smp, now) };
}

test('laneRates: a lane whose tap is silent but whose engine is generating is active (the 10-29 case)', () => {
    const now = T0 + 60_000;
    const l = shellLane(now);
    assert.deepEqual([l.phase, l.gen, l.genSrc, l.active], ['gen', 76.3, 'metrics', true]);
    // the meter alone said inactive -- that was the whole bug
    assert.equal(lt.createLaneMeter().rates(now).active, false);
    // llama's first tick of a request (is_processing, no rate yet) with a silent tap: busy, not idle
    const b = lt.laneRates(lt.createLaneMeter().rates(now), { at: now, src: 'slots', phase: 'busy', gen: null, prefill: null }, now);
    assert.deepEqual([b.phase, b.active], ['busy', true]);
    // idle engine + silent tap: idle and inactive
    const i = lt.laneRates(lt.createLaneMeter().rates(now), { at: now, src: 'metrics', phase: 'idle', gen: 0, prefill: null }, now);
    assert.deepEqual([i.phase, i.active], ['idle', false]);
});

test('laneRates: `active` is exactly "phase is not idle", over every tap state x engine sample', () => {
    const now = T0 + 100_000;
    const tapStates = {
        silent: () => lt.createLaneMeter(),
        prefilling: () => { const m = lt.createLaneMeter(); m.feed({ type: 'request', id: 1, t: (now - 2000) / 1000 }, now - 2000); return m; },
        generating: () => {
            const m = lt.createLaneMeter(); m.feed({ type: 'request', id: 1, t: (now - 5000) / 1000 }, now - 5000);
            for (let k = 0; k < 20; k++) m.feed({ type: 'delta', id: 1, content: 'x'.repeat(30) }, now - 2000 + k * 100);
            return m;
        },
        betweenTurns: () => {
            const m = lt.createLaneMeter(); m.feed({ type: 'request', id: 1, t: (now - 4000) / 1000 }, now - 4000);
            m.feed({ type: 'end', id: 1, t: (now - 1000) / 1000, timings: { prompt_n: 4000, prompt_per_second: 900, predicted_n: 100, predicted_per_second: 40 } }, now - 1000);
            return m;
        },
    };
    const samples = [null,
        { at: now - 200, src: 'metrics', phase: 'gen', gen: 50, prefill: null },
        { at: now - 200, src: 'slots', phase: 'prefill', gen: 0, prefill: 420 },
        { at: now - 200, src: 'metrics', phase: 'prefill', gen: 0, prefill: null },
        { at: now - 200, src: 'slots', phase: 'busy', gen: null, prefill: null },
        { at: now - 200, src: 'metrics', phase: 'idle', gen: 0, prefill: null },
        { at: now - 9000, src: 'metrics', phase: 'gen', gen: 50, prefill: null }];   // stale
    for (const [name, mk] of Object.entries(tapStates)) for (const smp of samples) {
        const r = lt.laneRates(mk().rates(now), smp, now);
        assert.equal(r.active, r.phase !== 'idle', `${name} x ${smp ? smp.phase : 'none'}: active ${r.active}, phase ${r.phase}`);
    }
});

test('totals are the sum of the shown values, to the decimal; busy = any lane not idle', () => {
    const lanes = [
        { lane: 'a', label: 'A', phase: 'gen', gen: 51.24, prefill: 1098.2 },          // generating; its prefill is the last read's (sticky)
        { lane: 'b', label: 'B', phase: 'prefill', gen: 0, prefill: 410.44 },          // reading a prompt now
        { lane: 'c', label: 'C', phase: 'prefill', gen: 0, prefill: 0 },               // reading, no rate yet
        { lane: 'd', label: 'D', phase: 'busy', gen: 0, prefill: 367.5 },              // between turns
        { lane: 'e', label: 'E', phase: 'idle', gen: 0, prefill: 0 },
        { lane: 'f', label: 'F', phase: 'gen', gen: 24.04, prefill: 0 },
    ];
    const c = lt.combine(lanes);
    assert.deepEqual(c.lanes.map((l) => l.shown), [
        { gen: 51.2, prefill: null }, { gen: 0, prefill: 410.4 }, { gen: 0, prefill: null },
        { gen: 0, prefill: null }, { gen: 0, prefill: null }, { gen: 24, prefill: null }]);
    assert.deepEqual(c.totals, { busy: true, servers: 6, gen: 75.2, prefill: 410.4, prefilling: 1 });
    // the old fields are untouched for any reader of them
    assert.deepEqual([c.gen, c.prefill, c.combined], [75.3, 1876.1, true]);
    assert.deepEqual(lt.totalsOf([{ phase: 'idle', gen: 0, prefill: 900 }]), { busy: false, servers: 1, gen: 0, prefill: null, prefilling: 0 });
    assert.deepEqual(lt.totalsOf([]), { busy: false, servers: 0, gen: 0, prefill: null, prefilling: 0 });
    // the telemetry tick's totals (over server4.js lanesForMonitor's projection, which carries `shown`) are the same
    const projected = c.lanes.map((l) => ({ lane: l.lane, label: l.label, phase: l.phase, gen: l.gen || 0, prefill: l.prefill || 0, shown: l.shown }));
    assert.deepEqual(lt.totalsOf(projected), c.totals);
    // random lanes: always the exact sum of what the cards show
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    for (let k = 0; k < 300; k++) {
        const ls = Array.from({ length: 1 + Math.floor(rnd() * 4) }, (_, i) => ({ lane: `l${i}`, label: `L${i}`,
            phase: ['gen', 'prefill', 'busy', 'idle'][Math.floor(rnd() * 4)], gen: Math.round(rnd() * 9000) / 100, prefill: Math.round(rnd() * 90000) / 100 }));
        const t = lt.combine(ls);
        const r1 = (x) => Math.round(x * 10) / 10;
        assert.equal(t.totals.gen, r1(t.lanes.reduce((a, l) => a + l.shown.gen, 0)));
        const pre = t.lanes.filter((l) => l.shown.prefill != null);
        assert.equal(t.totals.prefill, pre.length ? r1(pre.reduce((a, l) => a + l.shown.prefill, 0)) : null);
        assert.equal(t.totals.busy, ls.some((l) => l.phase !== 'idle'));
    }
});

test('browser, 10-29 case: a shell item lane generating at 76.3 t/s shows in the sidebar AND in its Monitor card (both servers)', () => {
    const now = T0 + 60_000;
    for (const [which, answer] of [['this server', newServerAnswer([shellLane(now)], now)], ['a pre-10-29 server', oldServerAnswer([{ ...shellLane(now), active: false }], now)]]) {
        const b = browser({ ticks: [[{ lane: 'local-gpu', runner: 'shell', task: null, index: null, total: null }]] });
        b.applyLanesLive(answer);
        assert.equal(b.el('metric-gen').innerText, '76.3 t/s', `${which}: sidebar gen`);
        assert.equal(b.el('metric-prefill').innerText, '-', `${which}: nothing is being read`);
        assert.equal(b.el('current-tps').innerText, '76.3');
        assert.equal(b.card('local-gpu').rate.textContent, '76.3 t/s', `${which}: Monitor card`);
        assert.equal(b.card('local-gpu').phase.textContent, 'generating');
        assert.ok(b.state().laneSum, `${which}: the lanes hold the sidebar's cards`);
        assert.equal(b.state().lanesDriveAverages, true);
        assert.equal(b.queueLanesBusy().length, 1, `${which}: the 'stopped' branch sees a busy queue lane (it zeroed the cards before)`);
    }
});

test('browser: several lanes (Strata, llama, laptop between turns, idle) -- sidebar = sum of the Monitor cards, rows = cards', () => {
    const now = T0 + 200_000;
    // XTX Strata, tap + /metrics: generating
    const mx = lt.createLaneMeter();
    mx.feed({ type: 'request', id: 1, t: (now - 9000) / 1000 }, now - 9000);
    for (let k = 0; k < 30; k++) mx.feed({ type: 'delta', id: 1, content: 'y'.repeat(20) }, now - 3000 + k * 100);
    const xtx = { lane: 'local-xtx', label: 'RX 7900 XTX Strata', ...lt.laneRates(mx.rates(now), { at: now - 400, src: 'metrics', phase: 'gen', gen: 51.24, prefill: null }, now) };
    // 3060 llama, tap + /slots: reading a prompt at 410.4 t/s
    const m3 = lt.createLaneMeter();
    m3.feed({ type: 'request', id: 7, t: (now - 2500) / 1000 }, now - 2500);
    const r3060 = { lane: 'local-rocm1', label: 'RX 7900 XTX #2 llama', ...lt.laneRates(m3.rates(now), lt.slotsSample({ prefill: { instTps: 410.44, nTokens: 6144, progress: null, total: null }, gen: null, ctx: { busy: true, used: 9000, limit: 65536 } }, now - 300), now) };
    // laptop 4090 (remote, via its forwarded ports): between turns -- tap saw an end 1 s ago, engine idle
    const ml = lt.createLaneMeter();
    ml.feed({ type: 'request', id: 3, t: (now - 6000) / 1000 }, now - 6000);
    ml.feed({ type: 'end', id: 3, t: (now - 1000) / 1000, timings: { prompt_n: 12000, prompt_per_second: 2100, predicted_n: 300, predicted_per_second: 90 } }, now - 1000);
    const laptop = { lane: 'laptop-4090', label: 'RTX 4090 Laptop llama', ...lt.laneRates(ml.rates(now), { at: now - 200, src: 'slots', phase: 'idle', gen: 0, prefill: null }, now) };
    // an idle lane: nothing in flight
    const idle = { lane: 'local-3060', label: 'RTX 3060 llama', ...lt.laneRates(lt.createLaneMeter().rates(now), null, now) };
    const raw = [idle, laptop, r3060, xtx];
    assert.deepEqual(raw.map((l) => l.phase), ['idle', 'busy', 'prefill', 'gen']);
    for (const [which, answer] of [['this server', newServerAnswer(raw, now)], ['a pre-10-29 server', oldServerAnswer(raw, now)]]) {
        const b = browser({ ticks: [raw.map((l, i) => ({ lane: l.lane, task: `t${i}`, index: i + 1, total: 22 }))] });
        b.applyLanesLive(answer);
        const cards = raw.map((l) => b.card(l.lane));
        const cardGen = cards.reduce((a, c) => a + (c.phase.textContent === 'generating' ? num(c.rate.textContent) : 0), 0);
        const cardPre = cards.reduce((a, c) => a + (c.phase.textContent === 'reading prompt' ? num(c.rate.textContent) || 0 : 0), 0);
        assert.equal(num(b.el('metric-gen').innerText), Math.round(cardGen * 10) / 10, `${which}: gen = sum of the cards`);
        assert.equal(b.el('metric-gen').innerText, '51.2 t/s');
        assert.equal(b.card('local-xtx').rate.textContent, '51.2 t/s');
        assert.equal(b.el('metric-prefill').innerText, '410.4 t/s', `${which}: prefill = the one lane reading`);
        assert.equal(Math.round(num(b.el('metric-prefill').innerText)), cardPre);
        assert.equal(b.card('laptop-4090').phase.textContent, 'tool / between turns');
        assert.equal(b.card('laptop-4090').rate.textContent, '', 'no rate on a card between turns');
        assert.equal(b.card('local-3060').phase.textContent, 'idle');
        // the sidebar's rows are the cards' numbers, lane by lane
        const rows = (id) => [...b.el(id).innerHTML.matchAll(/<span class="shrink-0 text-gray-400">([^<]*)<\/span>/g)].map((m) => m[1]);
        assert.deepEqual(rows('metric-gen-lanes'), ['0', '0', '0', '51'], `${which}: gen rows`);
        assert.deepEqual(rows('metric-prefill-lanes'), ['-', '-', '410', '-'], `${which}: prefill rows ('-' unless reading now)`);
        // the card's task count comes from the telemetry tick, not the lane record's prompt `total`
        assert.match(b.card('local-xtx').task.textContent, /\(4 of 22\)$/);
        assert.equal(b.el('metric-gen-tokens').innerText, '4 lanes');
    }
});

test('browser: an edge frame moves the sidebar and the cards together; an all-idle answer hands the cards back', () => {
    const now = T0 + 300_000;
    const b = browser();
    const gen = newServerAnswer([shellLane(now, 60)], now);
    b.applyLanesLive(gen);
    assert.equal(b.el('metric-gen').innerText, '60.0 t/s');
    // the server's edge push (lanesEdge): the request ended, the engine went idle with the tap silent
    const done = { ...newServerAnswer([{ ...shellLane(now), ...lt.laneRates(lt.createLaneMeter().rates(now + 500), { at: now + 450, src: 'metrics', phase: 'idle', gen: 0, prefill: null }, now + 500) }], now + 500), edge: true };
    b.applyLanesLive(done);
    assert.equal(b.card('local-gpu').phase.textContent, 'idle');
    assert.equal(b.state().laneSum, null, 'not busy any more: the single-server path takes the cards back, on the edge itself');
    // busy again, on an edge: numbers move at once (the chart series waits for the next plain tick)
    b.applyLanesLive({ ...gen, edge: true });
    assert.equal(b.el('metric-gen').innerText, '60.0 t/s');
    assert.equal(b.card('local-gpu').rate.textContent, '60.0 t/s');
});

test('dash-cli TOKENS rows read the same totals as the web sidebar (format.js tokensView)', async () => {
    const { tokensView } = await import('../dash-cli/src/format.js');
    const now = T0 + 60_000;
    const answer = newServerAnswer([shellLane(now)], now);
    const live = { promptTps: 300, genTps: 12, genInst: 11, ctxUsed: 0, ctxTotal: 0, active: false };
    assert.deepEqual(tokensView({ totals: answer.totals, live }), { pre: null, gen: 76.3, genInst: null, lanes: 1 });
    const b = browser();
    b.applyLanesLive(answer);
    assert.equal(`${tokensView({ totals: answer.totals, live }).gen.toFixed(1)} t/s`, b.el('metric-gen').innerText);
    // nothing busy, or a server without totals: the single-server lines, as before
    assert.deepEqual(tokensView({ totals: lt.totalsOf([]), live }), { pre: 300, gen: 12, genInst: 11, lanes: 0 });
    assert.deepEqual(tokensView({ totals: null, live }), { pre: 300, gen: 12, genInst: 11, lanes: 0 });
});

test('source: one rule, read everywhere -- no view re-judges a lane', () => {
    // the browser filters nothing on the tap-only `active` flag any more
    assert.ok(!/\bl\.active\b/.test(script), 'script.js still judges lanes by the tap-only `active` flag');
    // the sidebar prints lanesView (the server's totals); the cards print laneShown; both from the lanes answer
    assert.match(sliceFn(script, 'renderLaneSum'), /const v = lanesView\(j\);/);
    assert.match(sliceFn(script, 'renderMonitorServers'), /const shown = laneShown\(l\);/);
    assert.match(sliceFn(script, 'applyLanesLive'), /if \(isMonitorModeActive\) renderMonitorServers\(monitorLanes\(j\)\);/);
    assert.ok(!/if \(j && j\.edge\) return;/.test(sliceFn(script, 'applyLanesLive')), 'an edge must not skip the sidebar');
    assert.match(sliceFn(script, 'recordSessionTick'), /if \(!lanesAnswerFresh\(\)\) renderMonitorServers\(lanes\);/);
    // the server: shown + totals on the lanes answer, its projection for the telemetry tick, and the tick itself
    assert.match(server, /return \{ combined: false, at: now, lanes: \[\], totals: laneTps\.totalsOf\(\[\]\) \};/);
    assert.match(server, /shown: l\.shown \|\| laneTps\.shownRates\(l\),/);
    assert.match(server, /lastServerTelemetry = \{ t: Date\.now\(\), stats, lanes, totals: laneTps\.totalsOf\(lanes\),/);
    assert.match(read('plugins/bench/lib/lanetps.js') /* TRANSITIONAL-BENCH */, /return \{ combined: list\.length >= 2, gen, prefill, genText: text\('gen'\), prefillText: text\('prefill'\), lanes: list, totals: totalsOf\(list\) \};/);
});

test('source: with no lane busy, the sidebar and Monitor\'s Live Request card are written by the same handlers (managed / :8080 server)', () => {
    const pre = sliceFn(script, 'handlePrefillProgress'), gen = sliceFn(script, 'handleGenProgress');
    assert.match(pre, /updateLiveRequestCard\('prefill', \{ progress, tps, nTokens \}\);/);
    assert.match(pre, /if \(!isNaN\(tps\) && !laneSum\) \{\s*document\.getElementById\('metric-prefill'\)\.innerText = `\$\{tps\.toFixed\(1\)\} t\/s`;/);
    assert.match(gen, /updateLiveRequestCard\('gen', \{ tps: instTps, nDecoded \}\);/);
    assert.match(gen, /if \(!isNaN\(instTps\) && !laneSum\) \{\s*document\.getElementById\('metric-gen'\)\.innerText = `\$\{instTps\.toFixed\(1\)\} t\/s`;/);
    // Monitor shows that card exactly while it has no server cards
    assert.match(sliceFn(script, 'renderMonitorServers'), /if \(legacy\) legacy\.classList\.toggle\('hidden', list\.length > 0\);/);
    // this page's own chat counts its own tokens for the sidebar -- but not while queue lanes hold it
    const sp = script.slice(script.indexOf('let tpsLoop = setInterval('), script.indexOf('}, 1000);', script.indexOf('let tpsLoop = setInterval(')));
    assert.match(sp, /if \(!laneSum\) \{\s*document\.getElementById\('current-tps'\)\.innerText = tps\.toFixed\(1\);\s*document\.getElementById\('metric-gen'\)\.innerText/);
});
