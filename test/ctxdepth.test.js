'use strict';
// CONTEXT AT END + THE CHART -> TABLE LINK (2026-11-24).
// 1. The t/s charts' tooltips said "context at end" = prompt_tokens + gen_tokens. prompt_tokens counts only the NEW
//    tokens a request prefilled, so a turn on a cached context read as tiny: a request with 19 new tokens + 401
//    generated on a 147,365-token cached prefix (the slot held 147,785 at the end) showed "context at end: 420 tok".
//    Now: the recorded depth (requests.depth_end), else cached + new + generated, else "--".
// 2. Kyle: "Would be nice if tooltip would also give a link to scroll down to the corresponding entry below." A
//    Chart.js tooltip cannot hold a link, so the point is the link: click (mouse) or a second tap (touch) shows its
//    row in Recent Requests; a row the table has not loaded opens its details from /api/logs/request.
// The browser functions are cut out of script.js (a classic script, no exports) and run in a sandbox with stubs; the
// server side is lib/history.js + lib/db.js on a temp bench.sqlite.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const H = require('../lib/history');
const W = require('../ui/shared/histwindow.js');

const script = fs.readFileSync(path.join(__dirname, '..', 'script.js'), 'utf8');
const T = Date.parse('2026-11-23T18:15:07Z');
// The case, synthetic apart from its numbers.
const CASE = { prompt: 19, gen: 401, start: 147365, end: 147785, id: 334637 };

/** A top-level function's source cut out of script.js; '' when it does not exist (optional). */
function sliceFn(name, { optional = false } = {}) {
    let start = script.indexOf(`\nfunction ${name}(`);
    if (start < 0) start = script.indexOf(`\nasync function ${name}(`);
    if (start < 0) { assert.ok(optional, `script.js has function ${name}`); return ''; }
    let i = script.indexOf('{', script.indexOf(')', start)), depth = 0;
    for (; i < script.length; i++) {
        if (script[i] === '{') depth++;
        else if (script[i] === '}' && --depth === 0) break;
    }
    return script.slice(start + 1, i + 1);
}
const HELPERS = ['requestDepth', 'requestTokenLines'];   // new in this change: absent from the code it fixes

/** Run `code` (sliced functions + glue ending in `return {...}`) with these globals. */
function run(code, globals) {
    return new Function(...Object.keys(globals), code)(...Object.values(globals));
}
/** A Chart stand-in that keeps the config it was built with. */
class FakeChart {
    constructor(ctx, cfg) { this.cfg = cfg; this.data = cfg.data; this.options = cfg.options; FakeChart.last = this; }
    update() {}
}
const fakeCanvas = () => ({ getContext: () => ({}) });

// ---------------------------------------------------------------- server side

test('range response: a DB point carries its depth and id (ds / de / i), a CSV point its run id (r)', () => {
    const db = [H.chartPoint(T, 'm.gguf', 45.1, 220.6, CASE.prompt, CASE.gen, { depthStart: CASE.start, depthEnd: CASE.end, dbId: CASE.id })];
    const csv = [H.chartPoint(T - 5000, 'c.gguf', 900, 30, 1200, 300, { runId: 'mvzpt1bj_dc25' })];
    const r = H.buildRangeResponse({ csvPoints: csv, dbPoints: db, from: T - 10000, to: T + 10000, max: 1500, extent: null, defaultWin: null });
    const [c, d] = r.points;
    assert.deepEqual([d.ds, d.de, d.i, d.r], [CASE.start, CASE.end, CASE.id, undefined]);
    assert.deepEqual([c.ds, c.de, c.i, c.r], [undefined, undefined, undefined, 'mvzpt1bj_dc25']);
    // nothing extra on a point that knows none of it (payload size: every pan refetches)
    const bare = H.buildRangeResponse({ csvPoints: [H.chartPoint(1, null, 1, 1, 1, 1)], dbPoints: [], from: 0, to: 2, max: 1500, extent: null, defaultWin: null });
    assert.deepEqual(Object.keys(bare.points[0]).sort(), ['g', 'gt', 'm', 'p', 'pt', 't']);
});

