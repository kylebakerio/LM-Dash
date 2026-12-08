// The lane floor's EXPERIMENT TIER (lib/autoqueue.js, 2026-12-04). Kyle 12-04: "make sure the queue is kept full and that we have a hierarchy of
// experiment priorities to run, and that the auto-queue continues running experiments if it runs out of things to run. Experiments should perhaps
// include which lanes they can be run on, and so when a lane goes empty, it first asks if there are any experiments that are ready, what is the
// highest priority one that it can fit, and if not, then continues on doing fill ins." A lane under the floor first gets the next items of the
// highest-priority ready experiment whose lanes include it and whose items it may run (the planner's own fit rules + hard filters: never a held,
// pass 2-3, cloud / Claude or retired-driver item); an experiment whose look-ahead on the lane is full keeps the lane (nothing lower is added); one
// with nothing left passes to the next; none -> fill-ins as before. Synthetic names only.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'floorexp-test-'));
process.env.AUTOQUEUE_SETTINGS = path.join(TMP, 'autoqueue.json');
process.env.AUTOQUEUE_BATCHES = path.join(TMP, 'batches.json');
test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));
const AQ = require('../lib/autoqueue.js');
const X = require('../lib/experiments.js');
const LB = () => import(pathToFileURL(path.join(__dirname, '..', 'ui', 'shared', 'leaderboard.js')).href);

const meta = { a: { repo: 'club-app' }, b: { repo: 'club-app' } };
async function stubL() {
    const real = await LB();
    return { problemOf: real.problemOf, strengthRank: real.strengthRank, pSolve: real.pSolve, overviewView: () => ({ keepQ: null, keepT: null }),
        overviewCatalog: () => ({ models: [] }),
        fitFor: () => ({ qAll: [{ key: 'R', dirs: ['dR'], q: { scored: 2 }, tasks: { a: { attempts: 1, solved: true }, b: { attempts: 1, solved: true } } }],
            adj: { get: () => ({ strength: 50, lo: 0.5 }), taskDifficulty: new Map([['a', 1], ['b', 2]]), meanB: 0 } }) };
}
const T = (id, lane, launch) => ({ id, kind: 'run', lane, runner: 'opencode', model: 'm', launch_cmd: launch, timeout_s: 7200, env: {}, notes: '' });
function stubQueue({ active = [], last = {}, lanes = [] } = {}) {
    const inserted = [], released = [];
    return { inserted, released,
        list: () => ({ lanes, running: active.filter((x) => x.status === 'running'), pending: active.filter((x) => x.status !== 'running') }),
        get: (id) => ({ 1: T(1, 'local-gpu', 'REF-CMD') })[id] || null,
        draftDirs: () => new Set(['dR']), draftGuard: () => ({ key: 'k', scored: new Set(), waiting: new Set(), queued: new Set() }),
        estimateDraft: (f) => ({ hours: f.tasks.length * 0.5 }), lastFinished: (lane) => last[lane] || [], freeLabel: (b) => b,
        insert: (f, o) => { const r = { id: 900 + inserted.length, ...f, created_by: o.createdBy }; inserted.push(r); return r; },
        setStatus: (id, a) => { released.push([id, a]); return { id }; } };
}
const SETTINGS = (floor = {}) => ({ ...AQ.loadSettings(), floor: { ...AQ.DEFAULT_SETTINGS.floor, enabled: true, hours: 3, topUpHours: 6, chunkTasks: 2, compositeChunk: 2,
    reference: { template: 1, label: 'REF' }, never: [], experimentTier: true, lanes: { 'laptop-3060': [], 'laptop-4090': [], 'local-gpu': [] }, ...floor } });
// a registry entry as lib/experiments.js normalises it
const EXP = (id, priority, lanes, o = {}) => X.normalise({ experiments: [{ id, title: id, status: 'running', priority, lanes, ready: true,
    feeder: { type: 'command', argv: Object.fromEntries(lanes.map((l) => [l, ['python3', `/lab/${id}.py`, l, '{n}']])), match: [`${id}-`] }, ...o }] }).experiments[0];
