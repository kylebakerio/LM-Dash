'use strict';
// ONE ROWS SETTING FOR THE WHOLE PAGE (2026-12-01). Kyle: "all charts on the page should always follow the same setting." The Solve map, Speed x
// quality (frontier, ladder and its table), Prefill vs context, Cost per solve (every panel) and the summary boards show the same rows from the
// first draw, and any card's Rows switch changes all of them. The page is drawn for real here (linkedom, a Chart that only records what it is
// given), from a catalog lib/models.js built. ui/models/charts.js loadRows / saveRows / firstRows, ui/models/index.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseHTML } = require('linkedom');
const A = require('../lib/annotations');
const C = require('../lib/codebench');
const M = require('../lib/models');

let uiDir = null;
async function ui(rel, fresh = '') {
    if (!uiDir) {
        uiDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-onerows-'));
        require('./uicopy')(path.join(uiDir, 'ui'), { recursive: true, filter: (s) => !/\.bak/.test(s) });
        fs.writeFileSync(path.join(uiDir, 'package.json'), JSON.stringify({ type: 'module' }));
        if (globalThis.window === undefined) globalThis.window = { addEventListener() {} };
    }
    return import(`file://${path.join(uiDir, 'ui', rel)}${fresh}`);
}
test.after(() => { if (uiDir) fs.rmSync(uiDir, { recursive: true, force: true }); });
const storage = (o = {}) => { const m = new Map(Object.entries(o)); return { m, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };

test('one key, models_rows: what a viewer saved under the old two becomes one value; none saved -> every config, and nothing is written', async () => {
    const { loadRows, saveRows, ROWS_KEY } = await ui('models/charts.js');
    assert.equal(ROWS_KEY, 'models_rows');
    const after = (o) => { const s = storage(o), v = loadRows(s); return [v, s.m.get('models_rows') ?? null, s.m.has('models_chart_rows') || s.m.has('models_map_rows') || s.m.has('models_prefill_mode')]; };
    for (const [saved, want, written] of [
        [{}, 'all', null],
        [{ models_rows: 'combined' }, 'combined', 'combined'], [{ models_rows: 'top' }, 'top', 'top'], [{ models_rows: 'all' }, 'all', 'all'], [{ models_rows: 'junk' }, 'all', null],
        // the switch used since the map had its own rows (2026-12-01): both keys hold that click
        [{ models_chart_rows: 'combined', models_map_rows: 'combined' }, 'combined', 'combined'], [{ models_chart_rows: 'all', models_map_rows: 'top' }, 'top', 'top'],
        // used only before: "best config per model" and "all configs" were choices, "combined" was the default then
        [{ models_chart_rows: 'top' }, 'top', 'top'], [{ models_chart_rows: 'all' }, 'all', 'all'], [{ models_chart_rows: 'combined' }, 'all', null],
        // a task page's "best per model" button was saved as it stood
        [{ models_chart_rows: 'best' }, 'top', 'top'], [{ models_chart_rows: 'best', models_map_rows: 'best' }, 'top', 'top'],
        [{ models_rows: 'top', models_chart_rows: 'all', models_map_rows: 'all', models_prefill_mode: 'config' }, 'top', 'top'],
        // the prefill chart's own switch is gone: it decides nothing
        [{ models_prefill_mode: 'model' }, 'all', null],
    ]) assert.deepEqual(after(saved), [want, written, false], JSON.stringify(saved));
    const s = storage({ models_chart_rows: 'top' }); loadRows(s); assert.equal(loadRows(s), 'top', 'the second load reads the one key');
    saveRows(s, 'combined'); assert.equal(loadRows(s), 'combined'); saveRows(s, 'junk'); assert.equal(loadRows(s), 'combined');
    const broken = { getItem() { throw new Error('x'); }, setItem() { throw new Error('x'); }, removeItem() { throw new Error('x'); } };
    assert.equal(loadRows(broken), 'all'); assert.equal(loadRows(null), 'all'); saveRows(broken, 'all'); saveRows(null, 'all');
});

test('a long list draws its first 40 and says so; up to 150 (one row per model) it is drawn whole', async () => {
    const { firstRows, shownText, ROWS_FULL, ROWS_FIRST } = await ui('models/charts.js');
    assert.deepEqual([ROWS_FULL, ROWS_FIRST], [150, 40]);
    assert.deepEqual([firstRows(0), firstRows(128), firstRows(150), firstRows(151), firstRows(301), firstRows(301, true)], [0, 128, 150, 40, 40, 301]);
    const say = (o) => shownText({ shown: 40, placed: 301, total: 376, noun: 'configs', how: 'cheapest first', ...o }).replace(/<[^>]*>/g, '');
    assert.match(say({}), /40 of 301 configs, cheapest first/); assert.match(say({}), /show all 301/);
    assert.match(say({ shown: 301, all: true }), /all 301 configs/); assert.match(say({ shown: 301, all: true }), /show the first 40/);
    assert.match(say({ missing: ['A <b>', 'B'], why: 'no measured solve time' }), /2 not drawn: no measured solve time/);
    assert.match(shownText({ shown: 1, placed: 1, total: 2, noun: 'models', missing: ['A <b>'], why: 'w' }), /A &lt;b&gt;/, 'escaped');
    assert.match(say({ gold: 3 }), /3 highlighted below/); assert.doesNotMatch(say({}), /highlighted/);
    assert.equal(shownText({ shown: 5, placed: 5, total: 5, noun: 'models' }), '', 'nothing left out: nothing said');
    assert.equal(say({ shown: 128, placed: 128, total: 128, noun: 'models' }), '');
    assert.match(say({ shown: 128, placed: 128, total: 141, noun: 'models', missing: ['x'], why: 'no measured solve time' }), /128 of 141 models drawn/);
});

// ---- the page, drawn
/** a catalog: `models` models with `configs` quality configs each (they differ by row variant), solved to different degrees; times, tokens, prefill curves */
function makeCatalog(t, models, configs, tasks = 8) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'onerows-'));
    for (const d of ['tasks', 'annotations', 'session-store']) fs.mkdirSync(path.join(root, d), { recursive: true });
    const T0 = Date.parse('2026-12-01T08:00:00Z');
    for (let m = 0; m < models; m++) for (let c = 0; c < configs; c++) {
        const Q = `/m/Model${String.fromCharCode(65 + m)}-27B-UD-Q4_K_XL.gguf`, dir = `b-${m}-${c}`;
        fs.mkdirSync(path.join(root, 'results', dir), { recursive: true });
        for (let k = 0; k < tasks; k++) {
            const pass = (k * 7 + m * 3 + c * 5) % 10 < 8 - m + c;
            fs.writeFileSync(path.join(root, 'results', dir, `t${k}.json`), JSON.stringify({ task: `t${k}`, runner: 'opencode', model: `llama-local/model${m}`, status: pass ? 'pass' : 'fail', cap_used: 7200 + c * 3600,
                server: { model_path: Q, build_info: 'b10499-6d0549831', n_ctx: 131072, launch_command: `/b/llama-server -m ${Q} -c 131072 --jinja` },
                manifest: { runner: 'opencode', model: `llama-local/model${m}`, prompt_level: 'L2', harness_mode: 'agentic', timeout_s: 7200 + c * 3600, started_at: new Date(T0 + (m * 10 + c) * 3600e3 + k * 1000).toISOString() },
                run: { wall_s: 100 + 40 * m + 25 * c + k * 20, tokens_out: 1000 + 300 * m + 100 * c + k, tool_calls: 5, exit_code: 0 }, score: { solved: pass, assertions: { passed: pass ? 1 : 0, failed: pass ? 0 : 1, total: 1 } } }));
        }
    }
    const had = process.env.CODEBENCH_ANNOTATIONS_DIR; process.env.CODEBENCH_ANNOTATIONS_DIR = path.join(root, 'annotations'); A._resetForTests();
    try {
        M.configure({ paths: { csv: path.join(root, 'none.csv'), bestConfigs: path.join(root, 'none.md'), benchLog: path.join(root, 'none.log'), sweepState: path.join(root, 'none.json'), codebenchRoot: root, dashboardConfig: path.join(root, 'none.json') } });
        C.listRuns(root);
        const cat = JSON.parse(JSON.stringify(M.listModels()));
        cat.models.forEach((m, i) => {
            m.provider = 'local'; m.diskBytes = (10 + i) * 1e9;
            const pts = [1000, 8000, 32000].map((b, k) => ({ bucket: b, median: 500 - 50 * k - i, n: 30, min: 1, max: 2 }));
            m.speed = { ...(m.speed || {}), curve: { primary: 'c0', fromRequests: pts, fromBench: [], byConfig: [0, 1, 2].map((k) => ({ id: `c${k}`, label: `launch ${k}`, n: k === 2 ? 5 : 90, points: pts })) } };
            m.speedConfigs = [0, 1].map((k) => ({ id: `s${k}`, ctx: 131072, at32k: { prefillTps: 900 + k, genTps: 40 + k, n: 9, source: 'requests', ctx: 32000 } }));
        });
        return cat;
    } finally { if (had === undefined) delete process.env.CODEBENCH_ANNOTATIONS_DIR; else process.env.CODEBENCH_ANNOTATIONS_DIR = had; A._resetForTests(); M.configure({}); fs.rmSync(root, { recursive: true, force: true }); }
}
let pageN = 0;
/** open the Results page's overview on that catalog, with what the viewer had saved */
async function openPage(t, catalog, saved = {}, opts = {}) {
    const keysOf = ['document', 'window', 'localStorage', 'location', 'history', 'fetch', 'Path2D', 'ResizeObserver', 'requestAnimationFrame', 'cancelAnimationFrame', 'CustomEvent', 'Chart', 'getComputedStyle', 'setTimeout', 'setInterval'];
    const had = Object.fromEntries(keysOf.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
    t.after(() => { for (const k of keysOf) { if (had[k]) Object.defineProperty(globalThis, k, had[k]); else delete globalThis[k]; } });
    const { document, HTMLElement, Event } = parseHTML('<!doctype html><html><head></head><body><button id="tab-models"></button><div id="models-view"><div id="models-app"></div></div></body></html>');
    const set = (k, v) => Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
    const st = storage(saved), charts = new Map();
    const ctx = new Proxy({}, { get: (o, k) => (k in o ? o[k] : k === 'measureText' ? (s) => ({ width: String(s).length * 6 }) : k === 'createLinearGradient' ? () => ({ addColorStop() {} }) : () => {}), set: (o, k, v) => { o[k] = v; return true; } });
    class Chart {
        constructor(c, config) { this.canvas = c.canvas; this.config = config; this.data = config.data; this.options = config.options; this.ctx = ctx; charts.set(this.canvas.id, this); this.scales = {}; this.chartArea = { left: 0, right: 100, top: 0, bottom: 100 }; }
        destroy() { if (charts.get(this.canvas.id) === this) charts.delete(this.canvas.id); } update() {} draw() {} getDatasetMeta() { return { data: [] }; } getSortedVisibleDatasetMetas() { return []; } getElementsAtEventForMode() { return []; } isDatasetVisible() { return true; }
        static getChart(cv) { return charts.get(cv.id || cv) || null; }
    }
    const proto = Object.getPrototypeOf(document.createElement('canvas'));
    proto.getContext = function () { return new Proxy(ctx, { get: (o, k) => (k === 'canvas' ? this : ctx[k]), set: () => true }); };
    for (const p of ['offsetHeight', 'offsetWidth']) if (!(p in HTMLElement.prototype)) Object.defineProperty(HTMLElement.prototype, p, { value: 0, configurable: true });
    for (const p of ['clientWidth', 'clientHeight']) Object.defineProperty(HTMLElement.prototype, p, { configurable: true, get() { return 1200; } });
    const far = (el) => opts.far && el.tagName === 'SECTION' && !/Solve map/.test((el.querySelector('h3') || {}).textContent || '');
    HTMLElement.prototype.getBoundingClientRect = function () { const top = far(this) ? 9000 : 0; return { left: 0, top, right: 0, bottom: top, width: 0, height: 0 }; };
    const later = (f) => (cb, ms, ...a) => { const h = f(cb, ms, ...a); if (ms >= 1000 && h && h.unref) h.unref(); return h; };   // the page's polls do not keep the test alive
    set('setTimeout', later(setTimeout)); set('setInterval', later(setInterval));
    set('document', document); set('window', { Chart, devicePixelRatio: 1, addEventListener() {}, dispatchEvent() {}, scrollBy() {}, scrollTo() {}, innerWidth: 1400, innerHeight: 900, PUBLIC_SITE: !!opts.publicSite, localStorage: st });
    set('Chart', Chart); set('localStorage', st); set('location', { hash: '#results/solve-map', pathname: '/', search: '' }); set('history', { state: null, pushState() {}, replaceState() {}, back() {} });
    set('requestAnimationFrame', (f) => setTimeout(f, 0)); set('cancelAnimationFrame', (h) => clearTimeout(h)); set('Path2D', class { rect() {} roundRect() {} }); set('ResizeObserver', undefined); set('getComputedStyle', () => ({ getPropertyValue: () => '' }));
    set('fetch', async (u) => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => (/running/.test(u) ? { running: [] } : catalog), text: async () => '' }));
    await ui('models/index.js', `?p=${++pageN}`);
    for (let i = 0; i < 200 && !document.querySelector('#mv-board table'); i++) await new Promise((r) => setTimeout(r, 10));
    const n = (id) => { const c = charts.get(id); return !c ? null : c.data.datasets.length === 1 && id !== 'mv-chart-frontier' && id !== 'mv-chart-prefill' ? c.data.datasets[0].data.length : c.data.datasets.length; };
    const click = (sel) => { const b = document.querySelector(sel); assert.ok(b, sel); b.dispatchEvent(new Event('click', { bubbles: true })); };
    const card = (title) => [...document.querySelectorAll('#mv-overview section.card')].find((s) => (s.querySelector('h3') || {}).textContent.trim() === title);
    /** what every chart shows now, each panel brought on show in turn */
    const shown = () => {
        const at = {};
        at.map = Math.round((parseFloat(document.querySelector('#mv-grid-box').style.height) - 44) / 22);
        click('[data-frontier-view="frontier"]'); at.frontier = n('mv-chart-frontier');
        click('[data-frontier-view="ladder"]'); at.ladder = n('mv-chart-ladder'); at.ladderTable = document.querySelectorAll('[data-ladder-key]').length;
        for (const v of ['tok', 'wall', 'gb']) { click(`[data-cost-view="${v}"]`); at[v] = n(`mv-cost-${v}`); if (v === 'gb') at.gbt = n('mv-cost-gbt'); }
        at.prefill = n('mv-chart-prefill');
        at.board = Number((/top 5 of (\d+)/.exec(document.querySelector('#mv-board').textContent) || [])[1]);
        return at;
    };
    return { document, Event, charts, st, n, click, card, shown, on: () => [...new Set([...document.querySelectorAll('[data-chart-rows].is-on')].map((b) => b.dataset.chartRows))] };
}
const CARDS = ['Solve map', 'Speed × quality', 'Prefill vs context', 'Cost per solve', 'Leaderboards'];
const ALL = (n, lines) => ({ map: n, frontier: n, ladder: n, ladderTable: n, tok: n, wall: n, gb: n, gbt: n, prefill: lines, board: n });