test('range response: depth and ids survive downsampling (only real points are kept)', () => {
    const many = Array.from({ length: 6000 }, (_, i) => H.chartPoint(i * 1000, 'm', 100 + (i % 37), 10 + (i % 11), 10, 5,
        { depthStart: 1000 + i, depthEnd: 1015 + i, dbId: i + 1 }));
    const r = H.buildRangeResponse({ csvPoints: [], dbPoints: many, from: 0, to: 6000 * 1000, max: 500, extent: null, defaultWin: null });
    assert.ok(r.downsampled && r.points.length <= 500);
    for (const p of r.points) {
        const i = p.t / 1000;
        assert.deepEqual([p.ds, p.de, p.i], [1000 + i, 1015 + i, i + 1]);
    }
});

test('the CSV index names each point by its run id', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxdepth-csv-'));
    try {
        const file = path.join(dir, 'benchmarks.csv');
        const cols = new Array(43).fill('');
        cols[0] = '2026-11-02T20:32:03.823Z'; cols[1] = 'mvzpt1bj_dc25'; cols[2] = 'm.gguf'; cols[10] = '900'; cols[11] = '30'; cols[13] = '53'; cols[28] = '61';
        fs.writeFileSync(file, 'Timestamp,run_id\n' + cols.join(',') + '\n');
        const idx = H.createCsvPointIndex(file, {
            io: { statSize: (f) => fs.statSync(f).size, readRange: (f, s, e) => fs.readFileSync(f).subarray(s, e) },
            split: (l) => l.split(','), num: (s) => (s === '' ? null : Number(s)),
        });
        const [p] = idx.refresh();
        assert.equal(p.runId, 'mvzpt1bj_dc25');
        assert.equal(p.dbId, null);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('bench.sqlite: chart rows carry id + depth; a DB row names its id; one request by id or CSV run id', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxdepth-db-'));
    const prev = process.env.BENCH_DB;
    process.env.BENCH_DB = path.join(dir, 'bench.sqlite');
    delete require.cache[require.resolve('../lib/db')];
    try {
        const db = require('../lib/db');
        const d = db.open();
        const ins = d.prepare(`INSERT INTO requests (source, csv_run_id, completed_at, model_path, prompt_tokens, gen_tokens, depth_start, depth_end)
                               VALUES (?,?,?,?,?,?,?,?)`);
        ins.run('live', 'mvzpt1bj_dc25', '2026-11-02T20:32:03Z', '/m/c.gguf', 53, 61, 0, 114);
        const id = ins.run('proxy-record', 'rec:some-battery:464', '2026-11-23T18:15:07Z', '/m/x.gguf', CASE.prompt, CASE.gen, CASE.start, CASE.end).lastInsertRowid;
        const rows = db.nonCsvPointsBetween('2026-11-23T00:00:00Z', '2026-11-24T00:00:00Z');
        assert.equal(rows.length, 1);
        assert.deepEqual([rows[0].id, rows[0].depth_start, rows[0].depth_end], [Number(id), CASE.start, CASE.end]);
        const full = db.requestsByIds([Number(id)])[0];
        const row = H.dbRowToRecentRow(full);
        assert.equal(row.dbId, Number(id));
        assert.equal(row.runId, 'rec:some-battery:464');
        assert.equal(db.requestByCsvRunId('mvzpt1bj_dc25').prompt_tokens, 53);
        assert.equal(db.requestByCsvRunId('nope'), null);
    } finally {
        if (prev == null) delete process.env.BENCH_DB; else process.env.BENCH_DB = prev;
        delete require.cache[require.resolve('../lib/db')];
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('server4.js: the range endpoint passes depth + id, COMPLETION carries depthEnd, /api/logs/request exists', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server4.js'), 'utf8');
    assert.match(server, /chartPoint\([^;]*depthStart: r\.depth_start, depthEnd: r\.depth_end, dbId: r\.id/);
    assert.match(server, /depthEnd: timing\.depthEnd \?\? null/);
    assert.match(server, /req\.url\.startsWith\('\/api\/logs\/request\?'\)/);
});

// ---------------------------------------------------------------- the History chart's tooltip, end to end

/** script.js's History chart + its window fetch, fed one /api/logs/range response. -> the tooltip callbacks. */
async function historyTooltip(rangeResponse) {
    const code = [
        'var histFetchSeq = 0, histWin = null, histExtent = null, histDefaultWin = null, historyDataPoints = [], histLoaded = null,',
        '    histBucketMs = null, histMeta = null, histPointerType = "mouse", historyRequestRows = [], historyRowIndexCache = { rows: null, index: null };',
        'const HIST_MAX_POINTS = 2000;',
        ...HELPERS.map((n) => sliceFn(n, { optional: true })),
        sliceFn('historyRowIndexFor', { optional: true }),
        sliceFn('createHistoryTpsChart'),
        sliceFn('fetchHistoryWindow'),
        'return { createHistoryTpsChart, fetchHistoryWindow, points: () => historyDataPoints };',
    ].join('\n');
    const api = run(code, {
        Chart: FakeChart, HistWindow: W, ModelName: { modelName: (m) => m }, historyHighlightPlugin: {},
        fetch: async () => ({ json: async () => rangeResponse }),
        renderHistoryChart() {}, updateHistoryChartStatus() {}, updateHistoryScrollbar() {},
    });
    const chart = api.createHistoryTpsChart(fakeCanvas());
    await api.fetchHistoryWindow();
    const cb = chart.options.plugins.tooltip.callbacks;
    return { cb, at: (i) => [{ dataIndex: i }], points: api.points() };
}
const rangeOf = (dbPoints) => H.buildRangeResponse({ csvPoints: [], dbPoints, from: T - 60000, to: T + 60000, max: 2000,
    extent: { first: T - 60000, last: T + 60000 }, defaultWin: { from: T - 60000, to: T + 60000 } });

test('History tooltip: a turn on a cached context shows the recorded depth, not new + generated', async () => {
    const pt = H.chartPoint(T, 'm.gguf', 45.1, 220.6, CASE.prompt, CASE.gen, { depthStart: CASE.start, depthEnd: CASE.end, dbId: CASE.id });
    const { cb, at } = await historyTooltip(rangeOf([pt]));
    assert.deepEqual(cb.afterBody(at(0)), ['prefilled: 19 new tok (147,365 cached)', 'generated: 401 tok', 'context at end: 147,785 tok']);
});

test('History tooltip: an older server (no ds / de) or a CSV point (no depth) says "--", never new + generated', async () => {
    const old = rangeOf([H.chartPoint(T, 'm.gguf', 45.1, 220.6, CASE.prompt, CASE.gen)]);
    for (const p of old.points) { delete p.ds; delete p.de; delete p.i; }
    const { cb, at } = await historyTooltip(old);
    assert.deepEqual(cb.afterBody(at(0)), ['prefilled: 19 tok', 'generated: 401 tok', 'context at end: --']);
});

test('History tooltip: a depth_end with no depth_start still gives the cached prefix (end - new - generated)', async () => {
    const r = rangeOf([H.chartPoint(T, 'm.gguf', 45.1, 220.6, CASE.prompt, CASE.gen, { depthEnd: CASE.end })]);
    const { cb, at } = await historyTooltip(r);
    assert.deepEqual(cb.afterBody(at(0)), ['prefilled: 19 new tok (147,365 cached)', 'generated: 401 tok', 'context at end: 147,785 tok']);
});

// ---------------------------------------------------------------- Monitor (this session) chart + the lane detail panel

function monitorTooltip(points) {
    const code = [...HELPERS.map((n) => sliceFn(n, { optional: true })), sliceFn('createTpsChart'), 'return { createTpsChart };'].join('\n');
    const api = run(code, { Chart: FakeChart });
    const chart = api.createTpsChart(fakeCanvas(), true, () => points);
    return (i) => chart.options.plugins.tooltip.callbacks.afterBody([{ dataIndex: i }]);
}

test('Monitor tooltip: a lane point (cache_n) and an LM-Dash point (depthEnd) show the true context', () => {
    const tip = monitorTooltip([
        { promptTokens: CASE.prompt, genTokens: CASE.gen, cacheTokens: CASE.start },
        { promptTokens: CASE.prompt, genTokens: CASE.gen, depthEnd: CASE.end },
        { promptTokens: CASE.prompt, genTokens: CASE.gen },
    ]);
    assert.deepEqual(tip(0), ['prefilled: 19 new tok (147,365 cached)', 'generated: 401 tok', 'context at end: 147,785 tok']);
    assert.deepEqual(tip(1), ['prefilled: 19 new tok (147,365 cached)', 'generated: 401 tok', 'context at end: 147,785 tok']);
    assert.deepEqual(tip(2), ['prefilled: 19 tok', 'generated: 401 tok', 'context at end: --']);
});

test('Monitor points keep what the tooltip needs: a lane completion its cache_n', () => {
    const code = [
        'var liveMonitorRow = null, monitorDataPoints = [], monitorRequestRows = [], isMonitorModeActive = false; const SESSION_HISTORY_CAP = 500;',
        sliceFn('handleLaneCompletion'),
        'return { handleLaneCompletion, points: () => monitorDataPoints };',
    ].join('\n');
    const api = run(code, { renderMonitorChart() {}, renderMonitorTable() {} });
    api.handleLaneCompletion({ timestamp: T, promptTokens: CASE.prompt, genTokens: CASE.gen, promptTps: 45.1, genTps: 220.6,
        detail: { lane: 'local-gpu', cacheTokens: CASE.start } });
    assert.equal(api.points()[0].cacheTokens, CASE.start);
});

test('lane request detail panel: context at end prefers the recorded depth, else cached + new + generated, else --', () => {
    const code = [...HELPERS.map((n) => sliceFn(n, { optional: true })), sliceFn('renderLaneExpandDetails'), 'return { renderLaneExpandDetails };'].join('\n');
    const api = run(code, { escapeHtml: (s) => String(s), fmtDuration: (s) => `${s}s` });
    const panel = (detail, row = {}) => {
        const det = { innerHTML: '', classList: { remove() {} } };
        api.renderLaneExpandDetails(det, { promptTokens: CASE.prompt, genTokens: CASE.gen, detail: { lane: 'local-gpu', ...detail }, ...row });
        return /context at end<\/span><span[^>]*>([^<]*)</.exec(det.innerHTML)[1];
    };
    assert.equal(panel({ cacheTokens: CASE.start }), '147,785 tokens');
    assert.equal(panel({ cacheTokens: 0, depthEnd: CASE.end }), '147,785 tokens');   // the recorded depth wins
    assert.equal(panel({}), '--');
});

// ---------------------------------------------------------------- the chart -> table link: point -> row

const rowFromDb = (id, runId, iso, prompt, gen) => ({ timestamp: iso, runId, dbId: id, promptTokens: prompt, genTokens: gen });
const rowFromCsv = (runId, iso, prompt, gen) => ({ timestamp: iso, runId, promptTokens: prompt, genTokens: gen });
const ISO = '2026-11-23T18:15:07Z';

test('point -> row: a DB point by its id, a CSV point by its run id', () => {
    const rows = [
        rowFromCsv('mvzpt1bj_dc25', '2026-11-02T20:32:03.823Z', 53, 61),
        rowFromDb(CASE.id - 1, 'rec:some-battery:463', ISO, CASE.prompt, CASE.gen),    // same second, same tokens
        rowFromDb(CASE.id, 'rec:some-battery:464', ISO, CASE.prompt, CASE.gen),
    ];
    assert.equal(W.rowIndexForPoint({ time: T, dbId: CASE.id, promptTokens: CASE.prompt, genTokens: CASE.gen }, rows), 2);
    assert.equal(W.rowIndexForPoint({ time: Date.parse('2026-11-02T20:32:03.823Z'), runId: 'mvzpt1bj_dc25', promptTokens: 53, genTokens: 61 }, rows), 0);
});

test('point -> row: an id whose row is not loaded is not matched by time + tokens to another request', () => {
    const rows = [rowFromDb(5, 'rec:b:1', ISO, CASE.prompt, CASE.gen)];
    assert.equal(W.rowIndexForPoint({ time: T, dbId: 6, promptTokens: CASE.prompt, genTokens: CASE.gen }, rows), -1);
    assert.equal(W.rowIndexForPoint({ time: T, runId: 'zzz', promptTokens: CASE.prompt, genTokens: CASE.gen }, rows), -1);
});

test('point -> row: with no ids (a server from before them) time + tokens decide, only when unique', () => {
    const rows = [
        { timestamp: ISO, runId: 'rec:b:1', promptTokens: CASE.prompt, genTokens: CASE.gen },
        { timestamp: '2026-11-23T18:15:08Z', runId: 'rec:b:2', promptTokens: 7, genTokens: 9 },
        { timestamp: '2026-11-23T18:15:08Z', runId: 'rec:b:3', promptTokens: 7, genTokens: 9 },
        { timestamp: '2026-11-23T18:16:00Z', runId: 'db:77', promptTokens: 1, genTokens: 2 },   // an old row's "db:<id>" run id
    ];
    assert.equal(W.rowIndexForPoint({ time: T, promptTokens: CASE.prompt, genTokens: CASE.gen }, rows), 0);
    assert.equal(W.rowIndexForPoint({ time: T + 1000, promptTokens: 7, genTokens: 9 }, rows), -1, 'two candidates: never guessed');
    assert.equal(W.rowIndexForPoint({ time: T + 53000, dbId: 77, promptTokens: 1, genTokens: 2 }, rows), 3);
    assert.equal(W.rowIndexForPoint(null, rows), -1);
});

test('tap rule: a mouse click jumps; touch arms on the first tap and jumps on a second tap on the same point', () => {
    const k = 'db:1';
    assert.deepEqual(W.pointTapAction(null, k, 'mouse', 1000), { action: 'jump', armed: null });
    let r = W.pointTapAction(null, k, 'touch', 1000);
    assert.equal(r.action, 'arm');
    assert.equal(W.pointTapAction(r.armed, k, 'touch', 2500).action, 'jump');
    assert.equal(W.pointTapAction(r.armed, k, 'touch', 1000 + W.DOUBLE_TAP_MS - 1).action, 'none', 'a double tap is the chart reset');
    r = W.pointTapAction(r.armed, 'db:2', 'touch', 2500);
    assert.deepEqual([r.action, r.armed.key], ['arm', 'db:2'], 'another point: that one is armed instead');
    assert.equal(W.pointTapAction(r.armed, null, 'touch', 3000).action, 'none');
    assert.equal(W.pickHint('touch', true), 'tap again to show it in the list below');
    assert.equal(W.pickHint('mouse', true), 'click the point to show it in the list below');
    assert.equal(W.pickHint('mouse', false), 'click the point for its details (not in the list below yet)');
});

/** script.js's click wiring + jump, with the table reveal and the detail modal stubbed. */
function pickHarness({ rows = [], points = [], fetchRow = null } = {}) {
    const calls = { reveal: [], expand: [], status: [], fetch: [] };
    let now = 0;
    const handlers = {};
    const canvas = { addEventListener: (type, fn) => { (handlers[type] = handlers[type] || []).push(fn); } };
    const code = [
        'var historyTpsChart = { canvas: CANVAS, getElementsAtEventForMode: (e) => (e.index != null ? [{ index: e.index }] : []) };',
        'var histPointerType = "mouse", histPickArmed = null, historyRowIndexCache = { rows: null, index: null };',
        'var HISTORY_RUNS_MORE = 15;',
        sliceFn('initHistoryPointPick'), sliceFn('historyRowIndexFor'), sliceFn('showHistoryPointInList'),
        sliceFn('openHistoryPointDetails'), sliceFn('csvRowToHistoryRow'),
        'initHistoryPointPick(historyTpsChart);',
        'return { show: showHistoryPointInList };',
    ].join('\n');
    const api = run(code, {
        CANVAS: canvas, HistWindow: W, historyDataPoints: points, historyRequestRows: rows,
        Date: class extends Date { static now() { return now; } },
        revealHistoryRow: (row) => { calls.reveal.push(row); return true; },
        expandMonitorRequestChart: (runId, m, row) => { calls.expand.push({ runId, row }); },
        updateHistoryChartStatus: (t) => { calls.status.push(t); },
        fetch: async (url) => { calls.fetch.push(url); return fetchRow ? { ok: true, json: async () => ({ row: fetchRow }) } : { ok: false, json: async () => ({}) }; },
    });
    const fire = (type, e) => (handlers[type] || []).forEach((fn) => fn(e));
    const tap = (index, pointerType, at) => { now = at; fire('pointerdown', { pointerType }); fire('click', { index }); };
    return { api, calls, tap };
}

test('chart click: touch needs a second tap on the same point; a mouse click jumps at once', () => {
    const rows = [rowFromDb(CASE.id, 'rec:b:464', ISO, CASE.prompt, CASE.gen)];
    const points = [{ time: T, dbId: CASE.id, promptTokens: CASE.prompt, genTokens: CASE.gen }];
    const h = pickHarness({ rows, points });
    h.tap(0, 'touch', 1000);
    assert.equal(h.calls.reveal.length, 0, 'the first tap only shows the tooltip');
    h.tap(0, 'touch', 2000);
    assert.equal(h.calls.reveal.length, 1);
    assert.equal(h.calls.reveal[0], rows[0], 'the point\'s own row');
    h.tap(0, 'mouse', 3000);
    assert.equal(h.calls.reveal.length, 2);
});

test('a point whose row is not loaded opens its details (fetched by id); with no id it says so, never nothing', async () => {
    const full = { timestamp: ISO, runId: 'rec:b:464', dbId: CASE.id, promptTokens: CASE.prompt, genTokens: CASE.gen, detail: { lane: null } };
    const h = pickHarness({ rows: [], fetchRow: full });
    assert.equal(await h.api.show({ time: T, dbId: CASE.id, promptTokens: CASE.prompt, genTokens: CASE.gen }), 'details');
    assert.deepEqual(h.calls.fetch, [`/api/logs/request?db=${CASE.id}`]);
    assert.equal(h.calls.expand[0].runId, 'rec:b:464');
    assert.equal(h.calls.expand[0].row.dbId, CASE.id);
    const csv = pickHarness({ rows: [], fetchRow: { ...full, runId: 'mvzpt1bj_dc25', dbId: 9 } });
    await csv.api.show({ time: T, runId: 'mvzpt1bj_dc25' });
    assert.deepEqual(csv.calls.fetch, ['/api/logs/request?run=mvzpt1bj_dc25']);
    const none = pickHarness({ rows: [] });
    assert.equal(await none.api.show({ time: T, promptTokens: 1, genTokens: 2 }), 'none');
    assert.equal(none.calls.fetch.length, 0);
    assert.match(none.calls.status[0], /not in the list below yet/);
});