// a feeder's item for a lane (what official-fill.py --next --json prints)
const IT = (exp, lane, task, o = {}) => ({ lane, kind: 'run', runner: 'opencode', model: 'local-128k', launch_cmd: `/w/${lane}.py -m /m/x.gguf`, env: { CODEBENCH_PROMPT_LEVEL: 'L2' },
    record: 1, timeout_s: 7200, tasks: [task], created_by: 'claude', label: `${exp}-${lane}-${task}-pass1`, notes: `fill ${task}`, ...o });
// feeds as floor() hands them to planFloor: id -> lane -> { items, error }
const FEEDS = (obj) => new Map(Object.entries(obj).map(([id, lanes]) => [id, lanes]));
const plan = async (q, exps, feeds, extra = {}) => AQ.planFloor({ settings: extra.settings || SETTINGS(), queue: q, catalog: { taskMeta: meta }, L: await stubL(), experiments: exps, feeds, ...extra });
const lane = (res, l) => res.lanes.find((x) => x.lane === l);

test('experiment tier: the highest-priority ready experiment that lists the lane is fed first, before any [backlog] release; notes name it', async () => {
    const hi = EXP('exp-hi', 1, ['local-gpu']), mid = EXP('exp-mid', 3, ['laptop-3060', 'laptop-4090']), low = EXP('exp-low', 7, ['laptop-3060']);
    const q = stubQueue({ active: [{ id: 50, lane: 'laptop-3060', status: 'paused', created_at: '2026-10-01', notes: '[backlog] a fill-in' }] });
    const feeds = FEEDS({ 'exp-mid': { 'laptop-3060': { items: [IT('exp-mid', 'laptop-3060', 'a'), IT('exp-mid', 'laptop-3060', 'b'), IT('exp-mid', 'laptop-3060', 'c')] } },
        'exp-low': { 'laptop-3060': { items: [IT('exp-low', 'laptop-3060', 'z')] } } });
    const r = lane(await plan(q, [hi, mid, low], feeds), 'laptop-3060');
    assert.strictEqual(r.action, 'experiment');
    assert.deepStrictEqual(r.items.map((x) => [x.experiment, x.priority, x.fields.tasks[0]]), [['exp-mid', 3, 'a'], ['exp-mid', 3, 'b']], 'its look-ahead (default 2)');
    assert.match(r.reason, /P3 exp-mid/);
    const res = await AQ.floor({ dryRun: false }, { queue: q, settings: SETTINGS(), catalog: async () => ({ taskMeta: meta }), L: await stubL(), registry: { experiments: [hi, mid, low] },
        runFeeder: async (argv) => JSON.stringify({ items: argv[2] === 'laptop-3060' && argv[1].includes('exp-mid') ? [IT('exp-mid', 'laptop-3060', 'a')] : [] }) });
    assert.deepStrictEqual(q.released, [], 'no [backlog] release while an experiment feeds the lane');
    const ins = q.inserted.filter((x) => x.lane === 'laptop-3060');
    assert.strictEqual(ins.length, 1); assert.strictEqual(ins[0].created_by, 'planner');
    assert.match(ins[0].notes, /^\[exp exp-mid P3\] /); assert.match(ins[0].notes, /fill a$/);
    assert.ok(!/^\s*\[(?:floor|backlog)\]/i.test(ins[0].notes), 'a real item: never a preemptible fill-in');
    assert.ok(lane(res, 'laptop-3060').inserted.length === 1);
});

test('experiment tier: nothing left -> the next priority; nothing at all -> fill-ins as before ([backlog] release)', async () => {
    const a = EXP('exp-a', 1, ['laptop-3060']), b = EXP('exp-b', 2, ['laptop-3060']);
    const q = stubQueue({ active: [{ id: 50, lane: 'laptop-3060', status: 'paused', created_at: '2026-10-01', notes: '[backlog] a fill-in' }] });
    let r = lane(await plan(q, [a, b], FEEDS({ 'exp-a': { 'laptop-3060': { items: [] } }, 'exp-b': { 'laptop-3060': { items: [IT('exp-b', 'laptop-3060', 'a')] } } })), 'laptop-3060');
    assert.deepStrictEqual(r.items.map((x) => x.experiment), ['exp-b']);
    assert.ok(r.skipped.some((x) => x.experiment === 'exp-a' && /nothing left/.test(x.reason)));
    r = lane(await plan(q, [a, b], FEEDS({ 'exp-a': { 'laptop-3060': { items: [] } }, 'exp-b': { 'laptop-3060': { error: 'exit 1: boom' } } })), 'laptop-3060');
    assert.strictEqual(r.action, 'release'); assert.strictEqual(r.release.id, 50);
    assert.ok(r.skipped.some((x) => x.experiment === 'exp-b' && /feeder failed: exit 1: boom/.test(x.reason)));
});