test('every chart shows the same rows from the first draw, whatever was saved, and any card\'s switch changes them all', async (t) => {
    const cat = makeCatalog(t, 6, 2);
    const want = { combined: ALL(6, 6), top: ALL(6, 6), all: ALL(12, 12) };   // 6 models x 2 configs; prefill: 2 launch configs of 20+ requests each
    for (const [saved, how] of [[{}, 'all'], [{ models_chart_rows: 'combined' }, 'all'], [{ models_chart_rows: 'top' }, 'top'], [{ models_rows: 'combined' }, 'combined'], [{ models_prefill_mode: 'model', models_chart_rows: 'all' }, 'all']]) {
        const p = await openPage(t, cat, saved);
        assert.deepEqual([p.shown(), p.on()], [want[how], [how]], JSON.stringify(saved));
    }
    const p = await openPage(t, cat, { models_chart_rows: 'all' });
    for (const [title, v] of [['Cost per solve', 'combined'], ['Solve map', 'top'], ['Speed × quality', 'all'], ['Prefill vs context', 'top'], ['Leaderboards', 'combined'], ['Solve map', 'all']]) {
        const b = p.card(title) && p.card(title).querySelector(`[data-chart-rows="${v}"]`); assert.ok(b, `${title} has the switch`);
        b.dispatchEvent(new p.Event('click', { bubbles: true }));
        assert.deepEqual([p.shown(), p.on()], [want[v], [v]], `${title} -> ${v}`);
        assert.deepEqual([...p.st.m.keys()].filter((k) => /rows|prefill_mode/.test(k)), ['models_rows'], 'one key');
        assert.equal(p.st.m.get('models_rows'), v);
    }
    for (const c of CARDS) assert.equal(p.card(c).querySelectorAll('[data-chart-rows]').length, 3, c);
    // the public site loads the same page
    const pub = await openPage(t, cat, { models_chart_rows: 'top' }, { publicSite: true });
    assert.deepEqual([pub.shown(), pub.on()], [want.top, ['top']], 'public'); pub.click('[data-chart-rows="all"]'); assert.deepEqual(pub.shown(), want.all, 'public, all');
    assert.equal(p.document.querySelectorAll('[data-prefill-mode]').length, 0, 'no switch of its own');
});

