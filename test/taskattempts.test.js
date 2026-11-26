// The task page's run list (Kyle, 2026-10-27: "clicking on the rows of the attempts on the task page should ideally open up
// the data we would have seen on the completed task during the live run (transcript, stats, etc)" and "the task page should
// include the odds of success for each attempt in those rows"): lib/codebench.js listTaskRuns (GET /api/codebench/attempts),
// ui/models/task.js runsByGroup / rowChance and the "Every run of it" card, whose lines open Live on one run (ctx.openRun).
// Synthetic task ids and results only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseHTML } = require('linkedom');

const result = (pl, status, extra = {}) => ({ task: 'fix-a', runner: 'opencode', status,
    manifest: { runner: 'opencode', ...(pl ? { prompt_level: pl } : {}), timeout_s: 7200 },
    run: { wall_s: 120, tokens_in: 5000, tokens_out: 900, tool_calls: 7, ...(extra.run || {}) },
    score: { solved: status === 'pass', ...(extra.score || {}) } });

function resultsRoot(t, files) {
    const C = require('../plugins/bench/lib/codebench') /* TRANSITIONAL-BENCH */;
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'taskattempts-'));
    t.after(() => { fs.rmSync(root, { recursive: true, force: true }); C._resetForTests(); C.configure({}); });
    fs.mkdirSync(path.join(root, 'tasks', 'r', 'fix-a'), { recursive: true });
    fs.writeFileSync(path.join(root, 'tasks', 'r', 'fix-a', 'task.yaml'), 'id: fix-a\n');
    for (const [dir, file, data] of files) {
        fs.mkdirSync(path.join(root, 'results', dir), { recursive: true });
        fs.writeFileSync(path.join(root, 'results', dir, file), JSON.stringify(data));
    }
    C._resetForTests(); C.configure({ root, python: 'python3' });
    return { C, root };
}

test('listTaskRuns: every run of the problem by dir + result file, its level only, INVALID- left out, excluded and unfinished marked', (t) => {
    const BONUS = { extra: { ran_any: true, all: true, passed: 2, total: 2, cases: [] } };
    const { C, root } = resultsRoot(t, [
        ['b-l2', 'fix-a.json', result('L2', 'pass', { score: BONUS })],
        ['b-l2', 'fix-a__r2.json', result('L2', 'fail')],
        ['b-l2', 'fix-b.json', { ...result('L2', 'pass'), task: 'fix-b' }],
        ['b-l3', 'fix-a.json', result('L3+careful-tone', 'fail')],
        ['b-ovf', 'fix-a.json', result(null, 'OVERFLOW')],
        ['b-unf', 'fix-a.json', result('L2', 'fail', { run: { unfinished: { ending: 'question', question: 'which one?' } } })],
        ['INVALID-b', 'fix-a.json', result('L2', 'pass')],
    ]);
    const runs = C.listTaskRuns('fix-a', root);
    assert.deepEqual(runs.map((r) => `${r.dir}/${r.task}#${r.run}`), ['b-l2/fix-a#1', 'b-l2/fix-a__r2#2', 'b-ovf/fix-a#1', 'b-unf/fix-a#1']);
    const [a, b, ovf, unf] = runs;
    assert.equal(a.status, 'pass'); assert.equal(a.solved, true); assert.equal(a.excluded, false); assert.equal(a.held, null);
    assert.equal(a.wall_s, 120); assert.equal(a.tokens_in, 5000); assert.equal(a.tokens_out, 900); assert.equal(a.tool_calls, 7);
    assert.equal(b.status, 'fail');
    assert.equal(ovf.status, 'OVERFLOW'); assert.equal(ovf.excluded, true);
    assert.equal(unf.held, 'unfinished');
    // the L3 problem is its own: only its L3 run
    assert.deepEqual(C.listTaskRuns('fix-a@L3', root).map((r) => `${r.dir}/${r.task}`), ['b-l3/fix-a']);
    // the +bonus problem: the runs whose bonus test ran, by the parent's file, with the bonus test's own outcome
    const bonus = C.listTaskRuns('fix-a+bonus', root);
    assert.deepEqual(bonus.map((r) => `${r.dir}/${r.task}:${r.status}`), ['b-l2/fix-a:pass']);
    assert.equal(bonus[0].wall_s, 120, 'one run: its own cost');
    // listTaskCases (the same problem rules) still needs per-case results and leaves held runs out
    assert.deepEqual(C.listTaskCases('fix-a', root), []);
    assert.throws(() => C.listTaskRuns('../x', root), /bad task name/);
});