test('experiment tier: a full look-ahead keeps the lane for that experiment (nothing lower is added); pending items count by label prefix or tag', async () => {
    const a = EXP('exp-a', 1, ['laptop-3060'], { lookahead: { 'laptop-3060': 2 } }), b = EXP('exp-b', 2, ['laptop-3060']);
    const mine = [{ id: 60, lane: 'laptop-3060', status: 'pending', label: 'exp-a-hand-queued', est: { hours: 1 } },
        { id: 61, lane: 'laptop-3060', status: 'pending', label: 'other', notes: '[exp exp-a P1] by the floor', est: { hours: 1 } },
        { id: 62, lane: 'laptop-3060', status: 'running', label: 'exp-a-running', est: { hours: 0.5 } }];
    const q = stubQueue({ active: mine });
    const feeds = FEEDS({ 'exp-a': { 'laptop-3060': { items: [IT('exp-a', 'laptop-3060', 'a')] } }, 'exp-b': { 'laptop-3060': { items: [IT('exp-b', 'laptop-3060', 'b')] } } });
    let r = lane(await plan(q, [a, b], feeds), 'laptop-3060');
    assert.strictEqual(r.action, 'none'); assert.deepStrictEqual(r.items, []);
    assert.match(r.reason, /P1 exp-a.*look-ahead of 2/);
    const q1 = stubQueue({ active: mine.slice(1) });   // one pending of its own: room for one more
    r = lane(await plan(q1, [a, b], feeds), 'laptop-3060');
    assert.deepStrictEqual(r.items.map((x) => x.fields.tasks[0]), ['a']);
});

test('experiment tier: one problem goes to one lane in a pass (two lanes, one feed); a lane not in its list is never fed', async () => {
    const a = EXP('exp-a', 1, ['laptop-3060', 'laptop-4090']);
    const its = (l) => ['a', 'b', 'c', 'd'].map((t) => IT('exp-a', l, t));
    const res = await plan(stubQueue(), [a], FEEDS({ 'exp-a': { 'laptop-3060': { items: its('laptop-3060') }, 'laptop-4090': { items: its('laptop-4090') } } }));
    const t3060 = lane(res, 'laptop-3060').items.map((x) => x.fields.tasks[0]), t4090 = lane(res, 'laptop-4090').items.map((x) => x.fields.tasks[0]);
    assert.deepStrictEqual(t3060, ['a', 'b']); assert.deepStrictEqual(t4090, ['c', 'd']);
    assert.ok(lane(res, 'laptop-3060').items.every((x) => x.fields.lane === 'laptop-3060'));
    assert.notStrictEqual(lane(res, 'local-gpu').action, 'experiment');
});

