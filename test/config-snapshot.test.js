'use strict';
// LAUNCH-CONFIG SNAPSHOT (2026-11-22, Kyle: "Yeah, snapshot."). A Maya / Strata run's row and speed tags are read from the
// JSON config it launched (lib/models.js mayaClassify / strataLaunchInfo). Read from the FILE as it is now, an in-place edit
// relabels every older run (Maya's own start path and Models page rewrite configs in place). Since 2026-11-22 the harness
// stores the file as launched in the result: server.launch_config = {path, sha256, bytes, content, read_at, source}
// (codebench harness/run.py launch_config_snapshot). The dashboard prefers that snapshot -- when it is the file the queue
// command names -- and falls back to the file; with a snapshot the speed tags are the ones that RAN (no "config edited after
// this run"), and `editedSince` says whether the file has changed since (its sha256, not its mtime).
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const M = require('../plugins/bench/lib/models') /* TRANSITIONAL-BENCH */;
const C = require('../plugins/bench/lib/codebench') /* TRANSITIONAL-BENCH */;
const A = require('../plugins/bench/lib/annotations') /* TRANSITIONAL-BENCH */;

const touch = (p, data = 'x') => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data); return p; };
function tmpRoot(t, tag) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), `cfg-snap-${tag}-`));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    return root;
}
const RUN_CFG = { runner: 'opencode', model: 'llama-local/local-262k', timeout_s: 7200, harness_mode: 'agentic', prompt_level: 'L3' };
const TUNED = 'local:glm-5.3-flash:maya-s24~maya';
// one install, one tuned config AS LAUNCHED (thinking on, RESERVE 1024), which is then edited in place
function install(root) {
    const d = path.join(root, 'project-maya-v1.1.73');
    touch(path.join(d, 'VERSION'), '1.1.73\n');
    const qs = touch(path.join(d, 'queue-serve.sh'), '#!/bin/bash\n');
    const launched = { exe: path.join(d, 'build-hip', 'maya'), args: ['--glm-pack', path.join(root, 'pack'), '--max-context', '262144'], cwd: d,
        model_name: 'glm-5.3-flash', gpu: [0, 1], sampling: { temperature: 1.0, top_p: 0.95 }, reasoning_effort: 'max', backend: 'hip',
        env: { MAYA_GLM_RESERVE_MB: '1024' }, fit_max_tokens: true, installer: { quant: 'Maya-S24', draft: 'mtp' } };
    const p = path.join(d, 'maya-maya-s24-hip-tuned.json');
    const raw = JSON.stringify(launched);
    touch(p, raw);
    const snap = { path: p, sha256: crypto.createHash('sha256').update(raw).digest('hex'), bytes: raw.length, content: launched, read_at: '2026-11-22T08:00:00Z', source: 'proc' };
    // the in-place edit after the run: thinking OFF and RESERVE 512
    const edit = () => touch(p, JSON.stringify({ ...launched, reasoning_effort: 'none', env: { MAYA_GLM_RESERVE_MB: '512' } }));
    return { d, qs, p, launched, snap, edit, cmd: `${qs} ${p}` };
}
const runOf = (dir, snap) => ({ dir, config: RUN_CFG, ranAt: Date.parse('2026-11-22T08:00:00Z'),
    server: { model_path: 'pack/full', n_ctx: 262144, ...(snap ? { launch_config: snap } : {}) } });

test('identity: the snapshot decides the row after an in-place edit; without one the file as it is now does (as before)', (t) => {
    const I = install(tmpRoot(t, 'id'));
    M.configure({ queueLaunch: new Map(), weightsRegistry: { paths: {} } });
    try {
        assert.equal(M.batteryIdentity(runOf('b1', I.snap), [], I.cmd).key, TUNED);
        I.edit();
        assert.equal(M.batteryIdentity(runOf('b1', I.snap), [], I.cmd).key, TUNED, 'launched thinking ON: stays in the base row');
        assert.equal(M.batteryIdentity(runOf('b2'), [], I.cmd).key, `${TUNED}~nothink`, 'no snapshot: the edited file moves it (the old behaviour)');
    } finally { M.configure({}); }
});

