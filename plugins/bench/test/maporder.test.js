'use strict';
// THE SOLVE MAP'S ORDER (2026-12-01). Kyle: "I think the solve map should be ordered by most recently attempted on top, with an optional toggle to
// reorder by leaderboard rank (though unlike leaderboard, it wouldn't hide different model config runs)." ui/models/charts.js orderMapRows and
// rowLastAt, lib/models.js `lastAt` on a config, the two switches of ui/models/index.js. Why: the "combined" view pools a model's plain, upgraded and old
// configs and ranks models by the low end of the pooled range, so its order is not the Leaderboard's.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const A = require('../lib/annotations');
const C = require('../lib/codebench');
const M = require('../lib/models');
const { sanitizeCatalog } = require('../lib/publicdata');

let uiDir = null;
async function ui(rel) {
    if (!uiDir) {
        uiDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-maporder-'));
        require('./uicopy')(path.join(uiDir, 'ui'), { recursive: true, filter: (s) => !/\.bak/.test(s) });
        fs.writeFileSync(path.join(uiDir, 'package.json'), JSON.stringify({ type: 'module' }));
        if (globalThis.window === undefined) globalThis.window = { addEventListener() {} };
    }
    return import(`file://${path.join(uiDir, 'ui', rel)}`);
}
test.after(() => { if (uiDir) fs.rmSync(uiDir, { recursive: true, force: true }); });
const row = (key, o = {}) => ({ key, lastAt: 1000, rank: 0.4, attempted: 10, ...o });
const keys = (rows) => rows.map((r) => r.key).join(' ');

test('recent: the latest attempt on top, a row being tested now above all; leaderboard: strengthRank (its ties by coverage inside it), nothing clumped or dropped', async () => {
    const { orderMapRows } = await ui('models/charts.js'), L = await ui('shared/leaderboard.js');
    const run = new Set(['t']);
    const rows = [row('old', { lastAt: 100, rank: 0.9 }), row('new', { lastAt: 900, rank: 0.1 }), row('never', { lastAt: null, rank: 0.8 }), row('live', { lastAt: 50, rank: 0.2, running: run }), row('mid', { lastAt: 500, rank: 0.5 }), row('live2', { lastAt: 700, rank: 0.1, running: run }), row('fresh', { lastAt: null, rank: -1, attempted: 0, pending: true, running: run })];
    assert.equal(keys(orderMapRows(rows, 'recent')), 'live2 live fresh new mid old never');
    assert.equal(keys(orderMapRows(rows, 'leaderboard')), 'old never mid live new live2 fresh');
    assert.equal(keys(rows), 'old new never live mid live2 fresh', 'the list itself is left as it was');
    // ties: recent -> rank, then evidence; leaderboard -> evidence, then the latest
    assert.equal(keys(orderMapRows([row('a', { rank: 0.1 }), row('b', { rank: 0.3 }), row('c', { rank: 0.3, attempted: 40 })], 'recent')), 'c b a');
    assert.equal(keys(orderMapRows([row('a', { lastAt: 5 }), row('b', { lastAt: 9 }), row('c', { attempted: 40 })], 'leaderboard')), 'c b a');
    assert.equal(keys(orderMapRows([row('a', { running: new Set() }), row('b', { lastAt: 2000 })], 'recent')), 'b a', 'nothing running on it');
    // strengthRank: the printed low end, then how much was tested
    const adj = { plain: { lo: 0.541, coverage: 0.2 }, up: { lo: 0.544, coverage: 0.6 }, opus: { lo: 0.54, coverage: 0.9 }, thin: { lo: 0.1, coverage: 0.01 } };
    assert.equal(keys(orderMapRows(Object.entries(adj).map(([k, a]) => row(k, { rank: L.strengthRank(a) })), 'leaderboard')), 'opus up plain thin');
    // a big map: every config a row, sorted once
    const many = Array.from({ length: 373 }, (_, i) => row(`r${i}`, { lastAt: (i * 7919) % 100000, rank: ((i * 104729) % 1000) / 1000 }));
    const t0 = performance.now(), got = [orderMapRows(many, 'recent'), orderMapRows(many, 'leaderboard')], ms = performance.now() - t0;
    assert.ok(got.every((x) => x.length === 373 && new Set(x.map((r) => r.key)).size === 373)); assert.ok(ms < 50, `${ms} ms`);
});