test('runsByGroup: a run goes to the row whose config ran the problem in its dir; oldest first; the rest in `none`', async () => {
    const { runsByGroup } = await import('../plugins/bench/ui/models/task.js');
    const g = (key, members) => ({ key, members, dirs: members.flatMap((x) => x.c.dirs) });
    const groups = [
        g('g1', [{ c: { dirs: ['d1', 'shared'], tasks: { 'other-task': {} } } }]),
        g('g2', [{ c: { dirs: ['d2', 'shared'], tasks: { 'fix-a': {} } } }]),
        g('g3', [{ c: { dirs: ['d3'], unfinished: { 'fix-a': { n: 1 } } } }]),
    ];
    const runs = [{ dir: 'd2', task: 'fix-a__r2', run: 2, ran_at: 30 }, { dir: 'shared', task: 'fix-a', run: 1, ran_at: 10 },
        { dir: 'd1', task: 'fix-a', run: 1, ran_at: 5 }, { dir: 'd3', task: 'fix-a', run: 1, ran_at: 1 }, { dir: 'elsewhere', task: 'fix-a', run: 1 }];
    const { byKey, none } = runsByGroup(runs, groups, 'fix-a');
    assert.deepEqual(byKey.get('g2').map((r) => `${r.dir}/${r.task}`), ['shared/fix-a', 'd2/fix-a__r2'], 'the shared dir goes to the config that ran fix-a');
    assert.deepEqual(byKey.get('g1').map((r) => r.dir), ['d1'], 'a dir only one row has is that row\'s');
    assert.deepEqual(byKey.get('g3').map((r) => r.dir), ['d3']);
    assert.deepEqual(none.map((r) => r.dir), ['elsewhere']);
    // groups with no members (a test fixture, an old catalog): their own dirs
    assert.deepEqual([...runsByGroup(runs, [{ key: 'x', dirs: ['d1'] }], 'fix-a').byKey.get('x')].map((r) => r.dir), ['d1']);
});

test('rowChance: pSolve at the row\'s fitted ability; null without a Map fit, an ability or the problem', async () => {
    const { rowChance, chanceTitle } = await import('../plugins/bench/ui/models/task.js');
    const adj = new Map([['g1', { theta: 1.2, strength: 61.5, n: 40 }], ['g2', { theta: null }]]);
    adj.taskDifficulty = new Map([['fix-a', 0.4], ['fix-a@L3', 1.1]]); adj.meanB = 0.1; adj.taskDiscrimination = new Map([['fix-a@L3', 1.5]]);
    const sig = (z) => 1 / (1 + Math.exp(-z));
    const c = rowChance(adj, 'g1', 'fix-a');
    assert.ok(Math.abs(c.p - sig(1.2 - 0.5)) < 1e-12, String(c.p));
    assert.equal(c.strength, 61.5); assert.equal(c.n, 40);
    assert.ok(Math.abs(rowChance(adj, 'g1', 'fix-a@L3').p - sig(1.5 * (1.2 - 1.2))) < 1e-12, 'the level problem is its own, with its discrimination');
    assert.equal(rowChance(adj, 'g2', 'fix-a'), null, 'no ability');
    assert.equal(rowChance(adj, 'nope', 'fix-a'), null, 'no row');
    assert.equal(rowChance(adj, 'g1', 'diag-x'), null, 'not in the fit');
    assert.equal(rowChance({ taskDifficulty: adj.taskDifficulty }, 'g1', 'fix-a'), null, 'a plain-object fit (older callers) has no rows');
    assert.equal(rowChance(null, 'g1', 'fix-a'), null);
    assert.match(chanceTitle(c, 'Model One', 'fix-a'), /^chance of a pass predicted by the current fit: 67% for Model One on fix-a \(strength 61\.5 over 40 scored tasks\)/);
    assert.match(chanceTitle(null, 'Model One', 'diag-x', { diagnostic: true }), /diagnostic task is not in the fit/);
    assert.match(chanceTitle(c, 'M', 'fix-a@L3', { unscored: true }), /not scored yet/);
});

