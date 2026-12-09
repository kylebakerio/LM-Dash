'use strict';
// CONDITIONAL SUCCESS (2026-11-21, Kyle: "the 'conditional success' is just worth indicating with a dark green instead of
// regular green field"). A scored run that FAILED and whose agent ended by OFFERING to fix a bug it found is continued from
// its saved session with the reply "Yes, please do so." as a queue item of its own, battery
// `INVALID-conditional-<source battery>-followup-yes` (CODEBENCH_CONTINUE_FROM / CODEBENCH_CONTINUE_PROMPT; harness/run.py
// records `continued_from` on the result). The INVALID- prefix keeps it out of every row and it supersedes nothing.
//  - lib/codebench.js conditionalOf + continuationIndex `conditionalBySrc`: getRun puts the follow-ups on the source row
//    (`conditional`) and the source on the follow-up row (`conditional_of`); a result there with no `continued_from` (it
//    ran fresh) marks nothing;
//  - lib/models.js conditionalOfRuns -> `conditional: { passed, failed }` on the task map, the config cells and the report
//    card's samples (counts only: public like `overflowed`);
//  - ui (Kyle 2026-12-01: "agreed on the conditional look question, just treat it as a normal pass"): no look of its own anywhere -- a counted one
//    is a plain pass, an unstamped or failed one the fail it counts as, no chip, no legend entry, no hover; what happened (the reply, the
//    follow-up battery, how it ended) is in the run's own details: the battery page and the run in Live;
//  - COUNTED (2026-11-22, Kyle: "It isn't some lesser pass. It's a perfectly legit 3/5. That should be [counted], including
//    in our calcs."): codebench tools/conditional-verdict.py STAMPS the source when its latest scored follow-up passed
//    (status pass, manual_verdict kind "conditional"); every count then reads it as the pass it is (`conditional_verdict` on the row; the
//    mark's `pending` = passed follow-ups not stamped yet);
//  - THE DASHBOARD ALONE FLIPS NOTHING: an unstamped tree's x/y, pass rates, fits, strength, the planner's catalog, the
//    "already ran" index and the public figures are identical to the same tree whose follow-ups sit under a name that is
//    no conditional.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const A = require('../lib/annotations');
const C = require('../lib/codebench');
const M = require('../lib/models');
const ID = require('../lib/configid');
const { sanitizeCatalog } = require('../lib/publicdata');

const REPLY = 'Yes, please do so.';
const DARK = '#166534';
const PASS_NOTE = 'conditional pass: answered an offer with "Yes, please do so." and the continuation passed; counted as a pass';
const PENDING_NOTE = 'conditional pass: answered an offer with "Yes, please do so." and the continuation passed; not counted until stamped (tools/conditional-verdict.py)';
const FAIL_NOTE = 'conditional follow-up failed: answered an offer with "Yes, please do so."; still a fail';

let uiDir = null;
async function ui(rel) {
    if (!uiDir) {
        uiDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-cond-'));
        require('./uicopy')(path.join(uiDir, 'ui'), { recursive: true, filter: (s) => !/\.bak/.test(s) });
        fs.writeFileSync(path.join(uiDir, 'package.json'), JSON.stringify({ type: 'module' }));
        if (globalThis.window === undefined) globalThis.window = { addEventListener() {} };
    }
    return import(`file://${path.join(uiDir, 'ui', rel)}`);
}
test.after(() => { if (uiDir) fs.rmSync(uiDir, { recursive: true, force: true }); });

// ---------------------------------------------------------------- pure: which result is a conditional, and of what
test('conditionalOf: the battery name picks the dir, continued_from names the source; a fresh run or another dir is none', () => {
    const cf = { battery: 'src-b', result: '/r/results/src-b/tk.json', session: 's', prompt: REPLY, previous_status: 'fail' };
    assert.deepStrictEqual(C.conditionalOf('INVALID-conditional-src-b-followup-yes', { task: 'tk', continued_from: cf }),
        { src_dir: 'src-b', src_file: 'tk.json', named_src: 'src-b', reply: REPLY });
    // no result path: the battery + the task's file
    assert.deepStrictEqual(C.conditionalOf('INVALID-conditional-src-b-followup-yes', { task: 'tk', continued_from: { battery: 'src-b', prompt: REPLY } }),
        { src_dir: 'src-b', src_file: 'tk.json', named_src: 'src-b', reply: REPLY });
    // the record names what was continued, even where the name disagrees
    assert.strictEqual(C.conditionalOf('INVALID-conditional-other-followup-yes', { task: 'tk', continued_from: cf }).src_dir, 'src-b');
    assert.strictEqual(C.conditionalOf('INVALID-conditional-src-b-followup-yes', { task: 'tk' }), null, 'ran fresh: no continued_from');
    assert.strictEqual(C.conditionalOf('INVALID-conditional-src-b-followup-yes', { task: 'tk', continued_from: {} }), null, 'no source in the record');
    assert.strictEqual(C.conditionalOf('INVALID-cont', { task: 'tk', continued_from: cf }), null, 'another INVALID- battery');
    assert.strictEqual(C.conditionalOf('cont-20261019', { task: 'tk', continued_from: cf }), null, 'an ordinary continuation');
    assert.strictEqual(C.conditionalOf('INVALID-conditional-src-b-followup-no', { task: 'tk', continued_from: cf }), null);
    // task driver v4.4b/c (Kyle 12-09 "Yes follow up of same attempt obviously"): the follow-up's twin follows the source's twin
    assert.deepStrictEqual(C.conditionalOf('INVALID-conditional-src-b-followup-yes-preedge', { task: 'tk', continued_from: cf }),
        { src_dir: 'src-b-preedge', src_file: 'tk.json', named_src: 'src-b', reply: REPLY });
    assert.strictEqual(C.conditionalOf('INVALID-conditional-src-b-followup-yes-preimprove', { task: 'tk', continued_from: cf }).src_dir, 'src-b-preimprove');
    assert.ok(C.CONDITIONAL_DIR_RE.test('INVALID-conditional-maya-m-glm53flash-maya1170-hip-262k-2xtx-l3-seed5-tuned-r1024-20261121-followup-yes'), 'queue item 2172');
    assert.ok(C.CONDITIONAL_DIR_RE.test('INVALID-conditional-fn-precision-avalon762a-iq3ks-262k-kvq8-rocm1-rocm10-l3-20261121-followup-yes'), 'queue item 2175');
});