test('experiment tier: hard filters -- held, pass 2-3, HELD/BACKBURNER notes, cloud / Claude, a retired driver, never rules, a launch breaker', async () => {
    const a = EXP('exp-a', 1, ['laptop-3060', 'local-gpu'], { lookahead: { 'laptop-3060': 20, 'local-gpu': 20 } });
    const L3060 = 'laptop-3060';
    const bad = [
        IT('exp-a', L3060, 't1', { status: 'paused' }),
        IT('exp-a', L3060, 't2', { label: 'exp-a-x-l2-pass2-c1-2026' }),
        IT('exp-a', L3060, 't3', { notes: 'HELD for pass-1 review: x' }),
        IT('exp-a', L3060, 't4', { notes: 'BACKBURNER' }),
        IT('exp-a', L3060, 't5', { runner: 'claude' }),
        IT('exp-a', L3060, 't6', { model: 'claude-opus' }),
        IT('exp-a', L3060, 't7', { env: { CODEBENCH_TASK_DRIVER: 'v4.3-2' } }),
        IT('exp-a', L3060, 't8', { env: { CODEBENCH_TASK_DRIVER: 'cand-old-b3' } }),
        IT('exp-a', 'laptop-4090', 't9'),
        IT('exp-a', L3060, 't10', { launch_cmd: '/w/never-this.py' }),
        IT('exp-a', L3060, 't11', { launch_cmd: '/w/broken.py' }),
        IT('exp-a', L3060, 't12', { kind: 'shell' }),
    ];
    const good = [IT('exp-a', L3060, 'g1'), IT('exp-a', L3060, 'g2', { env: { CODEBENCH_TASK_DRIVER: 'cand-new-b4' } }), IT('exp-a', L3060, 'g3', { env: { CODEBENCH_TASK_DRIVER: 'dualdriver-x' } })];
    const fail = { status: 'failed', launch_cmd: '/w/broken.py', outcome: { reason: 'LAUNCH FAILED' } };
    const q = stubQueue({ last: { [L3060]: [fail, fail, fail] } });
    const settings = SETTINGS({ never: [{ pattern: 'never-this', why: 'not on this lane' }], experimentDrivers: ['cand-new-b4', 'dualdriver-*'] });
    const r = lane(await plan(q, [a], FEEDS({ 'exp-a': { [L3060]: { items: [...bad, ...good] } } }), { settings }), L3060);
    assert.deepStrictEqual(r.items.map((x) => x.fields.tasks[0]), ['g1', 'g2', 'g3']);
    const why = r.skipped.filter((x) => x.experiment === 'exp-a').map((x) => x.reason).join(' | ');
    for (const w of [/held/, /pass 2-3/, /cloud/, /retired/, /not on this lane/, /failed at launch/, /laptop-4090/, /not a run item/]) assert.match(why, w);
    // a local lane: missing weights are never fed (the planner's own rule)
    const r2 = lane(await plan(stubQueue(), [a], FEEDS({ 'exp-a': { 'local-gpu': { items: [IT('exp-a', 'local-gpu', 'w1', { launch_cmd: '/srv/llama-server -m /nonexistent/w.gguf' })] } } })), 'local-gpu');
    assert.deepStrictEqual(r2.items, []); assert.match(r2.skipped.map((x) => x.reason).join(' '), /weights missing/);
    // the cloud lane is never fed, whatever a registry says
    const r3 = await plan(stubQueue(), [a], FEEDS({ 'exp-a': { cloud: { items: [IT('exp-a', 'cloud', 'c1')] } } }), { settings: SETTINGS({ lanes: { cloud: [] } }) });
    assert.notStrictEqual(lane(r3, 'cloud').action, 'experiment');
});

test('experiment tier: off unless floor.experimentTier (deploy dark); a dry run can switch it on and look at a lane as if it were empty', async () => {
    const a = EXP('exp-a', 1, ['laptop-3060']);
    const busy = stubQueue({ active: [{ id: 70, lane: 'laptop-3060', status: 'pending', label: 'other', est: { hours: 9 } }] });
    const feeds = FEEDS({ 'exp-a': { 'laptop-3060': { items: [IT('exp-a', 'laptop-3060', 'a')] } } });
    let r = lane(await plan(busy, [a], feeds, { settings: SETTINGS({ experimentTier: false }) }), 'laptop-3060');
    assert.notStrictEqual(r.action, 'experiment');
    r = lane(await plan(busy, [a], feeds), 'laptop-3060');
    assert.strictEqual(r.action, 'none'); assert.match(r.reason, /9 h queued/);
    r = lane(await plan(busy, [a], feeds, { asIfEmpty: ['laptop-3060'] }), 'laptop-3060');
    assert.strictEqual(r.action, 'experiment'); assert.strictEqual(r.asIfEmpty, true);
    let calls = 0;
    const res = await AQ.floor({ dryRun: true }, { queue: busy, settings: SETTINGS({ experimentTier: false }), catalog: async () => ({ taskMeta: meta }), L: await stubL(),
        registry: { experiments: [a] }, experimentTier: true, asIfEmpty: ['laptop-3060'], runFeeder: async () => { calls++; return JSON.stringify({ items: [IT('exp-a', 'laptop-3060', 'a')] }); } });
    assert.strictEqual(lane(res, 'laptop-3060').action, 'experiment'); assert.strictEqual(busy.inserted.length, 0, 'a dry run inserts nothing'); assert.strictEqual(calls, 1);
});