function page(t, fetchImpl) {
    const { document, window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
    const had = { document: globalThis.document, window: globalThis.window, fetch: globalThis.fetch };
    globalThis.document = document; globalThis.window = window; globalThis.fetch = fetchImpl;
    t.after(() => { Object.assign(globalThis, had); });
    return document;
}
const tick = () => new Promise((r) => setTimeout(r, 20));
const tk = (credit, attempts = 1) => ({ status: credit ? 'pass' : 'fail', solved: !!credit, excluded: false, credit, attempts, passes: Math.round(credit * attempts), wall_s: 100 });
function taskCtx(over = {}) {
    const catalog = { taskTotal: 1, allTaskIds: ['fix-q'], taskMeta: { 'fix-q': { repo: 'r', category: [] } } };
    const gs = [
        { key: 'g1', m: { key: 'm1', display: 'Model One' }, c: {}, members: [{ m: { key: 'm1', display: 'Model One' }, c: { dirs: ['d1'], tasks: { 'fix-q': {} } } }], dirs: ['d1'], tasks: { 'fix-q': tk(0.5, 2) }, q: { attempted: 1 } },
        { key: 'g2', m: { key: 'm2', display: 'Model Two' }, c: {}, members: [{ m: { key: 'm2', display: 'Model Two' }, c: { dirs: ['d2'], tasks: { 'fix-q': {} } } }], dirs: ['d2'], tasks: { 'fix-q': tk(0) }, q: { attempted: 1 } },
    ];
    const adj = new Map([['g1', { theta: 1, strength: 60, n: 30 }]]);
    adj.taskDifficulty = new Map([['fix-q', 0]]); adj.meanB = 0; adj.taskDiscrimination = new Map();
    adj.taskDifficulty100 = new Map([['fix-q', 40]]); adj.taskPoints = new Map([['fix-q', 1]]);
    const opened = [];
    return { opened, ctx: { id: 'fix-q', catalog, groups: gs, adj, rows: 'all', setRows() {}, detailHtml: () => '', openModel() {}, openTask() {}, onBack() {},
        openRun: (dir, task) => opened.push(`${dir}/${task}`), ...over } };
}
const RUNS = [{ dir: 'd1', task: 'fix-q', run: 1, status: 'pass', solved: true, excluded: false, wall_s: 90, tokens_in: 12000, tokens_out: 800, tool_calls: 9, ran_at: 1000, held: null },
    { dir: 'd1', task: 'fix-q__r2', run: 2, status: 'fail', solved: false, excluded: false, wall_s: 300, tokens_in: 2500000, tokens_out: 4000, tool_calls: 30, ran_at: 2000, held: null },
    { dir: 'd2', task: 'fix-q', run: 1, status: 'KILLED', solved: false, excluded: true, wall_s: 10, tokens_in: null, tokens_out: null, tool_calls: null, ran_at: 500, held: null }];
const serve = (runs) => async (url) => {
    if (String(url).startsWith('/api/codebench/attempts?task=fix-q')) return { ok: true, status: 200, json: async () => ({ task: 'fix-q', runs }) };
    return { ok: false, status: 404, json: async () => ({ error: 'no server here' }), text: async () => '' };
};

test('task page: one line per run under its row, the row\'s chance on each, a click opens that run (dir + result file)', async (t) => {
    const document = page(t, serve(RUNS));
    const { renderTask } = await import('../plugins/bench/ui/models/task.js');
    const { ctx, opened } = taskCtx();
    const root = document.getElementById('root');
    renderTask(root, ctx);
    await tick();
    const lines = [...root.querySelectorAll('#mt-runs tr[data-run-dir]')];
    assert.deepEqual(lines.map((tr) => `${tr.getAttribute('data-run-dir')}/${tr.getAttribute('data-run-task')}`), ['d1/fix-q', 'd1/fix-q__r2', 'd2/fix-q'],
        'the board\'s order (a partial pass before a fail), oldest run first within a row');
    const chance = (tr) => tr.querySelector('td:nth-child(4)').textContent.trim();
    assert.deepEqual(lines.map(chance), ['73%', '73%', '—'], 'sigmoid(1 - 0) = 73% for Model One; Model Two has no ability in the fit');
    assert.match(lines[0].querySelector('td:nth-child(4) span').getAttribute('title'), /chance of a pass predicted by the current fit/);
    assert.match(lines[1].textContent, /2\.5M \/ 4k/);
    assert.match(lines[2].textContent, /not counted/, 'an excluded run is listed, marked');
    lines[1].dispatchEvent(new window.Event('click'));
    assert.deepEqual(opened, ['d1/fix-q__r2']);
    // the board carries the same chance per row
    const board = root.querySelector('#mt-board').textContent;
    assert.match(board, /chance/); assert.match(board, /73%/);
});

test('task page: a dashboard without the route says the list comes with a restart; without openRun the lines are not links', async (t) => {
    // each case its own problem id: the page caches a run list per problem for a minute
    const reroute = (id) => (o) => ({ ...o, id, catalog: { taskTotal: 1, allTaskIds: [id], taskMeta: { [id]: { repo: 'r', category: [] } } },
        groups: o.groups.map((g) => ({ ...g, tasks: { [id]: g.tasks['fix-q'] }, members: g.members.map((x) => ({ ...x, c: { ...x.c, tasks: { [id]: {} } } })) })) });
    let document = page(t, async () => ({ ok: false, status: 404, json: async () => ({ error: 'unknown codebench route' }), text: async () => '' }));
    const { renderTask } = await import('../plugins/bench/ui/models/task.js');
    let root = document.getElementById('root');
    renderTask(root, reroute('fix-r')(taskCtx().ctx));
    await tick();
    assert.match(root.querySelector('#mt-runs').textContent, /not available: unknown codebench route .*restart/);
    assert.equal(root.querySelectorAll('#mt-runs tr[data-run-dir]').length, 0);

    document = page(t, async (url) => (String(url).startsWith('/api/codebench/attempts?task=fix-s')
        ? { ok: true, status: 200, json: async () => ({ task: 'fix-s', runs: RUNS.map((r) => ({ ...r, task: r.task.replace('fix-q', 'fix-s') })) }) }
        : { ok: false, status: 404, json: async () => ({ error: 'no server here' }), text: async () => '' }));
    root = document.getElementById('root');
    renderTask(root, reroute('fix-s')({ ...taskCtx().ctx, openRun: null, adj: { taskDifficulty: new Map([['fix-s', 0]]) } }));
    await tick();
    const lines = [...root.querySelectorAll('#mt-runs tr[data-run-dir]')];
    assert.equal(lines.length, 3);
    assert.ok(lines.every((tr) => !/cursor-pointer/.test(tr.getAttribute('class'))), 'no link look without a router');
    assert.deepEqual(lines.map((tr) => tr.querySelector('td:nth-child(4)').textContent.trim()), ['—', '—', '—'], 'a plain-object fit: no chance, a dash');
});