test('a chart out of view is drawn a moment later, with the rows chosen last', async (t) => {
    const p = await openPage(t, makeCatalog(t, 6, 2), {}, { far: true });
    p.click('[data-chart-rows="combined"]'); p.click('[data-chart-rows="all"]'); p.click('[data-chart-rows="top"]');
    assert.equal(p.n('mv-chart-frontier'), 12, 'not yet');
    for (let i = 0; i < 100 && p.n('mv-chart-prefill') !== 6; i++) await new Promise((r) => setTimeout(r, 5));
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual([p.n('mv-chart-frontier'), p.n('mv-chart-prefill'), p.n('mv-cost-tok'), /top 5 of 6/.test(p.document.querySelector('#mv-board').textContent)], [6, 6, 6, true]);
});

test('300 configs: nothing is dropped silently -- the frontier draws them all, the ladder and the bars their first 40, "show all" the rest', async (t) => {
    const base = makeCatalog(t, 2, 3), cat = { ...base, models: [] };
    for (let i = 0; i < 60; i++) for (const m of base.models) cat.models.push({ ...m, key: `${m.key}-${i}`, weightsKey: `${m.key}-${i}`, display: `${m.display} ${i}`, configs: m.configs.map((c) => ({ ...c, facets: { ...c.facets, weights: `${m.key}-${i}` } })) });
    const p = await openPage(t, cat, {});
    const N = 360;
    const s = p.shown();
    assert.deepEqual([s.map, s.frontier, s.ladder, s.ladderTable, s.tok, s.wall, s.gb, s.gbt], [N, N, 40, 40, 40, 40, 40, 40], JSON.stringify(s));
    const said = (id) => p.document.querySelector(`[data-shown="${id}"]`).textContent;
    for (const id of ['ladder', 'tok', 'wall', 'gb', 'gbt']) assert.match(said(id), /40 of 360 configs/, id);
    assert.match(said('prefill'), /lines/);
    p.click('[data-cost-view="tok"]'); p.click('[data-show-all="tok"]'); assert.equal(p.n('mv-cost-tok'), N); assert.match(said('tok'), /all 360 configs/);
    p.click('[data-show-all="tok"]'); assert.equal(p.n('mv-cost-tok'), 40);
    p.click('[data-frontier-view="ladder"]'); p.click('[data-show-all="ladder"]'); assert.equal(p.n('mv-chart-ladder'), N); assert.equal(p.document.querySelectorAll('[data-ladder-key]').length, N);
    // what is not drawn at all is named: a model with no size on disk on the GB chart
    const p2 = await openPage(t, { ...base, models: base.models.map((m, i) => (i ? m : { ...m, diskBytes: null })) }, {});
    p2.click('[data-cost-view="gb"]'); const gb = p2.document.querySelector('[data-shown="gb"]').textContent;
    assert.match(gb, /3 of 6 configs drawn/); assert.match(gb, /3 not drawn: no size on disk/);
    assert.ok(base.models[0].display && gb.includes(base.models[0].display), gb);
});