test('experiment tier: feeders run only for lanes under the floor, once per experiment and lane, asking enough for all its lanes; not ready / no priority never', async () => {
    const a = EXP('exp-a', 1, ['laptop-3060', 'laptop-4090'], { lookahead: { 'laptop-3060': 2, 'laptop-4090': 3 } });
    const notReady = EXP('exp-n', 2, ['laptop-3060'], { ready: false });
    const cand = X.normalise({ experiments: [{ id: 'exp-c', title: 'c', status: 'candidate', priority: 1, lanes: ['laptop-3060'], ready: true, feeder: { type: 'queued' } }] }).experiments[0];
    const q = stubQueue({ active: [{ id: 80, lane: 'local-gpu', status: 'pending', label: 'x', est: { hours: 9 } }] });
    const seen = [];
    await AQ.floor({ dryRun: true }, { queue: q, settings: SETTINGS(), catalog: async () => ({ taskMeta: meta }), L: await stubL(), registry: { experiments: [a, notReady, cand] },
        runFeeder: async (argv) => { seen.push(argv.slice(1).join(' ')); return '{"items": []}'; } });
    assert.deepStrictEqual(seen.sort(), ['/lab/exp-a.py laptop-3060 5', '/lab/exp-a.py laptop-4090 5']);
    // an official-fill feeder: the lab's script with --queue <entry> --next <n> --json, every entry of the lane
    const o = X.normalise({ experiments: [{ id: 'exp-o', title: 'o', status: 'running', priority: 1, lanes: ['laptop-3060'], ready: true,
        feeder: { type: 'official-fill', entries: { 'laptop-3060': ['ent-1', 'ent-2'] } } }] }).experiments[0];
    const argvs = [];
    const res = await AQ.floor({ dryRun: true }, { queue: stubQueue(), settings: SETTINGS({ officialFillScript: '/lab/official-fill.py' }), catalog: async () => ({ taskMeta: meta }), L: await stubL(), registry: { experiments: [o] },
        runFeeder: async (argv) => { argvs.push(argv); const e = argv[3]; return JSON.stringify({ entry: e, items: [IT('exp-o', 'laptop-3060', `${e}-1`), IT('exp-o', 'laptop-3060', `${e}-2`)] }); } });
    assert.deepStrictEqual(argvs.map((x) => x.join(' ')).sort(), ['python3 /lab/official-fill.py --queue ent-1 --next 2 --json', 'python3 /lab/official-fill.py --queue ent-2 --next 2 --json']);
    assert.deepStrictEqual(lane(res, 'laptop-3060').items.map((x) => x.fields.tasks[0]), ['ent-1-1', 'ent-2-1'], 'entries interleaved (upgraded / plain arms per problem)');
});

test('fill-ins too: a floor config whose template runs a retired task driver is skipped (Kyle 12-04: "dont do obsolete 4.3-2. do latest.")', async () => {
    const tpl = (id, driver) => ({ ...T(id, 'local-gpu', `CMD-${id}`), env: driver ? { CODEBENCH_TASK_DRIVER: driver } : {} });
    const items = { 1: T(1, 'local-gpu', 'REF-CMD'), 2: tpl(2, 'v4.3-2'), 3: tpl(3, 'cand-new-b4'), 4: tpl(4, null) };
    const q = { ...stubQueue(), get: (id) => items[id] || null };
    const settings = SETTINGS({ experimentDrivers: ['cand-new-b4'], lanes: { 'local-gpu': [{ id: 'old', template: 2 }, { id: 'new', template: 3 }, { id: 'plain', template: 4 }] } });
    const r = lane(await plan(q, [], new Map(), { settings }), 'local-gpu');
    const why = (id) => r.skipped.filter((x) => x.config === id).map((x) => x.reason).join(' | ');
    assert.match(why('old'), /task driver v4\.3-2.*retired/);
    assert.doesNotMatch(why('new'), /retired/); assert.doesNotMatch(why('plain'), /retired/);
});