test('facets: speed tags and quality facets from the snapshot; edited since = the sha, not the mtime', (t) => {
    const I = install(tmpRoot(t, 'fac'));
    M.configure({ queueLaunch: new Map(), weightsRegistry: { paths: {} } });
    try {
        I.edit();
        const f = M.runDescriptor(runOf('b1', I.snap), 'local', TUNED, I.cmd).facets;
        assert.ok(f.placement.includes('MAYA_GLM_RESERVE_MB=1024'), `the knob that ran: ${f.placement}`);
        assert.ok(!f.placement.includes('config edited after this run'), 'the knobs that ran are known');
        assert.ok(f.output.includes('reasoning_effort=max'));
        const mf = M.mayaFacets(I.cmd, Date.parse('2026-11-22T08:00:00Z'), runOf('b1', I.snap).server);
        assert.equal(mf.editedSince, true, 'the file changed since the snapshot (sha256 differs)');
        // no edit: a snapshot equal to the file is not "edited since", whatever the mtime says
        const J = install(tmpRoot(t, 'fac2'));
        fs.utimesSync(J.p, Date.now() / 1000, Date.now() / 1000);
        const mj = M.mayaFacets(J.cmd, Date.parse('2026-11-22T08:00:00Z'), runOf('b3', J.snap).server);
        assert.equal(mj.editedSince, false);
        assert.ok(!mj.placement.includes('config edited after this run'), 'a touched but unchanged file: the snapshot stands');
        // without a snapshot: the mtime rule, as before
        const old = M.mayaFacets(J.cmd, Date.parse('2026-11-22T08:00:00Z'));
        assert.ok(old.placement.includes('config edited after this run'));
    } finally { M.configure({}); }
});

test('fallback: a snapshot of ANOTHER file, or one without content, is not used', (t) => {
    const I = install(tmpRoot(t, 'fb'));
    M.configure({ queueLaunch: new Map(), weightsRegistry: { paths: {} } });
    try {
        I.edit();
        const other = { ...I.snap, path: path.join(I.d, 'maya-maya-s24-hip-other.json') };
        assert.equal(M.batteryIdentity(runOf('b1', other), [], I.cmd).key, `${TUNED}~nothink`, 'another file: read the named one');
        const bare = { ...I.snap }; delete bare.content; bare.content_omitted = 'too large';
        assert.equal(M.batteryIdentity(runOf('b1', bare), [], I.cmd).key, `${TUNED}~nothink`, 'no content: read the file');
    } finally { M.configure({}); }
});

