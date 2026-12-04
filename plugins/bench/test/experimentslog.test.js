'use strict';
// THE EXPERIMENTS' UPDATE LOG (2026-12-03). Kyle 12-03: "your stream of updates on experiments--you should write them there in a
// scrollable log with timestamps. and i thought the experiments tab was in the lab...?" lib/experiments.js (loadLog, appendLog),
// tools/experiments-log.js (the CLI), routes/experiments.js (the log in GET /api/experiments), ui/benchmarks/experiments.js (the
// panels), ui/routes.js (#lab/experiments; the old addresses redirect). Synthetic names only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'explog-'));
process.env.OFFICIAL_ORDER_FILE = path.join(TMP, 'no-order.json');
process.env.BENCH_DB = path.join(TMP, 'bench.sqlite');
process.env.OFFICIAL_BOARD_FILE = path.join(TMP, 'official-board.json');
process.env.OFFICIAL_GRID_FILE = path.join(TMP, 'official-grid.json');
process.env.EXPERIMENTS_FILE = path.join(TMP, 'experiments.json');
process.env.EXPERIMENTS_LOG_FILE = path.join(TMP, 'experiments-log.jsonl');
test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));
const X = require('../lib/experiments');

const REG = { experiments: [
    { id: 'e-run', title: 'Running one', status: 'running', question: 'Q', method: 'M', grid: { arms: [{ label: 'A', battery_like: ['arm-a-%'] }] } },
    { id: 'e-done', title: 'Done one', status: 'done', question: 'Q', method: 'M', grid: null },
] };
const line = (o) => JSON.stringify(o) + '\n';

test('the log: one JSON object per line, newest first (a tie: the later line first); malformed lines skipped and counted; unknown ids kept apart as other', () => {
    const f = path.join(TMP, 'a.jsonl');
    fs.writeFileSync(f, line({ at: '2026-12-03T09:00:00Z', id: 'e-run', text: 'first', by: 'claude' })
        + '{not json\n' + '\n'
        + line({ at: 'yesterday', id: 'e-run', text: 'bad time' })
        + line({ at: '2026-12-03T09:05:00Z', id: 'e-run', text: '' })
        + line({ at: '2026-12-03T09:05:00Z', text: 'no id' })
        + line({ at: '2026-12-03T10:00:00Z', id: 'e-done', text: 'two\nlines', by: 'kyle' })
        + line({ at: '2026-12-03T09:00:00Z', id: 'e-run', text: 'same time, later line' })
        + line({ at: '2026-12-03T11:00:00Z', id: 'gone', text: 'an id the registry lacks', by: 'helper-x' })
        + line([1, 2]) + line({ at: '2026-12-03T08:00:00Z', id: 'e-run', text: 'x', by: 42 }));
    const L = X.loadLog(f);
    assert.equal(L.skipped, 6, 'bad JSON, a bad time, an empty text, no id, an array, a by that is not text');
    assert.deepEqual(L.entries.map((e) => e.text), ['an id the registry lacks', 'two\nlines', 'same time, later line', 'first']);
    assert.deepEqual(L.entries[1], { at: '2026-12-03T10:00:00.000Z', id: 'e-done', text: 'two\nlines', by: 'kyle' });
    const v = X.logView(L, X.normalise(REG), { cap: 1 });
    assert.deepEqual(Object.keys(v.byId).sort(), ['e-done', 'e-run']);
    assert.deepEqual([v.byId['e-run'].count, v.byId['e-run'].entries.map((e) => e.text)], [2, ['same time, later line']], 'capped, the count says how many');
    assert.deepEqual(v.other.entries.map((e) => [e.id, e.text]), [['gone', 'an id the registry lacks']]);
    assert.equal(v.skipped, 6); assert.equal(v.count, 4);
    assert.equal(X.loadLog(f), L, 'kept until the file changes');
    assert.deepEqual(X.loadLog(path.join(TMP, 'none.jsonl')), { entries: [], skipped: 0, missing: true });
});