const run = (status, conditional, extra = {}) => ({ dir: 'b', row: { task: 'tk', status, ...(conditional ? { conditional } : {}), ...extra } });
const STAMPED = { conditional_verdict: true };
const F = (status, extra = {}) => ({ dir: 'f', status, solved: status === 'pass' || status === 'pass*', excluded: ['PROVIDER_ERROR', 'HARNESS_ERROR', 'KILLED', 'ABORTED'].includes(status), ...extra });
test('conditionalOfRuns: the latest scored follow-up decides; a stamped source is a counted conditional pass, an unstamped one pending; own passes, hand verdicts and excluded runs count for nothing', () => {
    // unstamped (the source still a fail on disk): the pass is PENDING until tools/conditional-verdict.py stamps it
    assert.deepStrictEqual(M.conditionalOfRuns([run('fail', [F('pass')])]), { passed: 1, failed: 0, pending: 1 });
    assert.deepStrictEqual(M.conditionalOfRuns([run('TIMEOUT', [F('pass*')])]), { passed: 1, failed: 0, pending: 1 }, 'a timed-out source is a scored fail too');
    assert.deepStrictEqual(M.conditionalOfRuns([run('fail', [F('fail')])]), { passed: 0, failed: 1 });
    assert.deepStrictEqual(M.conditionalOfRuns([run('fail', [F('pass'), F('fail')])]), { passed: 0, failed: 1 }, 'the latest follow-up decides');
    assert.deepStrictEqual(M.conditionalOfRuns([run('fail', [F('fail'), F('PROVIDER_ERROR')])]), { passed: 0, failed: 1 }, 'an excluded follow-up is no answer');
    assert.strictEqual(M.conditionalOfRuns([run('fail', [F('PROVIDER_ERROR')])]), null);
    // stamped: the source IS a pass now (status pass, manual_verdict kind conditional -> the row's conditional_verdict)
    assert.deepStrictEqual(M.conditionalOfRuns([run('pass', [F('pass')], STAMPED)]), { passed: 1, failed: 0 }, 'a stamped source: counted');
    assert.strictEqual(M.conditionalOfRuns([run('pass', [F('pass'), F('fail')], STAMPED)]), null, 'stamped, but a later follow-up failed: no mark (the tool takes it back)');
    assert.strictEqual(M.conditionalOfRuns([run('pass', [F('pass')])]), null, 'a source that passed on its own (or by a hand verdict)');
    assert.strictEqual(M.conditionalOfRuns([run('PROVIDER_ERROR', [F('pass')])]), null, 'an excluded source');
    assert.strictEqual(M.conditionalOfRuns([run('fail')]), null);
    assert.strictEqual(M.conditionalOfRuns([run('fail', [])]), null);
    assert.deepStrictEqual(M.conditionalOfRuns([run('fail', [F('pass')]), run('fail', [F('fail')]), run('fail')]), { passed: 1, failed: 1, pending: 1 });
    assert.deepStrictEqual(M.conditionalOfRuns([run('pass', [F('pass')], STAMPED), run('fail', [F('pass')])]), { passed: 2, failed: 0, pending: 1 });
    assert.strictEqual(M.conditionalOfRuns(undefined), null);
});