test('catalog: a stored result with a snapshot keeps its row and knobs after the config is edited in place', (t) => {
    const root = tmpRoot(t, 'cat');
    for (const d of ['tasks', 'annotations', 'session-store']) fs.mkdirSync(path.join(root, d), { recursive: true });
    const I = install(root);
    const T0 = Date.parse('2026-11-22T08:00:00Z') / 1000;
    const put = (dir, task, snap) => {
        const f = touch(path.join(root, 'results', dir, `${task}.json`), JSON.stringify({
            task, runner: 'opencode', model: RUN_CFG.model, status: 'pass', server: { model_path: 'pack/full', n_ctx: 262144, ...(snap ? { launch_config: snap } : {}) },
            manifest: { ...RUN_CFG, started_at: new Date(T0 * 1000).toISOString(), server: { model_path: 'pack/full', n_ctx: 262144, ...(snap ? { launch_config: snap } : {}) } },
            cap_used: 7200, run: { wall_s: 600, tokens_out: 100, tool_calls: 5, exit_code: 0 }, score: { solved: true, assertions: { passed: 3, failed: 0, total: 3 } } }));
        fs.utimesSync(f, T0 + 600, T0 + 600);
    };
    put('maya-snap', 'tk-a', I.snap);
    put('maya-nosnap', 'tk-b', null);
    I.edit();
    const had = process.env.CODEBENCH_ANNOTATIONS_DIR;
    process.env.CODEBENCH_ANNOTATIONS_DIR = path.join(root, 'annotations');
    A._resetForTests();
    t.after(() => { if (had === undefined) delete process.env.CODEBENCH_ANNOTATIONS_DIR; else process.env.CODEBENCH_ANNOTATIONS_DIR = had; A._resetForTests(); M.configure({}); });
    M.configure({
        paths: { csv: path.join(root, 'none.csv'), bestConfigs: path.join(root, 'none.md'), benchLog: path.join(root, 'none.log'), sweepState: path.join(root, 'none.json'),
            codebenchRoot: root, dashboardConfig: path.join(root, 'nope.json') },
        queueLaunch: new Map([['maya-snap', I.cmd], ['maya-nosnap', I.cmd]]), weightsRegistry: { paths: {} },
    });
    C.listRuns(root);
    const cat = JSON.parse(JSON.stringify(M.listModels()));
    const rows = Object.fromEntries(cat.models.filter((m) => /glm-5\.3-flash/.test(m.key)).map((m) => [m.key, m]));
    assert.ok(rows[TUNED] && rows[TUNED].tasks['tk-a@L3'], `the snapshot run stays in the base row: ${Object.keys(rows)}`);
    assert.ok(rows[`${TUNED}~nothink`] && rows[`${TUNED}~nothink`].tasks['tk-b@L3'], 'the run without a snapshot follows the edited file (as before)');
    const fac = rows[TUNED].configs.find((c) => (c.dirs || []).includes('maya-snap')).facets;
    assert.ok(fac.placement.includes('MAYA_GLM_RESERVE_MB=1024'), `the knobs that ran: ${fac.placement}`);
});

test('strata: the launch facts come from the snapshot, edited-since from its sha', (t) => {
    const root = tmpRoot(t, 'st');
    const d = path.join(root, 'Strata-0.2.16-rocm10.1');
    const qs = touch(path.join(d, 'queue-serve.sh'), '#!/bin/bash\n');
    const launched = { model: path.join(root, 'm.gguf'), args: ['--max-context', '262144', '--kv-cache', 'int8'], gpu: [0, 1] };
    const p = path.join(d, 'strata-iq3_xxs-262k-int8-2xtx.json');
    const raw = JSON.stringify(launched); touch(p, raw);
    const snap = { path: p, sha256: crypto.createHash('sha256').update(raw).digest('hex'), bytes: raw.length, content: launched, source: 'queue' };
    const S = require('../lib/strata');
    const want = S.launchFacts(launched);
    touch(p, JSON.stringify({ ...launched, args: ['--max-context', '131072', '--kv-cache', 'f16'] }));   // edited in place
    const si = M.strataLaunchInfo(`${qs} ${p}`, { model_path: launched.model, build_info: 'Strata 0.2.16', launch_config: snap }, Date.parse('2026-11-22T08:00:00Z'));
    assert.deepEqual(si.facts, want, 'the facts that ran');
    assert.equal(si.editedSince, true);
    const now = M.strataLaunchInfo(`${qs} ${p}`, { model_path: launched.model, build_info: 'Strata 0.2.16' }, 0);
    assert.notDeepEqual(now.facts, want, 'no snapshot: the file as it is now (as before)');
});

test('public: the launched config never leaves this machine (lib/publicdata.js DROP_KEYS)', () => {
    const { sanitizePayload } = require('../plugins/bench/lib/publicdata') /* TRANSITIONAL-BENCH */;
    const out = sanitizePayload({ server: { model_path: 'pack/full', launch_config: { path: '/home/x/maya.json', content: { env: { MAYA_GLM_RESERVE_MB: '512' } } } } });
    assert.equal(JSON.stringify(out).includes('launch_config'), false);
    assert.equal(JSON.stringify(out).includes('MAYA_GLM_RESERVE_MB'), false);
});