test('a crowded frontier: the frontier, the hovered point and the gold ones are named; every point is drawn, coloured by its model; hover does not rebuild the chart', async (t) => {
    const Ch = await ui('models/charts.js');
    const { document } = parseHTML('<!doctype html><html><head></head><body><div><canvas id="f"></canvas></div></body></html>');
    const had = globalThis.document, hw = globalThis.window, hp = globalThis.Path2D; t.after(() => { globalThis.document = had; globalThis.window = hw; globalThis.Path2D = hp; Ch.setHighlight(null); });
    globalThis.Path2D = class { moveTo() {} lineTo() {} closePath() {} };
    let updates = 0, draws = 0; const texts = [];
    const ctx = new Proxy({}, { get: (o, k) => (k in o ? o[k] : k === 'measureText' ? (s) => ({ width: String(s).length * 6 }) : k === 'fillText' ? (s) => texts.push(String(s).trim()) : k === 'createLinearGradient' ? () => ({ addColorStop() {} }) : () => {}), set: (o, k, v) => { o[k] = v; return true; } });
    class Chart { constructor(c, cfg) { this.canvas = document.getElementById('f'); this.data = cfg.data; this.options = cfg.options; this.plugins = cfg.plugins; this.ctx = ctx; this.width = 900; this.height = 500; this.chartArea = { left: 40, top: 0, right: 880, bottom: 460 };
        this.scales = { x: { getPixelForValue: (v) => 40 + v * 80 }, y: { getPixelForValue: (v) => 460 - v * 460 } }; }
        update() { updates++; } draw() { draws++; } destroy() {} getDatasetMeta(di) { const d = this.data.datasets[di].data[0]; return { data: [{ x: this.scales.x.getPixelForValue(d.x), y: this.scales.y.getPixelForValue(d.y) }] }; } getElementsAtEventForMode() { return this.$at || []; } }
    globalThis.document = document; globalThis.window = { Chart, addEventListener() {} };
    document.getElementById('f').getContext = () => ctx;
    const LONG = 'Model-A-with-a-name · standard: 120m cap · 256k · KV f16 · prompt +docs+sysprompt-v1-3+taskdriver-v4.3-2 · end';
    const pts = Array.from({ length: 300 }, (_, i) => ({ key: `k${i}`, label: i ? `cfg ${i}` : LONG, solveRate: i ? 0.2 + (i % 50) / 200 : 0.9, lo: 0.1, hi: 0.95, x: i ? 2 + (i % 70) / 10 : 1, family: `m${i % 30}`, provider: 'local', n: 5, attempted: 5, total: 9 }));
    const c = Ch.solveRateVsCost('f', pts, null, { pareto: true, crowd: true });
    assert.equal(c.data.datasets.length, 300, 'every point is drawn');
    assert.equal(c.data.datasets[1].$hue, c.data.datasets[31].$hue, 'one hue per model'); assert.notEqual(c.data.datasets[1].$hue, c.data.datasets[2].$hue);
    const paint = () => { texts.length = 0; for (const p of c.plugins) { for (const h of ['beforeDatasetsDraw', 'afterDatasetsDraw']) if (p[h]) p[h](c); } return texts.slice(); };
    let said = paint();
    assert.equal(said.length, 1, JSON.stringify(said.slice(0, 5))); assert.ok(said[0].length <= 48 && /^Model-A/.test(said[0]) && /…/.test(said[0]) && /end$/.test(said[0]), said[0]);
    c.$at = [{ datasetIndex: 77 }]; c.options.onHover({ type: 'mousemove', x: 1, y: 1 }, [], c); c.options.onHover({ type: 'mousemove', x: 1, y: 1 }, [], c);
    assert.deepEqual([updates, draws], [0, 1], 'a repaint, once'); said = paint(); assert.ok(said.includes('cfg 77'), JSON.stringify(said)); assert.equal(said.length, 2);
    c.$at = []; c.options.onHover({ type: 'mouseout' }, [], c); assert.equal(paint().length, 1);
    Ch.setHighlight((r) => r.key === 'k5'); assert.ok(paint().includes('cfg 5'));
    // not crowded: as it was, labels wherever they fit
    Ch.setHighlight(null); const few = Ch.solveRateVsCost('f', pts.slice(0, 20).map((p, i) => ({ ...p, solveRate: 0.1 + i / 30 })), null, { pareto: true }); texts.length = 0; for (const p of few.plugins) if (p.afterDatasetsDraw) p.afterDatasetsDraw(few); assert.ok(texts.length > 5, String(texts.length));
});

