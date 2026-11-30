'use strict';
// THE GRID OF ANY ROWS (2026-11-30). Kyle 11-30: "I am thinking this might be the best way to look at the leaderboard and solve map
// in a 'detailed' view? Perhaps a few rows can be selected from the solve map to generate this view with whatever rows are
// desired, like our 'comparison' mode? Maybe a button from comparison mode offers to open the selected rows in this view?"
// lib/rowsgrid.js (ids -> battery dirs from the catalog; the official grid's attempt rules over a row's own runs),
// GET /api/rows-grid (routes/official.js), ui/official/grid.js (the page, unchanged for the official grid).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.OFFICIAL_ORDER_FILE = path.join(os.tmpdir(), `no-such-info-order-rg-${process.pid}.json`);
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'rowsgrid-'));
process.env.OFFICIAL_BOARD_FILE = path.join(TMP, 'official-board.json');
process.env.OFFICIAL_GRID_FILE = path.join(TMP, 'official-grid.json');
process.env.BENCH_DB = path.join(TMP, 'bench.sqlite');
test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const RG = require('../lib/rowsgrid');
const L = () => require('../lib/autoqueue').leaderboardModule();
const HARNESS = { runner: 'opencode', runnerModel: null, effort: null, scaffold: null, prompt_level: 'L2', harness_mode: 'agentic', timeout_s: 7200 };
const tcell = (passes, attempts) => ({ status: passes ? 'pass' : 'fail', solved: passes > 0, excluded: false, attempts, passes, credit: passes / attempts, ran_at: 1790000000000 });
/** One catalog config: `dirs`, tasks { id: [passes, attempts] }. */
const cfg = (wk, dirs, tasks, o = {}) => {
    const t = Object.fromEntries(Object.entries(tasks).map(([k, [p, a]]) => [k, tcell(p, a)]));
    return { key: JSON.stringify([wk, dirs]), facets: { weights: wk, harness: { ...HARNESS, ...(o.harness || {}) }, context: { n_ctx: o.ctx || 131072, flags: null }, output: null, kv: o.kv || null, other: null },
        runner: (o.harness || {}).runner || 'opencode', prompt_level: 'L2', harness_mode: 'agentic', timeout_s: 7200, n_ctx: o.ctx || 131072, ctx_label: '128k', effort: null, scaffold: null,
        launchSummary: o.launch || null, launchUnknown: false, dirs, agg: { attempted: Object.keys(t).length, scored: Object.keys(t).length }, tasks: t };
};
const model = (key, display, configs, o = {}) => ({ key, display, family: display, quant: 'Q4', provider: 'local', efforts: [], counts: { qualityTasks: 1, requests: 0 }, quality: {}, batteries: configs.flatMap((c) => c.dirs.map((dir) => ({ dir, invalid: false }))), speedConfigs: [], configs, ...o });
const CATALOG = () => ({ generatedAt: 5, allTaskIds: ['a', 'b', 'c', 'm'], diagnosticTaskIds: ['diag'], taskTotal: 4, models: [
    model('local:alpha:q4', 'Alpha Q4', [cfg('local:alpha:q4', ['bat-1', 'bat-2'], { a: [1, 1], b: [0, 1] }, { ctx: 131072 }), cfg('local:alpha:q4', ['bat-3'], { a: [1, 1] }, { ctx: 262144 })]),
    model('local:beta:q8', 'Beta Q8', [cfg('local:beta:q8', ['bat-4'], { a: [1, 1], 'b': [1, 1] })]),
    model('local:gamma:q8', 'Gamma Q8', [cfg('local:gamma:q8', ['bat-5'], { a: [0, 1], c: [1, 1] })])] });
const VIEW = { tensorRows: 'combine', fileRows: { quality: 'merge' } };
const KEEP = ['harness', 'context', 'output', 'kv', 'other'];
/** The Solve map's row key for a config of this fixture: leaderboard.js groupConfigs' own shape. */
const groupKey = (wk, o = {}) => JSON.stringify([['weights', wk], ['harness', { ...HARNESS, ...(o.harness || {}) }], ['context', { n_ctx: o.ctx || 131072, flags: null }], ['output', null], ['kv', o.kv || null], ['other', null]]);

// ------------------------------------------------------------------------------------------------ the ids
test('row ids: at least one, at most 12, repeats once, nothing unreadable; no path or battery is ever an id', () => {
    assert.deepEqual(RG.parseIds(['x', 'y', 'x']), { ids: ['x', 'y'] }, 'the first mention keeps its place');
    assert.match(RG.parseIds([]).error, /name a row/);
    assert.match(RG.parseIds(undefined).error, /name a row/);
    assert.deepEqual(RG.parseIds(['', '  ']).error ? 'error' : 'ok', 'error', 'an empty id is not a row');
    const twelve = Array.from({ length: RG.ROWS_MAX }, (_, i) => `r${i}`);
    assert.equal(RG.ROWS_MAX, 12);
    assert.equal(RG.parseIds([...twelve, 'r0']).ids.length, 12, 'a repeat is not a thirteenth row');
    assert.match(RG.parseIds([...twelve, 'r12']).error, /at most 12 rows/);
    assert.match(RG.parseIds(['x'.repeat(RG.ID_MAX + 1)]).error, /too long/);
    assert.match(RG.parseIds(['a\u0000b']).error, /unreadable/);
    assert.match(RG.parseIds([5]).error, /unreadable/);
});

test('row ids -> battery dirs, from the catalog alone: a config row, a pooled model row, a weights key; anything else is an unknown row', async () => {
    const lb = await L();
    const cat = CATALOG();
    const ask = (ids, o = {}) => RG.resolveRows(ids, cat, lb, { view: VIEW, keep: KEEP, ...o });
    const key = groupKey('local:alpha:q4');
    const [cfgRow, pooled, weights, missing, junk, path1, batt, other] = ask([key, 'local:alpha:q4', 'local:beta:q8', 'local:nobody:q4', '[[ not json', '../../etc/passwd', 'bat-1', '[["weights","local:nobody:q4"],["harness",null]]']).rows;
    assert.deepEqual([cfgRow.kind, cfgRow.dirs, cfgRow.modelKey, cfgRow.model], ['config', ['bat-1', 'bat-2'], 'local:alpha:q4', 'Alpha Q4']);
    assert.deepEqual([pooled.kind, pooled.dirs.sort(), pooled.configs], ['pooled', ['bat-1', 'bat-2', 'bat-3'], 2], 'every config of its weights');
    assert.deepEqual([weights.kind, weights.dirs], ['pooled', ['bat-4']], 'a weights key is a pooled row too (no model key of that spelling)');
    for (const r of [missing, junk, path1, batt]) { assert.equal(r.kind, 'unknown'); assert.equal(r.dirs.length, 0, `${r.id}: no dirs`); assert.match(r.error, /not a row/); }
    assert.equal(other.kind, 'unknown', 'a key of weights nobody has');
    // a facet list the Solve map does not have
    const bad = RG.resolveRows(['[["weights","w"],["not-a-facet",null]]'], cat, lb, { view: VIEW, keep: KEEP }).rows[0];
    assert.equal(bad.kind, 'unknown');
    // the same config under another grouping the ids bring along: a row of its own, from that fit
    const fine = [...KEEP, 'speculative'];
    const k2 = JSON.stringify([...JSON.parse(key), ['speculative', null]]);
    const r2 = RG.resolveRows([k2], cat, lb, { view: VIEW, keep: KEEP }).rows[0];
    assert.deepEqual([r2.kind, r2.keep], ['config', fine], 'a key says its own grouping');
    // at most ROWS_KEEPS groupings per answer: each is one fit of the whole catalog
    const groupings = [['harness'], ['context'], ['output'], ['kv']].map((k) => JSON.stringify([['weights', 'x'], ...k.map((f) => [f, null])]));
    assert.match(RG.resolveRows(groupings, cat, lb, { view: VIEW, keep: KEEP }).error, /groupings/);
    // the strength of the row in that fit
    const a = cfgRow.strength;
    assert.ok(a && Number.isFinite(a.strength) && a.loW <= a.strength && a.strength <= a.hiW && a.source === 'row', JSON.stringify(a));
    assert.equal(pooled.strength.source, 'row');
    assert.equal(missing.strength, null);
});