test('a row\'s latest attempt: the newest of its member configs, their own `lastAt`, else (an older catalog, a folded variant) its cells\' newest run', async () => {
    const { rowLastAt } = await ui('models/charts.js');
    const c = (lastAt, ...ran) => ({ c: { lastAt, tasks: Object.fromEntries(ran.map((x, i) => [`t${i}`, { ran_at: x }])) } });
    assert.equal(rowLastAt({ members: [c(500, 100, 400), c(900, 800)] }), 900);
    assert.equal(rowLastAt({ members: [c(undefined, 100, 400), c(null, 300)] }), 400, 'no lastAt in the catalog');
    assert.equal(rowLastAt({ members: [c(500, 100, 700)] }), 700, 'a folded variant\'s newer run');
    assert.equal(rowLastAt({ members: [], tasks: { a: { ran_at: 30 }, b: { ran_at: 60 }, c: {} } }), 60);
    assert.equal(rowLastAt({ members: [c(null)] }), null); assert.equal(rowLastAt(null), null);
});

test('the catalog: a config\'s lastAt is the end of its latest run -- of a fail, an excluded, an unfinished or an L3 run too -- and the public catalog keeps it', (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maporder-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    for (const d of ['tasks', 'annotations', 'session-store']) fs.mkdirSync(path.join(root, d), { recursive: true });
    const Q4 = '/m/Qwen3.8-27B-UD-Q4_K_XL.gguf', T0 = Date.parse('2026-12-01T08:00:00Z');
    const put = (dir, task, o = {}) => {
        const { at = 0, wall = 600, status = 'pass', level = 'L2', build = 'b10499-6d0549831', ended = null } = o;
        fs.mkdirSync(path.join(root, 'results', dir), { recursive: true });
        const f = path.join(root, 'results', dir, `${task}.json`);
        fs.writeFileSync(f, JSON.stringify({ task, runner: 'opencode', model: 'llama-local/qwen38-27b-q4-128k', status, cap_used: 7200,
            server: { model_path: Q4, build_info: build, n_ctx: 131072, launch_command: `/b/llama-server -m ${Q4} -c 131072 --jinja` },
            manifest: { runner: 'opencode', model: 'llama-local/qwen38-27b-q4-128k', prompt_level: level, harness_mode: 'agentic', timeout_s: 7200, started_at: new Date(T0 + at * 1000).toISOString() },
            run: { wall_s: wall, tokens_out: 1, exit_code: 0, ...(o.run || {}) }, score: { solved: status === 'pass', assertions: { passed: 1, failed: 0, total: 1 } } }));
        fs.utimesSync(f, (T0 + (ended ?? at + wall) * 1000) / 1000, (T0 + (ended ?? at + wall) * 1000) / 1000);
    };
    const had = process.env.CODEBENCH_ANNOTATIONS_DIR; process.env.CODEBENCH_ANNOTATIONS_DIR = path.join(root, 'annotations'); A._resetForTests();
    t.after(() => { if (had === undefined) delete process.env.CODEBENCH_ANNOTATIONS_DIR; else process.env.CODEBENCH_ANNOTATIONS_DIR = had; A._resetForTests(); M.configure({}); });
    const build = () => {
        M.configure({ paths: { csv: path.join(root, 'none.csv'), bestConfigs: path.join(root, 'none.md'), benchLog: path.join(root, 'none.log'), sweepState: path.join(root, 'none.json'), codebenchRoot: root, dashboardConfig: path.join(root, 'nope.json') }, queueLaunch: new Map() });
        C.listRuns(root);
        const cat = JSON.parse(JSON.stringify(M.listModels())), m = cat.models.find((x) => x.key === 'local:qwen3.8-27b:q4-k-xl');
        return { cat, at: (k) => (m.configs.find((c) => (c.dirs || []).includes(k)).lastAt - T0) / 1000 };
    };
    put('b1', 'tk-a', { at: 0, wall: 600 }); put('b1', 'tk-b', { at: 700, wall: 100, status: 'fail' });
    put('other', 'tk-a', { at: 100, wall: 50, build: 'b11815-x' });   // another engine: a config of its own, whatever the page groups
    let x = build();
    assert.equal(x.at('b1'), 800, 'the last run\'s end, not its start and not the battery\'s file time'); assert.equal(x.at('other'), 150);
    put('b2', 'tk-c', { at: 5000, wall: 30, status: 'PROVIDER_ERROR' }); assert.equal(build().at('b1'), 5030, 'an excluded run is an attempt');
    put('b3', 'tk-d', { at: 9000, wall: 60, level: 'L3' }); assert.equal(build().at('b1'), 9060);
    put('b4', 'tk-e', { at: 12000, wall: 60, status: 'fail', run: { unfinished: { question: 'q?', compactions: 0 } } });
    x = build(); assert.equal(x.at('b1'), 12060, 'a run that stopped to ask');
    const pub = sanitizeCatalog(x.cat).models.find((m) => m.key === 'local:qwen3.8-27b:q4-k-xl').configs.find((c) => (c.dirs || []).length >= 2 || c.lastAt);
    assert.ok(Number.isFinite(pub.lastAt));
});