test('a tall chart asks for no more pixels than a browser can draw; a bar\'s long name keeps its start and its end', async () => {
    const { chartDpr, cutMiddle } = await ui('models/charts.js');
    assert.equal(chartDpr(600, 900, 2, false), undefined, 'the screen\'s own'); assert.ok(chartDpr(520, 301 * 20 + 60, 3, true) < 3); assert.ok(Math.round((301 * 30 + 90) * chartDpr(1300, 301 * 30 + 90, 2, false)) <= 16384);
    assert.equal(cutMiddle('short', 20), 'short'); const s = cutMiddle('Qwen3.8-27B Q4_K_XL · prompt +a+b+c+d+e+f · 480m cap', 30); assert.ok(s.length === 30 && /^Qwen3\.8/.test(s) && /480m cap$/.test(s), s);
});

test('the page has one rows variable: no chart, page or text reads another', () => {
    const page = fs.readFileSync(path.join(__dirname, '..', 'ui', 'models', 'index.js'), 'utf8');
    for (const re of [/(?<!dataset\.)\bchartRows\b/, /\bmapRows\b(?!Shown)/, /\bprefillMode\b/, /models_chart_rows/, /models_map_rows/, /models_prefill_mode/, /Solve map's Rows/]) { const m = re.exec(page); assert.ok(!m, `${re}: ${m && page.slice(m.index - 40, m.index + 60)}`); }
    assert.match(page, /let pageRows = loadRows\(/);
    assert.match(page, /rows: pageRows === 'all' \? 'all' : 'best'/, 'the task page follows it too');
});