// ------------------------------------------------------------------------------------------------ the cells
function fixture(file = path.join(TMP, `runs-${Math.random().toString(36).slice(2)}.sqlite`)) {
    const Database = require('better-sqlite3');
    const db = new Database(file);
    db.exec(`CREATE TABLE runs (result_path TEXT, battery TEXT, task TEXT, prompt_level TEXT, status TEXT, wall_s REAL, timeout_s REAL, started_at TEXT,
        launch_command TEXT, model_path TEXT, n_ctx INTEGER, excluded INTEGER, build_info TEXT, runner TEXT, runner_model TEXT,
        tokens_in INTEGER, tokens_out INTEGER, tool_calls INTEGER, assertions_passed INTEGER, assertions_total INTEGER, indexed_at TEXT);
        CREATE TABLE queue_items (label TEXT, launch_cmd TEXT, env_json TEXT);`);
    const ins = db.prepare('INSERT INTO runs VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
    let n = 0;
    const run = (bat, task, o = {}) => ins.run(`results/${bat}/${task}${o.suffix || ''}.json`, bat, task, o.lvl ?? 'L2', o.status || 'pass', o.wall ?? 600, o.timeout ?? 7200, o.at || `2026-11-${String(1 + (n % 28)).padStart(2, '0')}T0${n % 10}:00:00Z`,
        'x', '/m/alpha.gguf', 131072, o.excluded ?? 0, 'b', o.runner ?? 'opencode', o.rmodel ?? null, o.tin ?? 1000 + n, o.tout ?? 100 + n, o.tc ?? 5, 1, 1, `2026-11-30T00:00:${String(n++ % 60).padStart(2, '0')}Z`);
    const board = { current: 'official-v1', sets: { 'official-v1': { status: 'current', problems: ['a', 'b@L3'], attempts: 3, cap_s: 7200 } }, entries: [] };
    return { db, run, board };
}
const READ = { readResult: () => null, members: (t) => (t === 'm' ? ['x', 'y', 'z'] : null) };
const rowsFor = (o) => RG.buildRowsGrid({ readers: READ, now: 1, order: null, ...o });
const cellsOf = (g, i, pid) => (g.rows[i].cells[pid] || []).map((x) => [x.dir, x.status]);

test('cells: a row\'s own runs, earliest first, three per problem; any prompt setup, harness and cap; L3 and bonus are not L2', () => {
    const { db, run, board } = fixture();
    try {
        run('bat-1', 'a', { at: '2026-11-01T00:00:00Z', status: 'fail' }); run('bat-1', 'a', { at: '2026-11-02T00:00:00Z' });
        run('bat-1', 'a', { at: '2026-11-03T00:00:00Z' }); run('bat-1', 'a', { at: '2026-11-04T00:00:00Z' });                // a fourth attempt: not shown
        run('bat-1', 'b', { lvl: 'L2+docs+sysprompt-v1-3+taskdriver-v4.3-2' }); run('bat-1', 'c', { runner: 'agy', lvl: 'L2+careful-tone', timeout: 3600 });   // any prompt setup, harness, cap
        run('bat-1', 'a', { lvl: 'L3+docs', at: '2026-11-05T00:00:00Z' }); run('bat-1', 'a+bonus', { lvl: 'L2' });
        run('bat-1', 'diag', {}); run('INVALID-bat-1', 'a', {}); run('other-battery', 'a', {}); run('bat-1', 'b', { excluded: 1, lvl: 'L2', at: '2026-10-01T00:00:00Z' });
        const rows = [{ id: 'r', kind: 'config', model: 'Alpha', detail: 'cfg', dirs: ['bat-1'], strength: null }];
        const g = rowsFor({ board, db, rows, keepProblem: (id) => ['a', 'b', 'c', 'm'].includes(id.split('@')[0]) });
        assert.deepEqual(cellsOf(g, 0, 'a').map((x) => x[1]), ['fail', 'pass', 'pass'], 'the earliest three');
        assert.deepEqual(g.rows[0].cells['a@L3'].map((x) => x.dir), ['bat-1'], 'a level is a problem of its own');
        assert.deepEqual([cellsOf(g, 0, 'b').length, cellsOf(g, 0, 'c').length], [1, 1], 'another prompt setup, harness or cap is the row\'s too');
        assert.equal(g.rows[0].cells['a+bonus'], undefined); assert.equal(g.rows[0].cells['diag'], undefined, 'a problem the corpus does not score');
        assert.ok(!JSON.stringify(g).includes('other-battery') && !JSON.stringify(g).includes('INVALID'));
        assert.deepEqual(g.set.problems.map((p) => p.id).sort(), ['a', 'a@L3', 'b', 'c'], 'every problem a row has'); assert.equal(g.set.problems[0].id, 'a', 'in the order first completed with no ranking');
        assert.deepEqual([g.rows[0].counted, g.rows[0].passes, g.rows[0].problemsRun], [6, 5, 4]);
        assert.deepEqual([g.kind, g.rows[0].entry, g.rows[0].free, g.rows[0].needed, g.rows[0].arm], ['rows', 'r', true, null, null]);
        // the late rule (2 h): a single-bug problem that passed past its cap under a longer one is a fail at the cap
        const { db: d2, run: run2, board: b2 } = fixture();
        try {
            run2('bat-9', 'a', { timeout: 28800, wall: 8000, status: 'pass' }); run2('bat-9', 'm', { timeout: 28800, wall: 20000, status: 'pass' });   // a composite is judged by its own result
            const g2 = rowsFor({ board: b2, db: d2, rows: [{ id: 'r', model: 'A', dirs: ['bat-9'] }] });
            assert.deepEqual([cellsOf(g2, 0, 'a')[0][1], g2.rows[0].cells.a[0].at_cap, cellsOf(g2, 0, 'm')[0][1]], ['fail', true, 'pass']);
        } finally { d2.close(); }
    } finally { db.close(); }
});

test('rows: union of their problems, the official set on its own, columns by the live ranking, each row\'s strength, points from its fit; an unknown row keeps its place', () => {
    const { db, run, board } = fixture();
    try {
        run('bat-1', 'a'); run('bat-1', 'b', { lvl: 'L3' }); run('bat-4', 'c'); run('bat-4', 'm', { status: 'TIMEOUT', wall: 900 });
        const rows = [{ id: 'A', model: 'Alpha', dirs: ['bat-1'], strength: { strength: 55, source: 'row' } }, { id: 'gone', model: 'gone', dirs: [], error: 'not a row of the current data' }, { id: 'B', model: 'Beta', dirs: ['bat-4'] }];
        const fit = { points: new Map([['a', 3.21], ['c', 1.5], ['m', 0.4]]), held: new Set(['b@L3']) };
        const g = rowsFor({ board, db, rows, points: fit.points, held: fit.held, order: new Map([['m', { rank: 1, infoPerMin: 0.05 }], ['a', { rank: 2, infoPerMin: 0.02 }]]) });
        assert.deepEqual(g.set.problems.map((p) => [p.id, p.points, p.held, p.infoRank]), [['m', 0.4, false, 1], ['a', 3.21, false, 2], ['b@L3', null, true, null], ['c', 1.5, false, null]], 'ranked first, the rest by name');
        assert.equal(g.set.order, 'info');
        assert.equal(g.set.points, 5.11);
        assert.deepEqual(g.rows.map((r) => [r.entry, r.error || null, r.strength && r.strength.strength, Object.keys(r.cells || {}).sort().join()]), [['A', null, 55, 'a,b@L3'], ['gone', 'not a row of the current data', null, ''], ['B', null, null, 'c,m']]);
        assert.deepEqual(g.officialSet, { id: 'official-v1', problems: 2 });
        assert.equal(g.scope, 'all');
        const o = rowsFor({ board, db, rows, officialOnly: true, points: fit.points });
        assert.deepEqual(o.set.problems.map((p) => p.id).sort(), ['a', 'b@L3'], 'the official set only');
        assert.deepEqual([o.scope, o.rows[0].counted, o.rows[2].counted, Object.keys(o.rows[2].cells).length], ['official', 2, 0, 0], 'the tallies are over the columns shown');
        // no board: nothing official to offer
        assert.equal(rowsFor({ board: null, db, rows }).officialSet, null);
        assert.deepEqual(rowsFor({ board: null, db, rows, officialOnly: true }).scope, 'all');
        assert.equal(rowsFor({ board, db, rows: [] }).rows.length, 0);
    } finally { db.close(); }
});

// ------------------------------------------------------------------------------------------------ the route
async function route(cat, opts = {}) {
    fs.rmSync(process.env.BENCH_DB, { force: true });
    const { db, run, board } = fixture(process.env.BENCH_DB);
    run('bat-1', 'a'); run('bat-3', 'a', { status: 'fail' }); run('bat-4', 'b');
    run('official-v1-p-l2-pass1-a-1', 'a', { at: '2026-11-20T00:00:00Z', mp: '/m/alpha.gguf' });
    db.close();
    fs.writeFileSync(process.env.OFFICIAL_BOARD_FILE, JSON.stringify(opts.board || board));
    if (opts.grid) fs.writeFileSync(process.env.OFFICIAL_GRID_FILE, JSON.stringify(opts.grid)); else fs.rmSync(process.env.OFFICIAL_GRID_FILE, { force: true });
    const handlers = {};
    const ctx = { route: ({ method, path: p, handle }) => { handlers[`${method} ${p}`] = handle; } };
    const asked = [], entry = { etag: '"e1"', body: Buffer.from(JSON.stringify(cat)) };
    // the stand-in for lib/state.js rowsGrid: the real answer, as the worker builds it
    const state = { aqCatalog: async () => cat, aqCatalogEtag: () => '"e1"', catalog: () => ({ get: async () => ({ entry, refresh: null }) }),
        rowsGrid: async (ask, e) => { asked.push(ask); if (opts.slow) await new Promise((r) => setTimeout(r, opts.slow)); const d = new (require('better-sqlite3'))(process.env.BENCH_DB, { readonly: true, fileMustExist: true });
            try { return await RG.answer(ask, { catalog: JSON.parse(e.body.toString()), L: await L(), db: d }); } finally { d.close(); } } };
    require('../routes/official')(ctx, state);
    const get = async (url, method = 'GET') => new Promise((resolve) => {
        const res = { code: 200, headers: {}, writeHead(c, h) { this.code = c; Object.assign(this.headers, h || {}); }, end(b) { resolve({ code: this.code, body: String(b), json: () => JSON.parse(b) }); } };
        Promise.resolve(handlers[`${method} ${url.split('?')[0]}`]({ url, headers: {} }, res));
    });
    return { get, handlers, asked, entry };
}
const q = (ids, extra = '') => `/api/rows-grid?${ids.map((x) => `rows=${encodeURIComponent(x)}`).join('&')}${extra}`;

test('GET /api/rows-grid: the rows by id, limits answered 400, unknown ids are rows that say so, no path from the client reaches a file or a query', async () => {
    const { get, handlers } = await route(CATALOG());
    for (const [url, why] of [[q([]), /name a row/], [q(Array.from({ length: 13 }, (_, i) => `r${i}`)), /at most 12/], [q(['x'.repeat(5000)]), /too long/], ['/api/rows-grid?rows=a%00b', /unreadable/],
        [q(['local:alpha:q4'], '&scope=nope'), /scope/], [q(['local:alpha:q4'], '&keep=harness,nope'), /keep/], [q(['local:alpha:q4'], '&tensor=x'), /tensor/]]) {
        const r = await get(url);
        assert.equal(r.code, 400, url.slice(0, 60)); assert.match(r.json().error, why);
    }
    const ok = await get(q([groupKey('local:alpha:q4'), 'local:alpha:q4', 'bat-1', '../../etc/passwd', 'results/bat-3']));
    assert.equal(ok.code, 200);
    const g = ok.json();
    assert.equal(g.kind, 'rows');
    assert.deepEqual(g.rows.map((r) => [r.error ? 'unknown' : 'row', Object.keys(r.cells || {}).length]), [['row', 1], ['row', 1], ['unknown', 0], ['unknown', 0], ['unknown', 0]]);
    assert.deepEqual(g.rows[1].cells.a.map((a) => a.dir), ['bat-1', 'bat-3'], 'a pooled row: every config\'s runs, earliest first');
    assert.deepEqual(g.rows[0].cells.a.map((a) => a.dir), ['bat-1'], 'one config: only its own batteries');
    assert.ok(!ok.body.includes('/m/') && !ok.body.includes('result_path') && !ok.body.includes(TMP), 'no paths in the answer');
    // the grouping comes from the keep list for a pooled row, from the key itself for a config's
    assert.equal((await get(q(['local:alpha:q4'], '&keep=harness,context'))).code, 200);
    // the same question again is answered from the kept body
    assert.equal((await get(q(['local:alpha:q4']))).body, (await get(q(['local:alpha:q4']))).body);
    // a poll that names the answer it has gets a 304 and no body
    const etag = async (h) => new Promise((resolve) => { const res = { code: 200, headers: {}, writeHead(c, x) { this.code = c; this.headers = x; }, end(b) { resolve({ code: this.code, etag: this.headers.ETag, body: b }); } }; h({ url: q(['local:alpha:q4']), headers: etagHeaders }, res); });
    let etagHeaders = {};
    const first = await etag((r, s) => handlers['GET /api/rows-grid'](r, s));
    etagHeaders = { 'if-none-match': first.etag };
    const second = await etag((r, s) => handlers['GET /api/rows-grid'](r, s));
    assert.deepEqual([first.code, second.code, second.body], [200, 304, undefined]);
    etagHeaders = { 'if-none-match': '"other"' };
    assert.equal((await etag((r, s) => handlers['GET /api/rows-grid'](r, s))).code, 200);
    const off = await get(q(['local:alpha:q4'], '&scope=official'));
    assert.equal(off.json().scope, 'official');
    assert.deepEqual(off.json().set.problems.map((p) => p.id).sort(), ['a', 'b@L3'], 'the official set\'s columns, run or not');
});

// ------------------------------------------------------------------------------------------------ the page
let uiDir = null;
async function ui(rel) {
    if (!uiDir) {
        uiDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-rowsgrid-'));
        require('./uicopy')(path.join(uiDir, 'ui'), { recursive: true, filter: (s) => !/\.bak/.test(s) });
        fs.writeFileSync(path.join(uiDir, 'package.json'), JSON.stringify({ type: 'module' }));
        if (globalThis.window === undefined) globalThis.window = { addEventListener() {} };
    }
    return import(`file://${path.join(uiDir, 'ui', rel)}`);
}
test.after(() => { if (uiDir) fs.rmSync(uiDir, { recursive: true, force: true }); });

test('the route: #results/grid/<id>[/<id>...], ids with a "/" or JSON in them, no id, and no clash with a model or a comparison', () => {
    const { need } = require('./dash');
    const R = need('ui/shared/route.js');
    require('../ui/routes.js');
    const key = groupKey('local:alpha:q4');
    for (const rows of [['local:alpha:q4'], ['cloud:anthropic:x@medium/solo+advisor:y', key, 'a b#c%d'], Array.from({ length: 14 }, (_, i) => `r${i}`)]) {
        const r = { tab: 'models', page: 'grid', rows }, h = R.format(r);
        assert.deepEqual(R.parse(h), r, h); assert.equal(R.format(R.parse(h)), h);
        assert.equal(h.split('#').length, 2);
    }
    assert.equal(R.format({ tab: 'models', page: 'grid', rows: ['a/b', 'c'] }), '#results/grid/a%2Fb/c');
    assert.deepEqual(R.parse('#results/grid'), { tab: 'models', page: 'grid' });
    assert.equal(R.format({ tab: 'models', page: 'grid' }), '#results/grid');
    assert.deepEqual(R.parse('#models/grid/a/b'), { tab: 'models', page: 'grid', rows: ['a', 'b'] }, 'the old spelling of the tab too');
    assert.equal(R.parse('#results/compare/a/b').compare.length, 2, 'a comparison is still a comparison');
    assert.equal(R.parse('#results/local%3Aalpha').model, 'local:alpha');
});

test('the page\'s question: ids, the browser\'s facets and row switches, the official set; an unchanged answer is not read twice', async () => {
    const R = await ui('official/rows.js');
    const view = { keepQ: ['harness', 'context'], tensorRows: 'separate', fileRows: { quality: 'separate' } };
    const u = new URL(R.rowsUrl(['local:a', '[["x",1]]'], { view, officialOnly: true }), 'http://x');
    assert.equal(u.pathname, '/api/rows-grid');
    assert.deepEqual([u.searchParams.getAll('rows'), u.searchParams.get('keep'), u.searchParams.get('tensor'), u.searchParams.get('file'), u.searchParams.get('scope')],
        [['local:a', '[["x",1]]'], 'harness,context', 'separate', 'separate', 'official']);
    const d = new URL(R.rowsUrl(['a'], { view: { keepQ: ['harness'], tensorRows: 'combine', fileRows: { quality: 'merge' } } }), 'http://x').searchParams;
    assert.deepEqual([d.get('tensor'), d.get('file'), d.get('scope')], [null, null, null], 'the default switches are not sent');
    assert.equal(new URL(R.rowsUrl(Array.from({ length: 20 }, (_, i) => `r${i}`), { view }), 'http://x').searchParams.getAll('rows').length, R.ROWS_MAX);
    const asked = [];
    const answers = [{ status: 200, ok: true, etag: '"1"', body: { rows: [{ entry: 'a' }] } }, { status: 304, ok: false, etag: '"1"', body: null }, { status: 200, ok: true, etag: '"2"', body: { rows: [] } }, { status: 400, ok: false, body: { error: 'at most 12 rows' } }];
    const load = R.rowsLoader(['a'], { fetcher: async (url, o) => { asked.push([url, o.headers]); const a = answers[asked.length - 1]; return { status: a.status, ok: a.ok, headers: { get: () => a.etag }, json: async () => a.body }; } });
    const one = await load();
    assert.equal(await load(), one, 'unchanged: the same answer, not read again'); assert.equal(asked[1][1]['If-None-Match'], '"1"');
    const two = await load({ officialOnly: true });
    assert.deepEqual([asked[2][0].includes('scope=official'), asked[2][1]['If-None-Match']], [true, undefined], 'another question has no ETag');
    assert.deepEqual(two, { rows: [] });
    await assert.rejects(load(), /at most 12 rows/);
    const bar = R.barHtml(Array.from({ length: 14 }, (_, i) => `r${i}`), (x) => x);
    assert.match(bar, /names 14 rows; the first 12 are shown/); assert.match(bar, /#results\/compare\/r0\/r1/);
    assert.ok(!/Compare these/.test(R.barHtml(['one'], (x) => x)), 'one row has nothing to compare with');
});

test('the grid page over free rows: no arm or target, the config under its name, the runs\' own words; the official grid\'s page reads as before', async () => {
    const G = await ui('official/grid.js');
    const a = { n: 1, status: 'pass', solved: true, wall_s: 60, tokens_in: 1, tokens_out: 2, assertions: { passed: 1, total: 1 }, dir: 'bat-1', file: 'a', started_at: '2026-11-01T00:00:00Z', fresh: false };
    const set = { id: 'rows', attempts: 3, problems: [{ id: 'a', task: 'a', level: 'L2', points: 2, held: false, infoPerMin: null, infoRank: null }], points: 2, order: 'completed' };
    const row = { entry: 'k', model: 'Alpha <Q4>', detail: 'opencode · 128k', free: true, arm: null, counted: 1, needed: null, passes: 1, problemsRun: 1, problemsPassed: 1, configs: 1, strength: { strength: 55, loW: 40, hiW: 70, lo: 41, hi: 69, widen: 1, rangeFrom: { lo: 'fit', hi: 'refits' }, n: 9, source: 'row' }, cells: { a: [a] }, running: {} };
    const data = { kind: 'rows', set, rows: [row, { entry: 'gone', model: 'gone', error: 'not a row of the current data', cells: {}, free: true }], officialSet: { id: 'official-v1.1', problems: 46 }, scope: 'all' };
    const html = G.gridHtml(data);
    assert.match(html, /Alpha &lt;Q4&gt;/); assert.ok(!html.includes('<Q4>'));
    assert.match(html, /og-detail2">opencode · 128k</, 'the config under the name');
    assert.match(html, /pass 1\/1 · ran 1\/1 · 1 attempt</, 'no attempts needed'); assert.match(html, /not a row of the current data/);
    assert.match(html, /the Solve map has it/);
    assert.match(G.headTitle(set.problems[0], set), /worth 2\.00 of the strength's 100 points \(100\.0% of the 2\.00 the 1 problem shown carry\)/);
    assert.match(G.worthNote(set), /the 1 problem shown carry 2\.0 of the 100/);
    const items = Object.fromEntries(G.infoItems(row, set, { rows: data.rows }));
    assert.deepEqual([items.setup, items.attempts, items['board entry'], items.configs], ['opencode · 128k', '1 counted, 1 passed', undefined, undefined]);
    assert.match(items['counted as'], /this row's earliest 3 scored runs per problem/);
    const panel = G.panelHtml(row, set.problems[0], [a], set);
    assert.match(panel, /one of this row&#39;s earliest runs on the problem/); assert.match(panel, /not an official count/); assert.match(panel, /battery<\/dt><dd>bat-1/);
    // a pooled row's strength says where each end comes from; a row nothing fits has none
    assert.match(G.strengthText({ ...row.strength }, {}).title, /the low end from the fit's own range, the high end from how far the row moves/);
    // the official grid: an entry's header, counts and legend exactly as they were
    const off = { set: { id: 'official-v1', attempts: 3, points: 2, problems: set.problems }, rows: [{ entry: 'e', model: 'M', arm: 'plain', counted: 1, needed: 3, passes: 1, problemsRun: 1, problemsPassed: 1, strength: { strength: 55, loW: 40, hiW: 70, source: 'fit' }, cells: { a: [a] } }] };
    const h = G.gridHtml(off);
    assert.match(h, /pass 1\/1 · ran 1\/1 · 1\/3</); assert.ok(!h.includes('og-detail2')); assert.match(h, /as a group of its own/);
});

test('mountGrid over any rows: the official switch is off at first and asks again when it is turned; the official page has the comparison switch and no other', async () => {
    const { parseHTML } = require('linkedom');
    const G = await ui('official/grid.js');
    const { window, document } = parseHTML('<!doctype html><html><head></head><body><div id="h"></div></body></html>');
    const set = { id: 'rows', attempts: 3, problems: [{ id: 'a', task: 'a', level: 'L2', points: null, held: false }], points: null, order: 'completed' };
    const row = (n) => ({ entry: 'k', model: 'Alpha', free: true, arm: null, counted: n, needed: null, passes: 0, problemsRun: 0, strength: null, cells: {}, running: {} });
    const asked = [];
    let n = 1;
    const el = document.getElementById('h');
    const load = async (o) => { asked.push(o); return { kind: 'rows', title: 'Selected rows (1)', generatedAt: 1, scope: o.officialOnly ? 'official' : 'all', officialSet: { id: 'official-v1.1', problems: 46 }, set, rows: [row(n++)] }; };
    const grid = G.mountGrid(el, { load, officialSwitch: true, intervalMs: 0 });
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(asked, [{ officialOnly: false }], 'off at first');
    const sw = () => el.querySelector('.og-toggle');
    assert.equal(sw().textContent.trim(), 'Official set only'); assert.equal(sw().getAttribute('aria-checked'), 'false');
    assert.match(el.textContent, /1 row · 1 problem · up to 3 earliest runs per problem/);
    assert.match(el.querySelector('.og-foot').textContent, /the row's own in the Solve map's fit/);
    sw().click(); await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(asked[1], { officialOnly: true }); assert.equal(sw().getAttribute('aria-checked'), 'true');
    assert.match(el.textContent, /of the official set official-v1\.1/);
    grid.stop();
    // a grid with no official set to offer: no switch
    const el2 = document.createElement('div'); document.body.append(el2);
    G.mountGrid(el2, { load: async () => ({ kind: 'rows', generatedAt: 1, set, scope: 'all', officialSet: null, rows: [row(1)] }), officialSwitch: true, intervalMs: 0 }).stop();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(el2.querySelector('.og-toggle'), null);
    // the official page: no switch of this kind, its own wording, load() as before
    const el3 = document.createElement('div'); document.body.append(el3);
    let got = null;
    const off = G.mountGrid(el3, { load: async (o) => { got = o; return { title: 'Official runs', generatedAt: 1, set: { id: 'official-v1', attempts: 3, points: null, problems: set.problems }, rows: [{ entry: 'e', model: 'M', arm: 'plain', counted: 1, needed: 3, passes: 1, problemsRun: 1, strength: null, cells: {} }] }; }, intervalMs: 0 });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(el3.querySelector('.og-toggle'), null, 'no comparison rows given, no switch');
    assert.match(el3.textContent, /set official-v1: 1 problems × 3 attempts · 1\/3 attempts counted so far/);
    assert.match(el3.querySelector('.og-foot').textContent, /Strength \/100 is an estimate from the Leaderboard's fit/);
    off.stop();
    void window; void got;
});

test('the page mounts on its route: the grid for these ids, another link\'s ids replace it, no ids says how to pick them, a server error is shown', async () => {
    const { parseHTML } = require('linkedom');
    const { document } = parseHTML('<!doctype html><html><head></head><body><div id="rows-grid">Loading…</div></body></html>');
    const had = { document: globalThis.document, window: globalThis.window, fetch: globalThis.fetch };
    let handler = null;
    globalThis.document = document; globalThis.window = { addEventListener() {}, Nav: { on: (fn) => { handler = fn; } } };
    const asked = [];
    const body = { kind: 'rows', title: 'Selected rows (1)', generatedAt: 1, scope: 'all', officialSet: null, set: { id: 'rows', attempts: 3, points: null, problems: [{ id: 'a', task: 'a', level: 'L2' }], order: 'completed' },
        rows: [{ entry: 'k', model: 'Alpha', free: true, counted: 0, passes: 0, problemsRun: 0, strength: null, cells: {}, running: {} }] };
    let reply = () => ({ ok: true, status: 200, headers: { get: () => '"1"' }, json: async () => body });
    globalThis.fetch = async (u) => { asked.push(u); return reply(); };
    try {
        await ui('official/grid.js');
        await import(`file://${path.join(uiDir, 'ui', 'official', 'rows.js')}?mount=1`);
        const el = document.getElementById('rows-grid'), settle = () => new Promise((r) => setTimeout(r, 25));
        handler({ tab: 'models', page: 'solve-map' }, {}); await settle();
        assert.equal(asked.length, 0, 'another page: nothing is asked');
        handler({ tab: 'models', page: 'grid', rows: ['local:a', '[["weights","x"]]'] }, {}); await settle();
        assert.equal(asked.length, 1); assert.match(asked[0], /rows=local%3Aa&rows=%5B%5B%22weights/);
        assert.match(el.textContent, /Alpha/); assert.match(el.innerHTML, /Compare these rows head to head/);
        handler({ tab: 'models', page: 'grid', rows: ['local:a', '[["weights","x"]]'] }, {}); await settle();
        assert.equal(asked.length, 1, 'the same rows again are not asked for');
        handler({ tab: 'models', page: 'grid', rows: ['local:b'] }, {}); await settle();
        assert.equal(asked.length, 2); assert.match(asked[1], /rows=local%3Ab&keep=/); assert.equal((el.querySelectorAll('[data-rows-grid]') || []).length, 1, 'one grid, not two');
        handler({ tab: 'models', page: 'grid' }, {}); await settle();
        assert.equal(asked.length, 2); assert.match(el.textContent, /Pick rows on the Solve map/);
        reply = () => ({ ok: false, status: 400, headers: { get: () => null }, json: async () => ({ error: 'at most 12 rows (13 given)' }) });
        handler({ tab: 'models', page: 'grid', rows: ['x'] }, {}); await settle();
        assert.match(el.textContent, /could not be loaded \(at most 12 rows \(13 given\)\)/);
        handler({ tab: 'models', page: 'grid' }, {}); await settle();   // leaves no grid, so no timer, behind
    } finally { Object.assign(globalThis, had); }
});

// ------------------------------------------------------------------------------------------------ off the server's thread
// 2026-11-30: Kyle had 40-55 s freezes; the fit of the whole catalog and the counting of hundreds of results run on the catalog's
// worker thread (lib/catalogworker.js, `ask: 'rows-grid'`), on the server's thread only when that thread fails.
const { createCatalogWorker } = require('../lib/catalogworker');
const { performance } = require('perf_hooks');
const ASK = (ids = ['local:alpha:q4', groupKey('local:alpha:q4')]) => ({ ids, scope: 'all', keep: null, view: { tensorRows: 'combine', fileRows: { quality: 'merge' } } });
const noClock = (b) => { const o = JSON.parse(String(b)); delete o.generatedAt; return o; };
/** A worker file that answers `ask: 'rows-grid'` with `body` (its own JavaScript), as test/catalogcache.test.js does for the builds. */
function standIn(body) {
    const f = path.join(fs.mkdtempSync(path.join(TMP, 'w-')), 'w.js');
    fs.writeFileSync(f, `const { parentPort } = require('worker_threads'); let n = 0, held = null;
parentPort.on('message', async ({ id, ask, etag, query, catalog }) => { n++; ${body} });`);
    return f;
}

test('the query: ids, scope, facets and row switches read before any work; nothing in it is a path', () => {
    const q2 = (x) => RG.readQuery(new URL(`http://x/api/rows-grid?${x}`).searchParams);
    assert.deepEqual(q2('rows=a&rows=b&rows=a'), { ask: { ids: ['a', 'b'], scope: 'all', keep: null, view: { tensorRows: 'combine', fileRows: { quality: 'merge' } } } });
    assert.deepEqual(q2('rows=a&scope=official&keep=harness,kv&tensor=separate&file=separate').ask, { ids: ['a'], scope: 'official', keep: ['harness', 'kv'], view: { tensorRows: 'separate', fileRows: { quality: 'separate' } } });
    for (const x of ['', 'rows=a&scope=x', 'rows=a&keep=../x', 'rows=a&tensor=1', 'rows=a&file=1', `rows=${'x'.repeat(5000)}`]) assert.match(q2(x).error, /./, x.slice(0, 20));
});

test('the worker\'s answer is the answer built here: rows, strengths, points, the error for an unknown facet; the body has its own ETag', async () => {
    fs.rmSync(process.env.BENCH_DB, { force: true });
    const { db, run, board } = fixture(process.env.BENCH_DB);
    run('bat-1', 'a'); run('bat-3', 'a', { status: 'fail' }); run('bat-4', 'b'); db.close();
    fs.writeFileSync(process.env.OFFICIAL_BOARD_FILE, JSON.stringify(board));
    const cat = CATALOG(), body = Buffer.from(JSON.stringify(cat));
    const d = new (require('better-sqlite3'))(process.env.BENCH_DB, { readonly: true });
    try {
        const here = await RG.answer(ASK(), { catalog: cat, L: await L(), db: d });
        assert.equal(here.code, 200); assert.match(here.etag, /^"[0-9a-f]{20}"$/);
        // the real worker file, on its own thread: it holds no catalog yet, so it is handed one
        const w = createCatalogWorker({ timeoutMs: 60000 });
        const keep = setInterval(() => {}, 1000);
        try {
            const OB = require('../lib/officialboard'), real = OB.countEntry;
            let counted = 0; OB.countEntry = (...a) => { counted++; return real(...a); };   // this thread's copy: the worker has its own
            const got = await w.rowsGrid(ASK(), { etag: '"e1"', body });
            OB.countEntry = real;
            assert.equal(counted, 0, 'this thread counted nothing');
            assert.equal(got.code, 200);
            assert.deepEqual(noClock(got.body), noClock(here.body));
            assert.ok(Buffer.isBuffer(got.body));
            // asked again with the same catalog: the one it holds
            const again = await w.rowsGrid(ASK(['local:beta:q8']), { etag: '"e1"', body: Buffer.from('not json: it must not be parsed again') });
            assert.equal(noClock(again.body).rows[0].model, 'Beta Q8');
            // another catalog's ETag: it is handed that one
            const other = CATALOG(); other.models = other.models.slice(0, 1);
            const b2 = await w.rowsGrid(ASK(['local:gamma:q8']), { etag: '"e2"', body: Buffer.from(JSON.stringify(other)) });
            assert.match(noClock(b2.body).rows[0].error, /not a row of the current data/, 'the answer is for the catalog that was asked about');
            const bad = await w.rowsGrid({ ...ASK(), keep: ['no-such-facet'] }, { etag: '"e2"', body: Buffer.from(JSON.stringify(other)) });
            assert.equal(bad.code, 400); assert.match(JSON.parse(String(bad.body)).error, /facet/);
        } finally { clearInterval(keep); await w.stop(); }
    } finally { d.close(); }
});

test('the server\'s thread stays free while a 12-row answer takes 400 ms in the worker; the same work on this thread does stall it', async (t) => {
    const keep = setInterval(() => {}, 1000); t.after(() => clearInterval(keep));
    const file = standIn(`const until = Date.now() + 400; while (Date.now() < until) {} parentPort.postMessage({ id, ok: true, grid: { code: 200, etag: '"x"', body: Buffer.from('{"rows":[]}') } });`);
    const w = createCatalogWorker({ file, role: 'test' });
    t.after(() => w.stop());
    // the longest gap between two ticks of a 5 ms timer (perf_hooks' own histogram missed a stall that began in a microtask: measured)
    const measure = async (fn) => {
        let last = performance.now(), gap = 0;
        const iv = setInterval(() => { const n = performance.now(); gap = Math.max(gap, n - last - 5); last = n; }, 5);
        await new Promise((r) => setTimeout(r, 30));
        await fn(); await new Promise((r) => setTimeout(r, 30));
        clearInterval(iv); return gap;
    };
    await w.rowsGrid(ASK(), { etag: '"e"', body: Buffer.from('{}') });   // the thread itself has started
    const away = await measure(() => w.rowsGrid(ASK(Array.from({ length: 12 }, (_, i) => `r${i}`)), { etag: '"e"', body: Buffer.from('{}') }));
    assert.ok(away < 150, `event loop delayed ${away.toFixed(0)} ms by an answer the worker builds`);
    const here = await measure(async () => { await null; const until = Date.now() + 400; while (Date.now() < until) { /* the old code's place */ } });
    assert.ok(here > 350, `the same 400 ms here stalls it (${here.toFixed(0)} ms): the measure can see a stall`);
});

test('answerVia: the worker\'s answer; when it fails the same answer is built here, and the reason is told once', async (t) => {
    const keep = setInterval(() => {}, 1000); t.after(() => clearInterval(keep));
    const entry = { etag: '"e"', body: Buffer.from('{"models":[]}') };
    const warned = [];
    const local = async () => ({ code: 200, body: '{"here":1}', etag: '"h"' });
    const opt = (worker) => ({ worker, local, warn: (m) => warned.push(m) });
    const ok = { rowsGrid: async (ask, e) => ({ code: 200, body: Buffer.from('{"there":1}'), etag: '"t"', got: [ask.ids, e.etag] }) };
    assert.equal(String((await RG.answerVia(ASK(), entry, opt(ok))).body), '{"there":1}');
    const dead = { rowsGrid: async () => { throw new Error('catalog worker exited (3)'); } };
    assert.deepEqual(await RG.answerVia(ASK(), entry, opt(dead)), { code: 200, body: '{"here":1}', etag: '"h"' });
    assert.match(warned[0], /worker failed, building on the server thread: catalog worker exited \(3\)/);
    assert.equal((await RG.answerVia(ASK(), entry, opt(null))).body, '{"here":1}', 'no worker at all');
    // a real thread that dies, and one that never answers
    for (const [body, why] of [['process.exit(3);', /exited \(3\)/], ['return;', /no answer in/]]) {
        const w = createCatalogWorker({ file: standIn(body), role: 'test', timeoutMs: 300 });
        t.after(() => w.stop());
        warned.length = 0;
        assert.equal(String((await RG.answerVia(ASK(), entry, opt(w))).body), '{"here":1}');
        assert.match(warned[0], why);
    }
});

test('the route: no count, fit or catalog parse here; the kept answer and the 304 need no worker; a changed run or catalog asks again', async () => {
    const OB = require('../lib/officialboard'), real = OB.countEntry;
    const opts = {};
    const { get, handlers, asked } = await route(CATALOG(), opts);
    const n0 = asked.length;
    const body1 = await get(q(['local:alpha:q4']));
    assert.equal(body1.code, 200); assert.equal(asked.length, n0 + 1);
    OB.countEntry = () => { throw new Error('counted on the server thread'); };
    try {
        assert.equal((await get(q(['local:alpha:q4']))).body, body1.body, 'kept'); assert.equal(asked.length, n0 + 1, 'no worker for an unchanged question');
    } finally { OB.countEntry = real; }
    await get(q(['local:beta:q8'])); assert.equal(asked.length, n0 + 2, 'another question is asked');
    // two requests for one question in flight: one ask
    const [a, b] = await Promise.all([get(q(['local:gamma:q8'])), get(q(['local:gamma:q8']))]);
    assert.equal(a.body, b.body); assert.equal(asked.length, n0 + 3);
    // a run that lands while an answer is in flight: the new question is a new ask, not the old answer
    opts.slow = 120;
    const slow = get(q(['local:alpha:q4', 'local:beta:q8'])); await new Promise((r) => setTimeout(r, 30));   // its answer is in flight now
    const d = new (require('better-sqlite3'))(process.env.BENCH_DB); d.prepare("UPDATE runs SET indexed_at = '2026-12-01T00:00:00Z' WHERE battery = 'bat-1'").run(); d.close();
    const fresh = get(q(['local:alpha:q4', 'local:beta:q8']));
    await Promise.all([slow, fresh]);
    assert.equal(asked.length, n0 + 5, 'the question after the run is asked again, not given the answer in flight');
    void handlers;
});

// ------------------------------------------------------------------------------------------------ step 2: the official grid is a preset; Detailed
// Kyle 11-30: "I am thinking this might be the best way to look at the leaderboard and solve map in a 'detailed' view?"
const OFF_BOARD = (o = {}) => ({ current: 'official-v1', sets: { 'official-v1': { status: 'current', problems: ['a'], attempts: 3, cap_s: 7200 } },
    entries: [{ set: 'official-v1', id: 'p', label: 'P entry', row: 'local|alpha|q4|x', fresh_prefix: 'official-v1-p-', filter: { model_path_like: ['%alpha.gguf'] } }], ...o });
const OFF_GRID = { set: 'official-v1', title: 'Official runs', rows: [{ entry: 'p', model: 'Alpha', detail: 'cfg', arm: 'plain' }] };

test('the official grid is a preset of the rows view: the same answer, no rows with it, nothing else is a preset', async () => {
    const { get } = await route(CATALOG(), { board: OFF_BOARD(), grid: OFF_GRID });
    const a = await get('/api/official-grid'), b = await get('/api/rows-grid?preset=official');
    assert.deepEqual([a.code, b.code], [200, 200]);
    assert.deepEqual(noClock(b.body), noClock(a.body), 'identical to today\'s grid for the same entries');
    assert.ok(noClock(b.body).rows[0].cells.a.length, 'a grid with a counted attempt');
    assert.match((await get('/api/rows-grid?preset=nope')).json().error, /preset/);
    assert.match((await get('/api/rows-grid?preset=official&rows=local:alpha:q4')).json().error, /preset/);
    // no grid file: the preset says what the official grid says
    const none = await route(CATALOG(), { board: OFF_BOARD() });
    assert.deepEqual((await none.get('/api/rows-grid?preset=official')).json(), (await none.get('/api/official-grid')).json());
});

test('a Leaderboard row as a grid row: its official entry\'s own counted attempts, or its chosen config\'s batteries; strength is the Leaderboard\'s; nothing else resolves', async () => {
    const C = await import(require('url').pathToFileURL(path.join(__dirname, '..', 'ui', 'shared', 'curated.js')).href);
    const lb = await L(), OB = require('../lib/officialboard'), OG = require('../lib/officialgrid');
    const Database = require('better-sqlite3');
    const f = path.join(TMP, 'lb.sqlite'); fs.rmSync(f, { force: true });
    const { db, run } = fixture(f);
    try {
        run('official-v1-p-l2-pass1-a-1', 'a', { at: '2026-11-20T00:00:00Z' }); run('official-v1-p-l2-pass1-a-2', 'a', { at: '2026-11-21T00:00:00Z', status: 'fail' });
        run('bat-1', 'a', { at: '2026-11-22T00:00:00Z' }); run('bat-1', 'b', { at: '2026-11-22T00:00:00Z' });
        fs.writeFileSync(process.env.OFFICIAL_BOARD_FILE, JSON.stringify(OFF_BOARD()));
        const board = OB.load(process.env.OFFICIAL_BOARD_FILE), cat = CATALOG();
        cat.officialBoard = OB.compute(board, db, READ);
        const B = C.curatedBoard(cat), rowOf = (k) => B.rows.find((r) => r.fitKey === k);
        const prelim = B.rows.find((r) => r.kind === 'preliminary' && /Beta/.test(r.label));
        assert.ok(prelim, B.rows.map((r) => `${r.label} ${r.kind}`).join('; '));
        const ids = ['lb:official|p', `lb:${prelim.fitKey}`, 'lb:official|nobody', 'lb:config|x|y', 'lb:../../etc', 'lb:'];
        const { rows } = RG.resolveRows(ids, cat, lb, { view: VIEW, keep: KEEP, C, board });
        assert.deepEqual(rows.map((r) => r.kind), ['official', 'config', 'unknown', 'unknown', 'unknown', 'unknown']);
        assert.deepEqual([rows[1].dirs, rows[1].model, rows[1].configs], [['bat-4'], prelim.label, 1]);
        assert.equal(rows[0].entryDef.id, 'p');
        assert.equal(rows[1].strength.source, 'leaderboard-row'); assert.equal(rows[1].strength.strength, prelim.strength);
        assert.deepEqual([rows[1].strength.loW, rows[1].strength.hiW, rows[1].strength.rangeFrom], [prelim.lo, prelim.hi, prelim.rangeFrom]);
        if (rowOf('official|p')) assert.equal(rows[0].strength.strength, rowOf('official|p').strength);
        assert.deepEqual(rows.slice(2).map((r) => [r.dirs.length, r.strength, r.error]), Array(4).fill([0, null, 'not a row of the current data']));
        // without the modules a Leaderboard id is an unknown row, never a guess
        assert.equal(RG.resolveRows(['lb:official|p'], cat, lb, { view: VIEW, keep: KEEP }).rows[0].kind, 'unknown');
        assert.equal(rows[0].strength.source, 'leaderboard');
        // the cells: the entry's own counting, as the official grid's
        const g = RG.buildRowsGrid({ board, cfg: { rows: [] }, db, rows, readers: READ, catalog: cat, order: null, now: 1, keepProblem: RG.problemFilter(cat, lb) });
        const G = OG.buildGrid({ board, db, cfg: OG.normaliseConfig(OFF_GRID), readers: READ, now: 1, order: null, catalog: cat });
        assert.deepEqual(g.rows[0].cells.a, G.rows[0].cells.a, 'the official entry\'s box is the official grid\'s');
        assert.deepEqual([g.rows[0].official, g.rows[0].free], [{ label: 'P entry', set: 'official-v1' }, true]);
        assert.deepEqual(g.rows[1].cells.a, undefined); assert.equal(g.rows[1].counted, 0, 'that config has no run in this table');
    } finally { db.close(); }
});

test('the links: at most 12 rows and how many there were, a preset\'s address, the note over the grid', async () => {
    const { need } = require('./dash');
    const R = need('ui/shared/route.js');
    require('../ui/routes.js');
    const ids = Array.from({ length: 60 }, (_, i) => `local:m${i}`);
    const r = R.gridRoute(ids);
    assert.deepEqual([r.tab, r.page, r.rows.length, r.of], ['models', 'grid', 12, 60]);
    assert.deepEqual(R.gridRoute(ids.slice(0, 3)), { tab: 'models', page: 'grid', rows: ids.slice(0, 3) });
    assert.deepEqual(R.gridRoute(['lb:a', 'lb:a', null, '']), { tab: 'models', page: 'grid', rows: ['lb:a'] }, 'a repeat and an empty id are not rows');
    assert.equal(R.gridRoute([]), null);
    const h = R.format(r);
    assert.match(h, /\/~of=60$/); assert.deepEqual(R.parse(h), r); assert.equal(R.format(R.parse(h)), h);
    assert.deepEqual(R.parse('#results/grid/a/~of=zz'), { tab: 'models', page: 'grid', rows: ['a', '~of=zz'] }, 'only a number is a count');
    assert.deepEqual(R.parse('#results/grid/official'), { tab: 'models', page: 'official-grid' }, 'the official preset\'s other spelling');
    assert.equal(R.format({ tab: 'models', page: 'official-grid' }), '#results/official-grid', 'its own address is unchanged');
    const V = await ui('official/rows.js');
    assert.match(V.barHtml(ids.slice(0, 12), (x) => x, { of: 60 }), /60 rows on screen; the first 12 are shown/);
    assert.ok(!/first 12/.test(V.barHtml(ids.slice(0, 3), (x) => x, { of: null })));
});

test('the official page is the preset: it asks for it, falls back to the old address on a server without it, and keeps its comparison switch', async () => {
    const S = await ui('official/sources.js');
    const asked = [];
    const reply = (x) => async (u) => { asked.push(u); return x(u); };
    const ok = (b) => ({ ok: true, status: 200, json: async () => b });
    const src = S.officialSource({ fetcher: reply((u) => (u.includes('preset=official') ? ok({ rows: [], title: 'x' }) : ok({ rows: [] }))) });
    assert.deepEqual(await src.load(), { rows: [], title: 'x' });
    assert.deepEqual(asked, ['/api/rows-grid?preset=official']);
    assert.equal(typeof src.compare, 'function');
    asked.length = 0;
    const old = S.officialSource({ fetcher: reply((u) => (u.includes('rows-grid') ? { ok: false, status: 404, json: async () => ({}) } : ok({ rows: [{ entry: 'e' }] }))) });
    assert.deepEqual(await old.load(), { rows: [{ entry: 'e' }] });
    assert.deepEqual(asked, ['/api/rows-grid?preset=official', '/api/official-grid']);
    const dead = S.officialSource({ fetcher: async () => ({ ok: false, status: 500, json: async () => ({ error: 'boom' }) }) });
    await assert.rejects(dead.load(), /HTTP 500|boom/, 'a real failure is not hidden by the fallback');
    const no = S.officialSource({ fetcher: reply(() => ok({ error: 'no grid: logs/official-grid.json is missing' })) });
    await assert.rejects(no.load(), /no grid/);
});

test('an official row in the grid of any rows says what its boxes count, a Leaderboard row whose strength it is; its set\'s problems stay when the corpus drops one', async () => {
    const G = await ui('official/grid.js');
    const a = { n: 1, status: 'pass', solved: true, wall_s: 60, assertions: { passed: 1, total: 1 }, dir: 'b', file: 'a', started_at: '2026-11-01T00:00:00Z', fresh: true };
    const set = { id: 'rows', attempts: 3, problems: [{ id: 'a', task: 'a', level: 'L2' }], points: null, order: 'completed' };
    const row = { entry: 'k', model: 'Alpha', detail: 'cfg', free: true, kind: 'official', official: { label: 'P entry', set: 'official-v1' }, counted: 1, needed: null, passes: 1, problemsRun: 1, configs: 1, strength: { strength: 55, loW: 40, hiW: 70, lo: 41, hi: 69, widen: 1, source: 'leaderboard', n: 1 }, cells: { a: [a] }, running: {} };
    assert.match(G.panelHtml(row, set.problems[0], [a], set), /fresh \(an official run of this entry\)/);
    assert.ok(!/not an official count/.test(G.panelHtml(row, set.problems[0], [a], set)));
    const items = Object.fromEntries(G.infoItems(row, set, {}));
    assert.match(items['counted as'], /official attempts of "P entry" on official-v1: 1 fresh, 0 leveraged/);
    assert.match(G.strengthText(row.strength).title, /this entry's official row there/);
    assert.match(G.strengthText({ ...row.strength, source: 'leaderboard-row' }).title, /the Leaderboard's row for it/);
    // the official set's columns are the entry's, also one the active corpus no longer has (a retired task, a scrubbed name)
    const { db, run, board } = fixture();
    try {
        run('official-v1-p-l2-pass1-a-1', 'a'); run('official-v1-p-l2-pass1-b-1', 'b', { lvl: 'L3' });
        const b2 = OFF_BOARD({ sets: { 'official-v1': { status: 'current', problems: ['a', 'b@L3'], attempts: 3, cap_s: 7200 } } });
        fs.writeFileSync(process.env.OFFICIAL_BOARD_FILE, JSON.stringify(b2));
        const bd = require('../lib/officialboard').load(process.env.OFFICIAL_BOARD_FILE);
        const r = [{ id: 'lb:official|p', kind: 'official', model: 'P', dirs: [], entryDef: bd.entries[0], strength: null }];
        const g = rowsFor({ board: bd, db, rows: r, keepProblem: (id) => id === 'a' });
        assert.deepEqual(Object.keys(g.rows[0].cells).sort(), ['a', 'b@L3']);
    } finally { db.close(); }
});