test('appending: the id must be in the registry, the text must be text; one line added, nothing before it touched', () => {
    fs.writeFileSync(process.env.EXPERIMENTS_FILE, JSON.stringify(REG));
    const f = path.join(TMP, 'b.jsonl');
    fs.writeFileSync(f, line({ at: '2026-12-03T09:00:00Z', id: 'e-run', text: 'before', by: 'kyle' }).trimEnd());   // a last line without its newline
    assert.throws(() => X.appendLog({ id: 'no-such', text: 'x', file: f }), /no experiment no-such/);
    assert.throws(() => X.appendLog({ id: 'e-run', text: '   ', file: f }), /text/);
    assert.throws(() => X.appendLog({ id: 'e-run', text: 'x', by: 'a b\nc', file: f }), /by/);
    assert.throws(() => X.appendLog({ id: 'e-run', text: 'x', at: 'soon', file: f }), /at/);
    const o = X.appendLog({ id: 'e-run', text: 'after\nwith a break', file: f, now: Date.parse('2026-12-03T09:40:00.123Z') });
    assert.deepEqual(o, { at: '2026-12-03T09:40:00Z', id: 'e-run', text: 'after\nwith a break', by: 'claude' });
    X.appendLog({ id: 'e-done', text: 'third', by: 'kyle', at: '2026-12-03T08:00:00Z', file: f });
    const lines = fs.readFileSync(f, 'utf8').split('\n');
    assert.equal(lines.length, 4); assert.equal(lines[3], '');
    assert.deepEqual(JSON.parse(lines[0]).text, 'before', 'the earlier line is untouched (its missing newline supplied before ours)');
    assert.deepEqual(JSON.parse(lines[1]), o); assert.equal(JSON.parse(lines[2]).at, '2026-12-03T08:00:00Z');
});