// ---------------------------------------------------------------- a results tree with real result-JSON shapes
const Q4 = '/m/Qwen3.8-27B-UD-Q4_K_XL.gguf';
const SERVER = { model_path: Q4, build_info: 'b10499-6d0549831', n_ctx: 131072, launch_command: `/b/llama-server -m ${Q4} -c 131072 --jinja` };
const MANIFEST = { runner: 'opencode', model: 'llama-local/qwen38-27b-q4-128k', prompt_level: 'L2', harness_mode: 'agentic', timeout_s: 7200 };
const KEY = 'local:qwen3.8-27b:q4-k-xl';
const T0 = Date.parse('2026-11-21T08:00:00Z') / 1000;
const SRC = 'cond-src-20261121', SRC2 = 'cond-src2-20261121', SRC3 = 'cond-src-l3-20261121';
const OFFER = 'SECRET-OFFER: there is a second caller with the same bug -- want me to fix it too?';
function result(task, status, { continuedFrom = null, level = 'L2', offer = false } = {}) {
    const solved = status === 'pass' || status === 'pass*';
    return {
        task, runner: 'opencode', model: MANIFEST.model, status, server: SERVER, manifest: { ...MANIFEST, prompt_level: level }, cap_used: 7200,
        run: { wall_s: 600, tokens_out: 100, tool_calls: 5, exit_code: 0,
            ...(offer ? { resent_prompt: { fired: false, policy: 'resend-v2', final_message: OFFER, why: 'finished: a single task that ended on a report' } } : {}) },
        score: { solved, assertions: { passed: solved ? 3 : 1, failed: solved ? 0 : 2, total: 3 } },
        ...(continuedFrom ? { continued_from: continuedFrom } : {}),
    };
}
/** `followups`: the name the follow-up batteries get -- the convention (default) or one that is no conditional. */
// STAMPED as codebench tools/conditional-verdict.py writes it: status pass, the own status kept, a manual_verdict of kind
// "conditional" (the source's own score -- solved false, its assertions -- untouched)
function stamp(r, fuDir, file) {
    return { ...r, status_prev: r.status, status: 'pass', anomalies: [...(r.anomalies || []), 'manual_verdict'],
        manual_verdict: { status: 'pass', kind: 'conditional', by: 'tools/conditional-verdict.py (Kyle 2026-11-22: a conditional follow-up\'s pass counts as a pass)',
            why: `its latest scored follow-up passed: the offer it ended on was answered "${REPLY}" in a continuation of its session`,
            followup: `results/${fuDir}/${file}`, followup_status: 'pass', source_status: r.status, at: '2026-11-22T00:00:00Z' } };
}
function tree(t, { followups = (src) => `INVALID-conditional-${src}-followup-yes`, stamped = false } = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cond-root-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    for (const d of ['tasks', 'annotations', 'session-store']) fs.mkdirSync(path.join(root, d), { recursive: true });
    const put = (dir, file, data, at) => {
        fs.mkdirSync(path.join(root, 'results', dir), { recursive: true });
        const f = path.join(root, 'results', dir, file);
        fs.writeFileSync(f, JSON.stringify(data));
        fs.utimesSync(f, T0 + at, T0 + at);
    };
    // the source battery: fails that ended offering a further fix, a pass, a timeout
    const st = (r, src, file) => (stamped ? stamp(r, followups(src), file) : r);       // the sources whose follow-up passed
    put(SRC, 'tk-cond.json', st(result('tk-cond', 'fail', { offer: true }), SRC, 'tk-cond.json'), 10);   // follow-up passed: dark green
    put(SRC, 'tk-condfail.json', result('tk-condfail', 'fail', { offer: true }), 20);  // follow-up failed: neutral note
    put(SRC, 'tk-condexcl.json', result('tk-condexcl', 'fail', { offer: true }), 30);  // follow-up a provider error: nothing
    put(SRC, 'tk-fresh.json', result('tk-fresh', 'fail'), 40);                         // its "follow-up" ran fresh: nothing
    put(SRC, 'tk-srcpass.json', result('tk-srcpass', 'pass'), 50);                     // the source passed: nothing
    put(SRC, 'tk-timeout.json', st(result('tk-timeout', 'TIMEOUT'), SRC, 'tk-timeout.json'), 60);   // a timed-out source, follow-up passed
    put(SRC, 'tk-mixed.json', result('tk-mixed', 'pass'), 70);                         // passed here, failed in SRC2 ...
    put(SRC2, 'tk-mixed.json', st(result('tk-mixed', 'fail', { offer: true }), SRC2, 'tk-mixed.json'), 80);   // ... whose follow-up passed: 1 of 2
    put(SRC3, 'tk-lvl.json', st(result('tk-lvl', 'fail', { level: 'L3', offer: true }), SRC3, 'tk-lvl.json'), 90);   // an L3 problem: tk-lvl@L3
    if (stamped) {
        // a HAND verdict (Kyle's code review; no kind) on a source whose follow-up passed: a pass, never a conditional one
        put(SRC, 'tk-hand.json', { ...result('tk-hand', 'fail', { offer: true }), status: 'pass', status_prev: 'fail',
            manual_verdict: { status: 'pass', by: 'code review (Kyle)', why: 'fix correct', at: '2026-11-04' }, anomalies: ['manual_verdict'] }, 95);
        // stamped, then a LATER follow-up failed (the tool's next run takes the stamp back): no mark meanwhile
        put(SRC, 'tk-stale.json', stamp(result('tk-stale', 'fail', { offer: true }), followups(SRC), 'tk-stale.json'), 96);
    }
    const from = (dir, f) => ({ battery: dir, result: path.join(root, 'results', dir, f), session: 'ses_1', prompt: REPLY,
        previous_status: 'fail', previous_wall_s: 600, previous_tokens_out: 100, patch_bytes: 900, previous_cap_s: 7200 });
    const fu = followups(SRC);
    put(fu, 'tk-cond.json', result('tk-cond', 'pass', { continuedFrom: from(SRC, 'tk-cond.json') }), 1000);
    put(fu, 'tk-condfail.json', result('tk-condfail', 'fail', { continuedFrom: from(SRC, 'tk-condfail.json') }), 1010);
    put(fu, 'tk-condexcl.json', result('tk-condexcl', 'PROVIDER_ERROR', { continuedFrom: from(SRC, 'tk-condexcl.json') }), 1020);
    put(fu, 'tk-fresh.json', result('tk-fresh', 'pass'), 1030);
    put(fu, 'tk-srcpass.json', result('tk-srcpass', 'pass', { continuedFrom: from(SRC, 'tk-srcpass.json') }), 1040);
    put(fu, 'tk-timeout.json', result('tk-timeout', 'pass', { continuedFrom: from(SRC, 'tk-timeout.json') }), 1050);
    put(followups(SRC2), 'tk-mixed.json', result('tk-mixed', 'pass', { continuedFrom: from(SRC2, 'tk-mixed.json') }), 1060);
    // the record without a result path (battery + task file)
    put(followups(SRC3), 'tk-lvl.json', result('tk-lvl', 'pass', { level: 'L3', continuedFrom: { battery: SRC3, prompt: REPLY, previous_status: 'fail' } }), 1070);
    if (stamped) {
        put(fu, 'tk-hand.json', result('tk-hand', 'pass', { continuedFrom: from(SRC, 'tk-hand.json') }), 1080);
        put(fu, 'tk-stale.json', result('tk-stale', 'pass', { continuedFrom: from(SRC, 'tk-stale.json') }), 1090);
        put(`INVALID-conditional-${SRC}-r2-followup-yes`, 'tk-stale.json', result('tk-stale', 'fail', { continuedFrom: from(SRC, 'tk-stale.json') }), 1100);
    }
    return root;
}
function catalogOf(t, root) {
    const had = process.env.CODEBENCH_ANNOTATIONS_DIR;
    process.env.CODEBENCH_ANNOTATIONS_DIR = path.join(root, 'annotations');
    A._resetForTests();
    t.after(() => { if (had === undefined) delete process.env.CODEBENCH_ANNOTATIONS_DIR; else process.env.CODEBENCH_ANNOTATIONS_DIR = had; A._resetForTests(); M.configure({}); });
    M.configure({
        paths: { csv: path.join(root, 'none.csv'), bestConfigs: path.join(root, 'none.md'), benchLog: path.join(root, 'none.log'), sweepState: path.join(root, 'none.json'),
            codebenchRoot: root, dashboardConfig: path.join(root, 'nope.json') },
        queueLaunch: new Map(),
    });
    const runs = Object.fromEntries(C.listRuns(root).map((r) => [r.dir, r]));
    const got = Object.fromEntries([SRC, SRC2, SRC3].map((d) => [d, C.getRun(d, root)]));
    const cat = JSON.parse(JSON.stringify(M.listModels()));
    const idx = ID.scoredIndex();
    const flat = (m) => [...m].map(([k, v]) => [k, v instanceof Map ? flat(v) : v instanceof Set ? [...v].sort() : v]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    const index = JSON.stringify({ cells: flat(idx.cells), byDir: flat(idx.byDir), display: flat(idx.display), unfinished: flat(idx.unfinished) });
    return { root, cat, runs, got, index, m: cat.models.find((x) => x.key === KEY) };
}
// the display-only key, removed wherever it occurs; and the tree's own temp path (it differs between two trees)
function strip(x, root) {
    const s = JSON.stringify(x, (k, v) => (k === 'conditional' || k === 'conditional_of' ? undefined : v));
    return JSON.parse(root ? s.split(root).join('<root>') : s);
}
const fuName = (src) => `INVALID-conditional-${src}-followup-yes`;
const notConditional = (src) => `INVALID-x-${src}-followup-yes`;   // the same INVALID- battery, a name that is no conditional

test('getRun: a source row carries its follow-ups, a follow-up row names its source; a fresh "follow-up" and bonus rows carry nothing', (t) => {
    const { got, root } = catalogOf(t, tree(t));
    const row = (dir, task) => got[dir].rows.find((r) => r.task === task && !r.bonus);
    const c = row(SRC, 'tk-cond').conditional;
    assert.strictEqual(c.length, 1);
    assert.deepStrictEqual([c[0].dir, c[0].file, c[0].task, c[0].status, c[0].solved, c[0].excluded, c[0].reply], [fuName(SRC), 'tk-cond.json', 'tk-cond', 'pass', true, false, REPLY]);
    assert.strictEqual(row(SRC, 'tk-cond').status, 'fail', 'the source row is untouched');
    assert.deepStrictEqual(row(SRC, 'tk-condfail').conditional.map((x) => x.status), ['fail']);
    assert.deepStrictEqual(row(SRC, 'tk-condexcl').conditional.map((x) => [x.status, x.excluded]), [['PROVIDER_ERROR', true]]);
    assert.strictEqual(row(SRC, 'tk-fresh').conditional, undefined, 'its follow-up has no continued_from: it ran fresh');
    assert.strictEqual(row(SRC, 'tk-srcpass').conditional.length, 1, 'listed on the battery row; the catalog ignores it (the source passed)');
    assert.strictEqual(row(SRC3, 'tk-lvl').conditional[0].status, 'pass', 'found by battery + task file');
    assert.strictEqual(row(SRC2, 'tk-mixed').conditional[0].status, 'pass');
    // the follow-up battery's own rows
    const fu = C.getRun(fuName(SRC), root);
    assert.deepStrictEqual(fu.rows.find((r) => r.task === 'tk-cond').conditional_of, { src_dir: SRC, src_file: 'tk-cond.json', reply: REPLY });
    assert.strictEqual(fu.rows.find((r) => r.task === 'tk-fresh').conditional_of, undefined);
    // a conditional supersedes nothing
    for (const d of [SRC, SRC2, SRC3]) assert.ok(got[d].rows.every((r) => !r.superseded), `${d}: nothing superseded`);
});

test('catalog, UNSTAMPED: the mark (pending) on the task, its config cell, its report-card sample and a pooled cell, counts only; every count stays a fail until the source is stamped', async (t) => {
    const { cat, m } = catalogOf(t, tree(t));
    assert.ok(m, 'the model row');
    const T = m.tasks;
    assert.deepStrictEqual(T['tk-cond'].conditional, { passed: 1, failed: 0, pending: 1 });
    assert.deepStrictEqual([T['tk-cond'].status, T['tk-cond'].solved, T['tk-cond'].credit, T['tk-cond'].passes, T['tk-cond'].attempts], ['fail', false, 0, 0, 1], 'not stamped yet: still a fail');
    assert.deepStrictEqual(T['tk-condfail'].conditional, { passed: 0, failed: 1 });
    assert.strictEqual(T['tk-condexcl'].conditional, undefined, 'an excluded follow-up');
    assert.strictEqual(T['tk-fresh'].conditional, undefined, 'a fresh run is no follow-up');
    assert.strictEqual(T['tk-srcpass'].conditional, undefined, 'the source passed');
    assert.deepStrictEqual([T['tk-timeout'].conditional, T['tk-timeout'].status, T['tk-timeout'].credit], [{ passed: 1, failed: 0, pending: 1 }, 'TIMEOUT', 0]);
    assert.deepStrictEqual([T['tk-mixed'].conditional, T['tk-mixed'].credit, T['tk-mixed'].passes, T['tk-mixed'].attempts], [{ passed: 1, failed: 0, pending: 1 }, 0.5, 1, 2]);
    assert.deepStrictEqual(T['tk-lvl@L3'] && T['tk-lvl@L3'].conditional, { passed: 1, failed: 0, pending: 1 }, 'the L3 problem');
    // the Solve map reads the config rows' cells
    const cells = Object.assign({}, ...m.configs.map((c) => c.tasks));
    assert.deepStrictEqual(cells['tk-cond'].conditional, { passed: 1, failed: 0, pending: 1 });
    assert.deepStrictEqual(cells['tk-condfail'].conditional, { passed: 0, failed: 1 });
    assert.strictEqual(cells['tk-fresh'].conditional, undefined);
    // the model page's report card
    const samples = M.getModel(KEY).qualityDetail.samples;
    assert.deepStrictEqual(samples.find((s) => s.task === 'tk-cond').conditional, { passed: 1, failed: 0, pending: 1 });
    assert.strictEqual(samples.find((s) => s.task === 'tk-cond').status, 'fail');
    // no task text, no reply, no battery dir in the catalog's mark
    assert.ok(!JSON.stringify(cat).includes('SECRET-OFFER'));
    assert.ok(!JSON.stringify(Object.values(T).map((x) => x.conditional)).match(/INVALID|Yes, please|ses_/));
    // pooled over configs (ui/shared/leaderboard.js mergeTasks: `...rep` would drop it)
    const L = await ui('shared/leaderboard.js');
    const two = [{ tk: { ...T['tk-cond'] } }, { tk: { ...T['tk-condfail'] } }];
    assert.deepStrictEqual(L.mergeTasks(two).tk.conditional, { passed: 1, failed: 1, pending: 1 });
    assert.deepStrictEqual([L.mergeTasks(two).tk.attempts, L.mergeTasks(two).tk.passes, L.mergeTasks(two).tk.credit], [2, 0, 0]);
    assert.strictEqual('conditional' in L.mergeTasks([{ tk: { ...T['tk-srcpass'] } }, { tk: { ...T['tk-fresh'] } }]).tk, false, 'no stale key');
    assert.deepStrictEqual(L.mergeConditional([{ conditional: { passed: 1, failed: 0 } }, {}, { conditional: { passed: 0, failed: 2 } }]), { passed: 1, failed: 2 });
    assert.deepStrictEqual(L.mergeConditional([{ conditional: { passed: 1, failed: 0, pending: 1 } }, { conditional: { passed: 1, failed: 0 } }]), { passed: 2, failed: 0, pending: 1 });
    assert.strictEqual(L.mergeConditional([]), null);
});

test('THE DASHBOARD ALONE FLIPS NOTHING: on an unstamped tree, x/y, pass rates, the catalog the planner and fits read, the "already ran" index and the public figures equal the same tree without the convention', async (t) => {
    const a = catalogOf(t, tree(t));
    const aRoot = a.root;
    const b = catalogOf(t, tree(t, { followups: notConditional }));
    // everything compared below: the display key dropped, the tree's temp path and the follow-up batteries' names made alike
    const norm = (x, root) => { const c = strip(x, root); if (c && typeof c === 'object') delete c.generatedAt; return JSON.parse(JSON.stringify(c).replace(/INVALID-(conditional|x)-/g, 'INVALID-?-')); };
    // the battery list (solved / scored / counts per battery) and each source battery's summary + rows
    assert.deepStrictEqual(norm(a.runs, aRoot), norm(b.runs, b.root));
    for (const d of [SRC, SRC2, SRC3]) {
        const { rows: ra, ...sa } = a.got[d]; const { rows: rb, ...sb } = b.got[d];
        assert.deepStrictEqual(norm(sa, aRoot), norm(sb, b.root), `${d}: battery summary`);
        assert.deepStrictEqual([sa.solved, sa.scored], [sb.solved, sb.scored]);
        assert.deepStrictEqual(norm(ra, aRoot), norm(rb, b.root), `${d}: rows, but the display key`);
    }
    assert.deepStrictEqual([a.got[SRC].solved, a.got[SRC].scored], [2, 7], 'cond-src: tk-srcpass and tk-mixed solved, of 7 scored: every conditional source a fail');
    // the whole catalog (quality, counts, configs' agg, every task cell, taskMeta, allTaskIds = the planner's candidates)
    assert.deepStrictEqual(norm(a.cat, aRoot), norm(b.cat, b.root));
    assert.deepStrictEqual(a.m.quality, b.m.quality, 'pass rate / solved / attempted');
    assert.deepStrictEqual(a.m.configs.map((c) => c.agg), b.m.configs.map((c) => c.agg), 'every config row\'s x/y');
    // the "already ran" / scored index (lib/configid scoredIndex: the queue guard, tools/config-identity)
    assert.strictEqual(a.index.replace(/INVALID-(conditional|x)-/g, 'INVALID-?-'), b.index.replace(/INVALID-(conditional|x)-/g, 'INVALID-?-'));
    // public figures: the sanitized catalog equals, but the display key
    assert.deepStrictEqual(norm(sanitizeCatalog(a.cat), aRoot), norm(sanitizeCatalog(b.cat), b.root));
    // the strength fit and the pooled cells, on the catalogs AS SERVED (mark included): nothing reads it
    const L = await ui('shared/leaderboard.js');
    const fitA = L.fitFor(a.cat.models, L.FACET_DEFAULTS.quality, L.FACET_DEFAULTS.quality);
    const fitB = L.fitFor(b.cat.models, L.FACET_DEFAULTS.quality, L.FACET_DEFAULTS.quality);
    assert.deepStrictEqual(norm(fitA, aRoot), norm(fitB, b.root), 'the fit');
    const pooled = (cat) => L.mergeTasks(cat.models.find((x) => x.key === KEY).configs.map((c) => c.tasks));
    assert.deepStrictEqual(strip(pooled(a.cat)), strip(pooled(b.cat)), 'pooled cells: attempts, passes, credit');
});

test('STAMPED: a conditional pass COUNTS -- x/y, credit, the battery tally and the catalog read it as a pass; the data keeps its mark; hand verdicts and stale stamps carry none', async (t) => {
    const u = catalogOf(t, tree(t));
    const s = catalogOf(t, tree(t, { stamped: true }));   // last: M.getModel below reads the tree configured last
    const T = s.m.tasks;
    // the getRun rows: the stamped sources say so, the hand verdict does not
    const row = (dir, task) => s.got[dir].rows.find((r) => r.task === task && !r.bonus);
    assert.deepStrictEqual([row(SRC, 'tk-cond').status, row(SRC, 'tk-cond').conditional_verdict], ['pass', true]);
    assert.strictEqual(row(SRC, 'tk-hand').conditional_verdict, undefined, 'a hand verdict is no conditional one');
    assert.strictEqual(row(SRC, 'tk-condfail').conditional_verdict, undefined);
    // counted: the same numbers a plain pass has
    assert.deepStrictEqual([T['tk-cond'].status, T['tk-cond'].credit, T['tk-cond'].passes, T['tk-cond'].attempts, T['tk-cond'].conditional], ['pass', 1, 1, 1, { passed: 1, failed: 0 }]);
    assert.deepStrictEqual([T['tk-timeout'].credit, T['tk-timeout'].conditional], [1, { passed: 1, failed: 0 }], 'a timed-out source, stamped');
    assert.deepStrictEqual([T['tk-mixed'].credit, T['tk-mixed'].passes, T['tk-mixed'].attempts, T['tk-mixed'].conditional], [1, 2, 2, { passed: 1, failed: 0 }], '2 of 2 now');
    assert.deepStrictEqual([T['tk-lvl@L3'].credit, T['tk-lvl@L3'].conditional], [1, { passed: 1, failed: 0 }]);
    assert.deepStrictEqual([T['tk-condfail'].credit, T['tk-condfail'].conditional], [0, { passed: 0, failed: 1 }], 'a failed follow-up: still a fail');
    assert.deepStrictEqual([T['tk-hand'].credit, T['tk-hand'].conditional], [1, undefined], 'Kyle\'s hand pass: a pass, no conditional mark');
    assert.deepStrictEqual([T['tk-stale'].credit, T['tk-stale'].conditional], [1, undefined], 'stamped but a later follow-up failed: no mark until the tool takes the stamp back');
    // the battery tally: tk-cond and tk-timeout now solved (+ the two stamped-tree extras)
    assert.deepStrictEqual([u.got[SRC].solved, u.got[SRC].scored], [2, 7]);
    assert.deepStrictEqual([s.got[SRC].solved, s.got[SRC].scored], [6, 9], 'tk-srcpass, tk-mixed, tk-cond, tk-timeout, tk-hand, tk-stale');
    assert.deepStrictEqual([s.got[SRC2].solved, s.got[SRC2].scored], [1, 1]);
    // the model row's quality counts the passes the unstamped tree did not
    const solvedOf = (m) => Object.entries(m.tasks).filter(([k, v]) => ['tk-cond', 'tk-timeout', 'tk-mixed', 'tk-lvl@L3'].includes(k) && v.credit >= 1).length;
    assert.deepStrictEqual([solvedOf(u.m), solvedOf(s.m)], [0, 4]);
    // the report card's sample
    const smp = M.getModel(KEY).qualityDetail.samples.find((x) => x.task === 'tk-cond');
    assert.deepStrictEqual([smp.status, smp.conditional], ['pass', { passed: 1, failed: 0 }]);
    // public: counts only, no reply text, no verdict text
    const pub = JSON.stringify(sanitizeCatalog(s.cat));
    assert.ok(!/SECRET-OFFER|Yes, please do so|conditional-verdict|code review/.test(pub), 'no offer, reply or verdict text in the public data');
    const S = require('../lib/leakgate');
    assert.deepStrictEqual(S.leakScan('data/catalog.json', pub).filter((h) => /dropped key/.test(h.what)), []);
});

test('public: the counts survive the scrub, and nothing the leak gate forbids appears', (t) => {
    const { cat } = catalogOf(t, tree(t));
    const pub = sanitizeCatalog(cat);
    const p = pub.models.find((x) => x.key === KEY);
    assert.deepStrictEqual(p.tasks['tk-cond'].conditional, { passed: 1, failed: 0, pending: 1 });
    const S = require('../lib/leakgate');
    const s = JSON.stringify(pub);
    assert.deepStrictEqual(S.leakScan('data/catalog.json', s).filter((h) => /dropped key/.test(h.what)), []);
    assert.ok(!/SECRET-OFFER|Yes, please do so/.test(s), 'no offer text and no reply in the public data');
});

// ---------------------------------------------------------------- display
test('util: a conditional pass is no special pass; no chip, category or share of it is left; the run\'s details say what happened', async () => {
    const U = await ui('benchmarks/util.js');
    assert.strictEqual(U.CONDITIONAL_REPLY, REPLY);
    for (const gone of ['conditionalChip', 'conditionalCategory', 'conditionalShare', 'conditionalPassNote', 'conditionalRowChip']) assert.strictEqual(U[gone], undefined, gone);
    const passed = (x) => ({ status: 'pass', credit: 1, passes: 1, attempts: 1, excluded: false, ...x });
    assert.deepStrictEqual(U.specialPassNotes(passed({ conditional: { passed: 1, failed: 0 } })), []);
    assert.deepStrictEqual(U.specialPassNotes(passed({ passes: 2, attempts: 2, conditional: { passed: 1, failed: 0 } })), []);
    // the other special conditions are as they were, beside it or alone
    assert.deepStrictEqual(U.specialPassNotes(passed({ status: 'pass*' })), [U.PASS_AT_CAP_NOTE]);
    assert.deepStrictEqual(U.specialPassNotes(passed({ status: 'pass*', conditional: { passed: 1, failed: 0 } })), [U.PASS_AT_CAP_NOTE]);
    assert.strictEqual(U.specialPassNotes(passed({ answered: { passed: 1, compacted: 0 } })).length, 1);
    assert.strictEqual(U.specialPassNotes(passed({ overflowed: { passed: 1 } })).length, 1);
    // the run's details (lab): a source's follow-ups, oldest first, with their batteries; the latest scored one says how it ended
    const srcRow = (st, x = {}) => ({ status: 'fail', excluded: false, conditional: [{ dir: 'INVALID-conditional-s-followup-yes', status: st, solved: st === 'pass', excluded: st === 'PROVIDER_ERROR', reply: REPLY }], ...x });
    const line = (st) => `answered "${REPLY}" -> ${st} · INVALID-conditional-s-followup-yes`;
    assert.deepStrictEqual(U.followupNotes(srcRow('pass', { status: 'pass', conditional_verdict: true })), [PASS_NOTE, line('pass')], 'stamped: counted');
    assert.deepStrictEqual(U.followupNotes(srcRow('pass')), [PENDING_NOTE, line('pass')], 'not stamped yet');
    assert.deepStrictEqual(U.followupNotes(srcRow('fail')), [FAIL_NOTE, line('fail')]);
    assert.deepStrictEqual(U.followupNotes(srcRow('PROVIDER_ERROR')), [`answered "${REPLY}" -> PROVIDER_ERROR (excluded: no answer) · INVALID-conditional-s-followup-yes`]);
    assert.deepStrictEqual(U.followupNotes(srcRow('pass', { status: 'pass' })), [], 'a source that passed on its own');
    assert.deepStrictEqual(U.followupNotes(srcRow('fail', { status: 'pass', conditional_verdict: true })), [], 'stamped but its latest follow-up failed: the tool takes it back');
    assert.deepStrictEqual(U.followupNotes({ status: 'fail' }), []); assert.deepStrictEqual(U.followupNotes(null), []);
    // a follow-up's own row (an INVALID- battery: in no count) names its source
    assert.match(U.followupNotes({ status: 'pass', conditional_of: { src_dir: 's', src_file: 't.json', reply: REPLY } }).join(' '), /answers the offer s\/t\.json ended on .* counted on the source/);
    // the status chip carries them in its hover and looks the same
    const plain = U.statusChip('pass'), noted = U.statusChip('pass', false, 'a "note"');
    assert.strictEqual(noted.replace(/title="[^"]*"/, ''), plain.replace(/title="[^"]*"/, ''));
    assert.match(noted, /title="pass\na &quot;note&quot;"/); assert.match(U.statusChip('pass*', false, 'n'), /\nn"/); assert.strictEqual(U.statusChip('pass', false, ''), plain);
});

// the Solve map, painted on a recording canvas (as test/taskgrid.test.js does)
async function grid(t, rows, order) {
    const { parseHTML } = require('linkedom');
    const { document } = parseHTML('<!doctype html><html><head></head><body><div id="box"><canvas id="cv"></canvas></div></body></html>');
    const keys = ['document', 'window', 'Path2D', 'ResizeObserver', 'requestAnimationFrame', 'cancelAnimationFrame'];
    const had = Object.fromEntries(keys.map((k) => [k, globalThis[k]]));
    t.after(() => { for (const k of keys) { if (had[k] === undefined) delete globalThis[k]; else globalThis[k] = had[k]; } });
    globalThis.document = document;
    globalThis.window = { devicePixelRatio: 1, addEventListener() {}, innerWidth: 1400, innerHeight: 900 };
    globalThis.requestAnimationFrame = (f) => setTimeout(f, 0); globalThis.cancelAnimationFrame = (h) => clearTimeout(h);
    delete globalThis.ResizeObserver;
    globalThis.Path2D = class { constructor() { this.boxes = []; } rect(x, y, w, h) { this.boxes.push({ x, y, w, h }); } roundRect(x, y, w, h) { this.boxes.push({ x, y, w, h }); } };
    const fills = [], strokes = [];
    const ctx = new Proxy({ fillStyle: '', strokeStyle: '', font: '', lineWidth: 1, textAlign: 'left', textBaseline: 'alphabetic', shadowBlur: 0, shadowColor: '', lineCap: '', lineJoin: '',
        fill(p) { if (p && p.boxes) fills.push({ color: this.fillStyle, boxes: p.boxes }); },
        strokeRect(x, y, w, h) { strokes.push({ color: this.strokeStyle, x, y, w, h }); },
        measureText: (s) => ({ width: String(s).length * 6 }), createLinearGradient: () => ({ addColorStop() {} }), setTransform() {},
    }, { get: (o, k) => (k in o ? o[k] : () => {}), set: (o, k, v) => { o[k] = v; return true; } });
    const box = document.getElementById('box'), cv = document.getElementById('cv');
    Object.defineProperty(box, 'clientWidth', { value: 1000 }); Object.defineProperty(box, 'clientHeight', { value: 160 });
    cv.getContext = () => ctx;
    cv.getBoundingClientRect = () => ({ left: 0, top: 0, right: 1000, bottom: 160, width: 1000, height: 160 });
    const Ch = await ui('models/charts.js');
    const L = await ui('shared/leaderboard.js');
    const picked = [];
    const G = Ch.taskGrid('cv', rows, order, null, { order, onCell: (task, r, e, info) => picked.push([task, info.cell]) });
    const cx = (col) => G.scales.x.getPixelForValue(col + 0.5), cy = (ri) => G.scales.y.getPixelForValue(ri);
    const colorAt = (ri, col) => fills.filter((f) => f.boxes.length && f.boxes.some((b) => cx(col) >= b.x && cx(col) <= b.x + b.w && cy(ri) >= b.y && cy(ri) <= b.y + b.h)).map((f) => f.color).pop();
    const edged = (ri, col) => strokes.some((s) => cx(col) >= s.x && cx(col) <= s.x + s.w && cy(ri) >= s.y && cy(ri) <= s.y + s.h);
    const cellAt = (ri, col) => { picked.length = 0; cv.onclick({ clientX: cx(col), clientY: cy(ri) }); return picked[0] && picked[0][1]; };
    return { colorAt, edged, cellAt, L, Ch };
}

test('Solve map: a stamped conditional pass is a plain pass cell; an unstamped or failed one the plain fail it counts as; pass*, answered and overflowed passes keep the dark green', async (t) => {
    const F0 = (x = {}) => ({ status: 'fail', credit: 0, solved: false, passes: 0, attempts: 1, excluded: false, ...x });
    const OK = (x = {}) => ({ status: 'pass', credit: 1, solved: true, passes: 1, attempts: 1, excluded: false, ...x });
    const P = { passed: 1, failed: 0, pending: 1 }, C1 = { passed: 1, failed: 0 };
    const tasks = { t1: F0({ conditional: P }), t2: F0({ conditional: { passed: 0, failed: 1 } }), t3: F0(), t4: F0({ status: 'TIMEOUT', conditional: P }),
        t5: F0({ status: 'pass', credit: 0.5, solved: true, passes: 1, attempts: 2, conditional: P }), t6: OK(), t7: OK({ conditional: C1 }),
        t8: F0({ status: 'pass', credit: 0.5, solved: true, passes: 1, attempts: 2, conditional: C1 }), t9: OK({ status: 'pass*', conditional: C1 }), t10: OK({ answered: { passed: 1, failed: 0, compacted: 0 } }), t11: OK({ overflowed: { passed: 1 }, conditional: C1 }) };
    const order = Object.keys(tasks), col = (id) => order.indexOf(id);
    const { colorAt, edged, cellAt, L } = await grid(t, [{ key: 'a', label: 'A row', name: 'A', tasks }], order);
    const RED = L.STATUS_COLOR.fail, GREEN = L.STATUS_COLOR.pass, AMBER = L.STATUS_COLOR.TIMEOUT;
    for (const [id, color, says] of [['t1', RED, 'fail'], ['t2', RED, 'fail'], ['t3', RED, 'fail'], ['t4', AMBER, 'TIMEOUT'], ['t6', GREEN, 'pass'], ['t7', GREEN, 'pass']]) {
        assert.strictEqual(colorAt(0, col(id)), color, id); assert.ok(!edged(0, col(id)), `${id}: no edge`);
        assert.strictEqual(cellAt(0, col(id)).t, says, `${id}: its hover`);
        assert.strictEqual(cellAt(0, col(id)).conditional, undefined, `${id}: nothing for the tap card`);
    }
    assert.deepStrictEqual(cellAt(0, col('t7')), cellAt(0, col('t6')), 'the same cell in every way');
    for (const id of ['t5', 't8']) { assert.notStrictEqual(colorAt(0, col(id)), DARK); assert.strictEqual(cellAt(0, col(id)).t, 'passed 1 of 2 runs'); }
    for (const id of ['t9', 't10', 't11']) { assert.strictEqual(colorAt(0, col(id)), DARK, `${id}: another special condition`); assert.ok(edged(0, col(id)), id); assert.doesNotMatch(cellAt(0, col(id)).t, /conditional/); }
});

test('pages: no legend, text, chip or card of it; the battery page and the run in Live keep what happened', () => {
    const rd = (rel) => fs.readFileSync(path.join(__dirname, '..', 'ui', rel), 'utf-8');
    const no = (f, re, why = '') => { const m = re.exec(rd(f)); assert.ok(!m, `${f} ${why}: ${m && m[0]}`); };   // (a whole page in an assertion's message takes minutes to print)
    const yes = (f, re) => assert.ok(re.test(rd(f)), `${f}: ${re}`);
    for (const f of ['models/index.js', 'models/task.js', 'models/detail.js', 'models/charts.js']) no(f, /conditional(Chip|Category|PassNote|Pass\b|Failing|Share)|condChip|(cell|t|s)\.conditional\b|CONDITIONAL_/);
    no('models/index.js', /conditional pass|Yes, please do so/i, 'the legend and "How to read this"');
    yes('models/index.js', /passed under special conditions<\/span>/);
    yes('models/index.js', /title="counts exactly as a pass; the condition is on hover: the code passed the tests although the run hit the time limit \(pass\*\)/);
    yes('benchmarks/runs.js', /statusChip\(x\.status, x\.status_derived, notes\.join/); yes('benchmarks/runs.js', /data-followups/);
    no('benchmarks/runs.js', /conditional → |conditional pass|data-conditional-count/);
    yes('benchmarks/live.js', /followupNotes\(c\)/);
});

test('the battery page, drawn: a stamped conditional pass has the row of a plain pass but for its hover; the details under the table name its follow-up battery', async (t) => {
    const { parseHTML } = require('linkedom');
    const root = tree(t, { stamped: true });
    catalogOf(t, root);
    const { createRunsView } = await ui('benchmarks/runs.js');
    const { document } = parseHTML('<!doctype html><html><head></head><body><div id="r"></div></body></html>');
    const had = { document: globalThis.document, fetch: globalThis.fetch };
    t.after(() => { for (const [k, v] of Object.entries(had)) { if (v === undefined) delete globalThis[k]; else globalThis[k] = v; } });
    globalThis.document = document;
    const draw = async (dir) => {
        globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(C.getRunShown(dir, root))) });
        const el = document.createElement('div'); document.body.append(el);
        await createRunsView(el, {}).openRun(dir);
        return el;
    };
    const el = await draw(SRC), cell = (task) => el.querySelector(`tr[data-task="${task}"]`).querySelectorAll('td')[1];
    const look = (x) => x.innerHTML.replace(/title="[^"]*"/g, '');
    assert.strictEqual(look(cell('tk-cond')), look(cell('tk-srcpass')), 'a plain pass');
    assert.ok(cell('tk-cond').innerHTML.includes(fuName(SRC)), 'its hover names the follow-up');
    const fails = look(cell('tk-condfail')); assert.ok(/>fail</.test(fails) && !/→/.test(fails), fails);
    const d = el.querySelector('[data-followups]');
    assert.match(d.textContent, /follow-ups: .*\(4\)/); assert.match(d.textContent, /tk-cond/); assert.ok(d.textContent.includes(PASS_NOTE)); assert.ok(d.textContent.includes(FAIL_NOTE)); assert.ok(d.textContent.includes(fuName(SRC)));
    assert.ok(!/conditional → /.test(el.textContent)); assert.ok(!el.innerHTML.includes(DARK));
    assert.ok(!(await draw(SRC3)).textContent.includes('conditional →'));
});