test('the page: an Order switch (recent by default, remembered), every config its own row by default, its text follows the order', () => {
    const page = fs.readFileSync(path.join(__dirname, '..', 'ui', 'models', 'index.js'), 'utf8');
    const has = (re, why) => assert.ok(re.test(page), `${why || ''} ${re}`), not = (re, why) => { const m = re.exec(page); assert.ok(!m, `${why || ''} ${m && m[0]}`); };
    has(/data-map-order="recent"/); has(/data-map-order="leaderboard"/); has(/let mapOrder = 'recent';/);
    has(/localStorage\.getItem\('models_map_order'\) === 'leaderboard'/); has(/wireToggle\('map-order', 'models_map_order', \(\) => mapOrder/);
    has(/let mapRows = 'all';/, 'every config a row');
    // a choice saved under the old default ('combined') is not carried to the map; one made since is; the other charts keep theirs
    has(/storedMapRows\(\(k\) => localStorage\.getItem\(k\)\)/);
    has(/rowsPerModel\(gridRank, mapRows\)/); has(/orderMapRows\(/); not(/groupOf: chartRows === 'all'/, 'no clumping');
    not(/rows ranked by strength \(low end of its 95% range\)<\/div>/, 'the line under the title follows the order'); has(/id="mv-map-sub"/);
    not(/indented under its best one/); not(/grouped under its model\./);
});

test('what a viewer\'s saved Rows choice does: none or the old "combined" -> every config; "best config per model" or "all configs" stay; a choice made since wins', async () => {
    const { storedMapRows } = await ui('models/charts.js');
    const at = (o) => storedMapRows((k) => o[k] ?? null);
    assert.equal(at({}), 'all'); assert.equal(at({ models_chart_rows: 'combined' }), 'all'); assert.equal(at({ models_chart_rows: 'top' }), 'top'); assert.equal(at({ models_chart_rows: 'all' }), 'all');
    assert.equal(at({ models_chart_rows: 'all', models_map_rows: 'combined' }), 'combined'); assert.equal(at({ models_map_rows: 'top' }), 'top'); assert.equal(at({ models_map_rows: 'nonsense' }), 'all');
    assert.equal(storedMapRows(() => { throw new Error('private mode'); }), 'all');
});

test('373 rows fit a canvas: the pixel ratio gives way to what a browser can draw (iOS: 16.7M pixels in all), and stays the screen\'s where it fits', async () => {
    const { canvasDpr } = await ui('models/charts.js');
    const H = 373 * 22 + 44, ok = (w, h, dpr, ios) => { const r = canvasDpr(w, h, dpr, ios); assert.ok(r > 0 && r <= dpr); assert.ok(Math.round(h * r) <= 16384 && w * h * r * r <= (ios ? 16777216 : 48e6) * 1.001, `${w}x${h}@${dpr} -> ${r}`); return r; };
    assert.ok(ok(980, H, 3, true) > 1.3, 'a phone'); assert.ok(ok(980, H, 3, false) >= 1.9); assert.ok(ok(1500, H, 2, false) > 1.9, 'a desktop keeps its sharpness');
    assert.equal(canvasDpr(1500, 2500, 2, false), 2); assert.equal(canvasDpr(1500, H, 1, false), 1); assert.equal(canvasDpr(0, 0, 2, true), 2);
});

test('labels: a config row says its model and what its config is, both in the room there is; other Rows views as they were', async (t) => {
    const { parseHTML } = require('linkedom');
    const keysOf = ['document', 'window', 'Path2D', 'ResizeObserver', 'requestAnimationFrame', 'cancelAnimationFrame'], had = Object.fromEntries(keysOf.map((k) => [k, globalThis[k]]));
    t.after(() => { for (const k of keysOf) { if (had[k] === undefined) delete globalThis[k]; else globalThis[k] = had[k]; } });
    const Ch = await ui('models/charts.js');
    const draw = (rows, opts) => {
        const { document } = parseHTML('<!doctype html><html><head></head><body><div id="box"><canvas id="cv"></canvas></div></body></html>');
        globalThis.document = document; globalThis.window = { devicePixelRatio: 1, addEventListener() {}, innerWidth: 1400, innerHeight: 900 };
        globalThis.requestAnimationFrame = (f) => setTimeout(f, 0); globalThis.cancelAnimationFrame = (h) => clearTimeout(h); delete globalThis.ResizeObserver;
        globalThis.Path2D = class { rect() {} roundRect() {} };
        const texts = [];
        const ctx = new Proxy({ font: '', measureText: (s) => ({ width: String(s).length * 6 }), fillText: (s, x, y) => texts.push([String(s), x, Math.round(y)]), createLinearGradient: () => ({ addColorStop() {} }) }, { get: (o, k) => (k in o ? o[k] : () => {}), set: (o, k, v) => { o[k] = v; return true; } });
        const box = document.getElementById('box'), cv = document.getElementById('cv');
        Object.defineProperty(box, 'clientWidth', { value: 1400 }); Object.defineProperty(box, 'clientHeight', { value: 160 });
        cv.getContext = () => ctx; cv.getBoundingClientRect = () => ({ left: 0, top: 0, right: 1400, bottom: 160, width: 1400, height: 160 });
        const G = Ch.taskGrid('cv', rows, ['a'], null, { order: ['a'], ...opts });
        return { texts, left: G.chartArea.left };
    };
    const NAME = 'Qwen3.8-Flash-Next-Avalon-IQ3KS (a-long-row-variant-name-that-goes-on-and-on-until-there-is-no-room)', NOTE = 'prompt +docs+sysprompt-v1-3+taskdriver-v4.3-2 · 256k';
    const rows = () => [{ key: 'k', label: 'L', name: NAME, note: NOTE, strength: 60, lo: 50, hi: 70, coverage: 0.3, tasks: {} }, { key: 'k2', label: 'L2', name: 'Short', note: NOTE, strength: 60, lo: 50, hi: 70, coverage: 0.3, tasks: {} }, { key: 'k3', label: 'L3', name: NAME, strength: 60, lo: 50, hi: 70, coverage: 0.3, tasks: {} }];
    const wide = draw(rows(), { labelWidth: Ch.mapLabelWidth(1400, 'all'), noteShare: true });
    const of = (d, start) => d.texts.filter(([s]) => s.startsWith(start));
    assert.ok(of(wide, 'Qwen3.8-Flash').length === 2 && of(wide, 'prompt +docs').length === 2, JSON.stringify(wide.texts));
    const [[name, x], [whole]] = of(wide, 'Qwen3.8'), [[note, nx], [note2]] = of(wide, 'prompt +docs');
    assert.ok(note.length >= 25, `the config in the room: ${note}`); assert.ok(nx >= x + name.length * 6 + 8 - 0.001 && nx + note.length * 6 <= wide.left - 180, 'beside the name, short of the strength');
    assert.equal(note2, NOTE, 'a short name leaves it all its room'); assert.ok(whole.length > name.length, 'a row without one gives its name all of it');
    assert.ok(wide.left > draw(rows(), {}).left, 'a wider column for the labels');
    assert.deepEqual(of(draw(rows(), {}), 'prompt +docs').length, 0 + of(draw([rows()[1]], {}), 'prompt +docs').length + 0, 'without it, a long name keeps the room, as it did');
    // cut in the middle: two configs whose names, or whose settings, differ only at the end do not read the same
    const twin = (name, note) => ({ key: name + note, label: 'L', name, note, strength: 60, lo: 50, hi: 70, coverage: 0.3, tasks: {} });
    const pair = draw([twin(`${NAME}-ctx131k)`, NOTE), twin(`${NAME}-ctx262k)`, NOTE), twin('Model-X', `${NOTE} · prompt +a-long-tail-of-settings-that-does-not-fit · 480m cap`), twin('Model-X', `${NOTE} · prompt +a-long-tail-of-settings-that-does-not-fit · 120m cap`)], { labelWidth: 620, noteShare: true });
    const said = [...new Set(pair.texts.filter(([, px]) => px < 434).map(([, , y]) => y))].map((y) => pair.texts.filter(([, px, py]) => py === y && px < 434).map(([x2]) => x2).join('|')).filter((l) => /Qwen|Model-X/.test(l));
    assert.equal(new Set(said).size, 4, said.join('\n')); assert.ok(said.every((l) => /…/.test(l)) && /^Qwen3\.8.*…/.test(said[0]), said.join('\n'));
    assert.ok(/ctx131k\)/.test(said[0]) && /480m cap/.test(said[2]), said.join('\n'));
    assert.deepEqual([Ch.mapLabelWidth(1400, 'combined'), Ch.mapLabelWidth(1400, 'top'), Ch.mapLabelWidth(980, 'combined')], [420, 420, 420]);
    assert.ok(Ch.mapLabelWidth(1400, 'all') >= 600 && Ch.mapLabelWidth(980, 'all') <= 500, 'a phone keeps room for the boxes');
});