test('summaries: a log entry may carry a one-line summary (alone or with its text); appending one also sets the experiment\'s current summary in the registry, atomically, its formatting kept', () => {
    const L = X.parseLog(line({ at: '2026-12-03T09:00:00Z', id: 'e-run', text: 'details', summary: 'B3 looks weaker than B2,\n  too early to tell', by: 'claude' })
        + line({ at: '2026-12-03T09:10:00Z', id: 'e-run', summary: 'only a summary' }) + line({ at: '2026-12-03T09:20:00Z', id: 'e-run', text: 'x', summary: 7 }) + line({ at: '2026-12-03T09:30:00Z', id: 'e-run', text: '', summary: '' }));
    assert.equal(L.skipped, 2, 'a summary that is not text, and an entry with neither text nor summary');
    assert.deepEqual(L.entries.map((e) => [e.summary || null, e.text]), [['only a summary', ''], ['B3 looks weaker than B2, too early to tell', 'details']]);
    const reg = path.join(TMP, 'sum-reg.json'), log = path.join(TMP, 'sum.jsonl');
    fs.writeFileSync(reg, JSON.stringify({ experiments: [{ id: 'e-run', title: 'Running one', status: 'running', question: 'Q', unknownField: [1, 2] }, { id: 'e-done', title: 'Done one', status: 'done' }] }, null, 2) + '\n');
    const o = X.appendLog({ id: 'e-run', text: 'the details', summary: 'an 80% chance the first run was lucky', file: log, registryFile: reg, now: Date.parse('2026-12-03T10:00:00Z') });
    assert.deepEqual(o, { at: '2026-12-03T10:00:00Z', id: 'e-run', text: 'the details', by: 'claude', summary: 'an 80% chance the first run was lucky' });
    const r = JSON.parse(fs.readFileSync(reg, 'utf8'));
    assert.deepEqual(r.experiments[0], { id: 'e-run', title: 'Running one', status: 'running', question: 'Q', unknownField: [1, 2], summary: 'an 80% chance the first run was lucky', summary_at: '2026-12-03T10:00:00Z' }, 'every other field kept');
    assert.deepEqual(r.experiments[1], { id: 'e-done', title: 'Done one', status: 'done' });
    assert.match(fs.readFileSync(reg, 'utf8'), /^\{\n  "experiments": \[\n    \{\n      "id"/, '2-space JSON');
    assert.deepEqual(fs.readdirSync(TMP).filter((f) => f.startsWith('sum-reg.json.')), [], 'no temporary file left');
    X.appendLog({ id: 'e-done', summary: 'a summary alone', file: log, registryFile: reg });
    assert.equal(JSON.parse(fs.readFileSync(reg, 'utf8')).experiments[1].summary, 'a summary alone');
    assert.throws(() => X.appendLog({ id: 'e-run', text: '', summary: '', file: log, registryFile: reg }), /text or a summary/);
    assert.throws(() => X.appendLog({ id: 'e-run', summary: 'x'.repeat(401), file: log, registryFile: reg }), /summary/);
});

test('the CLI: --id and the text (or stdin); a bad id is refused with nothing written; the line is printed', () => {
    fs.writeFileSync(process.env.EXPERIMENTS_FILE, JSON.stringify(REG));
    const f = process.env.EXPERIMENTS_LOG_FILE;
    fs.rmSync(f, { force: true });
    const cli = path.join(__dirname, '..', 'tools', 'experiments-log.js');
    const run = (args, input) => spawnSync(process.execPath, [cli, ...args], { input, encoding: 'utf8', env: process.env });
    const bad = run(['--id', 'no-such', 'hello']);
    assert.notEqual(bad.status, 0); assert.match(bad.stderr, /no experiment no-such/); assert.ok(!fs.existsSync(f), 'nothing written');
    const a = run(['--id', 'e-run', 'one', 'two']);
    assert.equal(a.status, 0, a.stderr); assert.equal(JSON.parse(a.stdout).text, 'one two');
    const b = run(['--id', 'e-done', '--by', 'kyle'], 'from\nstdin\n');
    assert.equal(b.status, 0, b.stderr);
    const got = fs.readFileSync(f, 'utf8').trim().split('\n').map((x) => JSON.parse(x));
    assert.deepEqual(got.map((x) => [x.id, x.text, x.by]), [['e-run', 'one two', 'claude'], ['e-done', 'from\nstdin', 'kyle']]);
    fs.writeFileSync(process.env.EXPERIMENTS_FILE, JSON.stringify(REG));
    const c = run(['--id', 'e-run', '--summary', 'a one-line takeaway']);
    assert.equal(c.status, 0, c.stderr); assert.deepEqual([JSON.parse(c.stdout).summary, JSON.parse(c.stdout).text], ['a one-line takeaway', '']);
    assert.equal(JSON.parse(fs.readFileSync(process.env.EXPERIMENTS_FILE, 'utf8')).experiments[0].summary, 'a one-line takeaway', 'the registry\'s current summary');
    assert.notEqual(run(['--id', 'e-run']).status, 0, 'no text: refused');
    assert.notEqual(run(['hello']).status, 0, 'no id: refused');
});

test('GET /api/experiments carries each experiment\'s log (newest first, with its count) and the unknown ids as other; a new line is seen at once, without counting the arms again', async () => {
    fs.rmSync(process.env.BENCH_DB, { force: true });
    const Database = require('better-sqlite3');
    const db = new Database(process.env.BENCH_DB);
    db.exec(`CREATE TABLE runs (result_path TEXT, battery TEXT, task TEXT, prompt_level TEXT, status TEXT, wall_s REAL, timeout_s REAL, started_at TEXT, launch_command TEXT, model_path TEXT, n_ctx INTEGER, excluded INTEGER, build_info TEXT, runner TEXT, runner_model TEXT,
        tokens_in INTEGER, tokens_out INTEGER, tool_calls INTEGER, assertions_passed INTEGER, assertions_total INTEGER, indexed_at TEXT);
        CREATE TABLE queue_items (id INTEGER PRIMARY KEY, lane TEXT, position REAL, status TEXT, kind TEXT, label TEXT, runner TEXT, model TEXT, launch_cmd TEXT, env_json TEXT, tasks_json TEXT, resolved_tasks_json TEXT, task_source_json TEXT, started_at TEXT, result_dir TEXT, updated_at TEXT);
        CREATE TABLE queue_lanes (lane TEXT PRIMARY KEY, paused INTEGER NOT NULL DEFAULT 0);`);
    db.prepare("INSERT INTO runs VALUES ('results/arm-a-1/p1.json','arm-a-1','p1','L2','pass',60,7200,'2026-12-01T00:00:00Z','x','/m/a.gguf',4096,0,'b','opencode',null,1,1,1,1,1,'i')").run();
    db.close();
    fs.writeFileSync(process.env.OFFICIAL_BOARD_FILE, JSON.stringify({ current: 's', sets: { s: { problems: ['p1'] } }, entries: [] }));
    fs.writeFileSync(process.env.EXPERIMENTS_FILE, JSON.stringify(REG));
    fs.writeFileSync(process.env.EXPERIMENTS_LOG_FILE, line({ at: '2026-12-03T09:00:00Z', id: 'e-run', text: 'old', by: 'claude' }) + line({ at: '2026-12-03T09:30:00Z', id: 'gone', text: 'lost id' }) + 'junk\n');
    const handlers = {}, ctx = { route: ({ method, path: p, handle }) => { handlers[`${method} ${p}`] = handle; } };
    const entry = { etag: '"e1"', body: Buffer.from(JSON.stringify({ models: [], allTaskIds: ['p1'], diagnosticTaskIds: [] })) };
    let asks = 0;
    const state = { catalog: () => ({ get: async () => ({ entry }) }), experiments: async (query) => {
        asks++;
        const d = new Database(process.env.BENCH_DB, { readonly: true });
        try { return await X.answer(query, { db: d, readers: { readResult: () => null, members: () => null }, order: null }); } finally { d.close(); }
    } };
    require('../routes/experiments')(ctx, state);
    const get = (url) => new Promise((resolve) => { const res = { writeHead(c) { this.code = c; }, end(b) { resolve({ code: this.code, json: JSON.parse(String(b)) }); } }; handlers[`GET ${url.split('?')[0]}`]({ url, headers: {} }, res); });
    const a = (await get('/api/experiments')).json;
    const run = a.experiments.find((e) => e.id === 'e-run');
    assert.deepEqual([run.log.count, run.log.entries.map((e) => e.text)], [1, ['old']]);
    assert.deepEqual(a.experiments.find((e) => e.id === 'e-done').log, { count: 0, entries: [] });
    assert.deepEqual(a.log.other.entries.map((e) => e.id), ['gone']); assert.equal(a.log.skipped, 1);
    const n = asks;
    fs.appendFileSync(process.env.EXPERIMENTS_LOG_FILE, line({ at: '2026-12-03T10:00:00Z', id: 'e-run', text: 'new', by: 'kyle' }));
    const b = (await get('/api/experiments')).json;
    assert.deepEqual(b.experiments.find((e) => e.id === 'e-run').log.entries.map((e) => e.text), ['new', 'old']);
    fs.appendFileSync(process.env.EXPERIMENTS_LOG_FILE, line({ at: '2026-12-03T11:00:00Z', id: 'e-run', summary: 'the latest takeaway', text: '' }));
    const c = (await get('/api/experiments')).json.experiments.find((e) => e.id === 'e-run');
    assert.deepEqual([c.summary, c.summary_at], ['the latest takeaway', '2026-12-03T11:00:00.000Z'], 'a summary in the log newer than the registry\'s is the current one');
    assert.equal(asks, n, 'the arms were not counted again for a log line');
});

// ------------------------------------------------------------------------------------------------ the page and its address
test('the address: #lab/experiments is a Lab view; #results/experiments and #bench/codebench/experiments open it', () => {
    const { need } = require('./dash');   // the LL-Dash checkout under test
    const R = need('ui/shared/route.js');
    require('../ui/routes.js');
    {
        const home = (h) => R.format(R.resolve(R.parse(h), null));
        assert.equal(home('#lab/experiments'), '#lab/experiments');
        assert.equal(home('#results/experiments'), '#lab/experiments');
        assert.equal(home('#models/experiments'), '#lab/experiments');
        assert.equal(home('#bench/codebench/experiments'), '#lab/experiments');
        assert.ok(!R.RESULT_PAGES.includes('experiments'));
        assert.ok(R.LAB_BASE.includes('experiments'));
        assert.equal(R.format(R.resolve(R.parse('#lab'), { labView: 'experiments' })), '#lab/experiments');
    }
});

let uiDir = null;
async function ui(rel) {
    if (!uiDir) {
        uiDir = fs.mkdtempSync(path.join(TMP, 'ui-'));
        fs.cpSync(path.join(__dirname, '..', 'ui'), uiDir, { recursive: true });
        fs.writeFileSync(path.join(uiDir, 'package.json'), '{"type":"module"}');
    }
    return import(require('url').pathToFileURL(path.join(uiDir, rel)).href);
}

test('the page: an "all experiments" log above the cards (each entry tagged with its experiment, a link to it); each experiment\'s page its own log (newest first, local time and age, escaped, scrolling); the other ids on a page of their own', async () => {
    const { parseHTML } = require('linkedom');
    const { window, document } = parseHTML('<!doctype html><html><head></head><body><div id="r"></div></body></html>');
    globalThis.window = window; globalThis.document = document;
    globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
    const now = Date.now(), iso = (msAgo) => new Date(now - msAgo).toISOString();
    const list = { experiments: [
        { id: 'e-run', title: 'Running one', status: 'running', question: 'Q', method: 'M', findings: '', links: [], errors: [], grid: null, counts: null, summary: 'B looks stronger, too early to tell',
            log: { count: 3, entries: [{ at: iso(5 * 60e3), id: 'e-run', text: 'newest <b>x</b>\nline two', by: 'claude', summary: 'leaning B' }, { at: iso(3 * 3600e3), id: 'e-run', text: 'older', by: 'kyle' }] } },
        { id: 'e-done', title: 'Done one', status: 'done', question: 'Q2', method: 'M2', findings: '', links: [], errors: [], grid: null, counts: null, log: { count: 0, entries: [] } },
    ], errors: [], log: { other: { count: 1, entries: [{ at: iso(60e3), id: 'gone', text: 'lost', by: 'claude' }] }, skipped: 2 } };
    globalThis.fetch = async (u) => ({ ok: true, status: 200, json: async () => structuredClone(String(u).startsWith('/api/experiments') ? list : { rows: [] }), headers: { get: () => null } });
    let v = null;
    try {
        const V = await ui('benchmarks/experiments.js');
        assert.equal(V.ageText(5 * 60e3), '5 min ago'); assert.equal(V.ageText(3 * 3600e3), '3 h ago'); assert.equal(V.ageText(30e3), 'just now'); assert.equal(V.ageText(50 * 3600e3), '2 d ago');
        const root = document.getElementById('r');
        v = V.createExperimentsView(root, {});
        await v.show(null); await new Promise((r) => setTimeout(r, 20));
        const all = root.querySelector('[data-all-log]');
        const tags = [...all.querySelectorAll('a[data-goto]')];
        assert.deepEqual(tags.map((x) => x.dataset.goto), ['other', 'e-run', 'e-run'], 'newest first over every experiment; the unknown id under other');
        assert.deepEqual(tags.map((x) => x.getAttribute('href')), ['#lab/experiments/other', '#lab/experiments/e-run', '#lab/experiments/e-run']);
        assert.match(all.textContent, /Running one/); assert.match(all.textContent, /5 min ago/);
        assert.equal(all.querySelector('[data-entry-summary]').textContent, 'leaning B', 'the stream shows the summary in bold first');
        assert.ok(all.querySelector('[data-entry-summary]').tagName === 'B');
        assert.match(root.querySelector('[data-exp="e-run"] [data-summary]').textContent, /B looks stronger, too early to tell/, 'the card: its current summary under the title');
        assert.match(root.textContent, /2 malformed log lines skipped/);
        assert.equal(root.querySelector('[data-exp="other"]').getAttribute('href'), '#lab/experiments/other');
        await v.show('e-run');
        const panel = root.querySelector('[data-log]');
        assert.ok(/max-height:\s*14rem/.test(panel.getAttribute('style') || '') && panel.getAttribute('class').includes('overflow-y-auto'), 'a fixed height that scrolls (inline: the vendored CSS has no max-h-56)');
        assert.match(panel.innerHTML, /newest &lt;b&gt;x&lt;\/b&gt;/); assert.match(panel.textContent, /older/); assert.ok(panel.textContent.indexOf('newest') < panel.textContent.indexOf('older'));
        assert.match(panel.textContent, /2 of 3 shown/);
        assert.match(root.querySelector('[data-summary]').textContent, /B looks stronger/, 'the current summary under the title');
        assert.equal(panel.querySelector('li [data-entry-summary]').textContent, 'leaning B');
        await v.show('e-done');
        assert.match(root.querySelector('[data-log]').textContent, /No updates logged yet/);
        await v.show('other');
        assert.match(root.querySelector('[data-log]').textContent, /lost/);
    } finally { if (v) v.stop(); delete globalThis.window; delete globalThis.document; delete globalThis.localStorage; delete globalThis.fetch; }
});