// DOCS ON (2026-12-04; Kyle 11-29: docs on for every run, official rows and floors too, "never pin docs off unless he asks"; the official rows'
// rule: the docs are no config, one row either way). Floor rows run with the offline docs; what a config "has run" is its runs with OR without them.
test('docs: floor rows run with the docs on; floorDocsTwins gives the env with docs on and off', () => {
    assert.strictEqual(AQ.floorEnv({ CODEBENCH_DOCS: 'off' }).CODEBENCH_DOCS, 'on');
    assert.deepStrictEqual(AQ.floorDocsTwins({ A: '1', CODEBENCH_DOCS: 'on' }).map((e) => e.CODEBENCH_DOCS), ['on', 'off']);
});
test('docs: a problem the config scored, waits on or has queued WITHOUT the docs is not queued again with them (the gap tiers; the repeat tier asks the same floorGuard); its docs-off dirs find its row', async () => {
    const real = await LB();
    const groups = [{ key: 'R', dirs: ['dR'], q: { scored: 3 }, tasks: { a: { attempts: 1, solved: true }, b: { attempts: 1, solved: true }, c: { attempts: 1, solved: true } } },
        { key: 'C', dirs: ['dOff'], q: { scored: 0 }, tasks: {} }];
    const L = { problemOf: real.problemOf, strengthRank: real.strengthRank, pSolve: real.pSolve, overviewView: () => ({ keepQ: null, keepT: null }), overviewCatalog: () => ({ models: [] }),
        fitFor: () => ({ qAll: groups, adj: { get: () => ({ strength: 50, lo: 0.5 }), taskDifficulty: new Map([['a', 3], ['b', 2], ['c', 1]]), meanB: 0 } }) };
    const items = { 1: T(1, 'local-gpu', 'REF-CMD'), 2: T(2, 'local-gpu', 'C-CMD') };
    const seenDocs = new Set();
    const q = { ...stubQueue(), get: (id) => items[id] || null,
        draftDirs: (f) => new Set(f.launch_cmd === 'REF-CMD' ? ['dR'] : (f.env.CODEBENCH_DOCS === 'off' ? ['dOff'] : [])),
        draftGuard: (f, tasks) => { seenDocs.add(f.env.CODEBENCH_DOCS); const off = f.env.CODEBENCH_DOCS === 'off';
            return { key: off ? 'k-off' : 'k-on', scored: new Set(off ? ['a'] : []), waiting: new Set(off ? ['b'] : []), queued: new Set() }; } };
    const settings = SETTINGS({ topUpHours: 100, lanes: { 'local-gpu': [{ id: 'cfg', template: 2 }] } });
    const r = lane(await plan(q, [], new Map(), { settings, L, catalog: { taskMeta: { ...meta, c: { repo: 'club-app' } } } }), 'local-gpu');
    assert.ok(seenDocs.has('on') && seenDocs.has('off'), 'both identities are asked');
    const tasks = r.items.flatMap((x) => x.tasks);
    assert.ok(!tasks.includes('a') && !tasks.includes('b'), `scored / waiting without the docs: not queued again (${tasks})`);
    assert.ok(tasks.includes('c'));
    assert.ok(r.items.every((x) => x.fields.env.CODEBENCH_DOCS === 'on'));
    assert.ok(r.strength && Object.values(r.strength).some((s) => s.row === 'dOff'), 'the row found through its docs-off dirs');
});

test('the released driver 4.4 is allowed for new work by default, beside B4 and the DualDriver arms (Kyle 12-08: B4 released as 4.4)', () => {
    const d = AQ.DEFAULT_SETTINGS.floor.experimentDrivers;
    for (const k of ['v4.4b', 'v4.4', 'cand-1203b4', 'dualdriver-*']) assert.ok(d.includes(k), k);   // + v4.4b (12-08)
    assert.ok(!d.includes('v4.3-2'), '4.3-2 stays retired for new work');
});
