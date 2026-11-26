// lib/plugins.js (2026-11-25): the plugin contract -- discovery, manifest checks, what a plugin can register, how the
// core asks hooks, routes requests and serves a plugin's files. Fixture plugins: test/fixtures/plugins/*.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { CORE_API, HOOKS, CORE_LIBS, coreLib, pluginDirs, loadPlugins } = require('../lib/plugins');

const FIX = path.join(__dirname, 'fixtures', 'plugins');
const quiet = { log() {}, warn() {} };
const load = (...names) => loadPlugins({ dirs: names.map((n) => path.join(FIX, n)), log: quiet, services: { config: () => ({ helloBusy: true }) } });

function fakeRes() {
    const r = { statusCode: 0, body: '' };
    r.end = (b) => { r.body = String(b || ''); };
    return r;
}

test('discovery: config `plugins` (relative to the dashboard folder, ~ expanded) then LLDASH_PLUGINS, each once', () => {
    const dirs = pluginDirs({ config: { plugins: ['plugins/bench', '~/lldash-plugins/x'] }, env: { LLDASH_PLUGINS: '/opt/p:plugins/bench' }, baseDir: '/d' });
    assert.deepEqual(dirs, ['/d/plugins/bench', path.join(require('os').homedir(), 'lldash-plugins/x'), '/opt/p']);
    assert.deepEqual(pluginDirs({ config: {}, env: {}, baseDir: '/d' }), []);
});

test('a plugin loads and registers routes, hooks, tabs, tables, timers and config keys', () => {
    const reg = load('hello');
    assert.deepEqual(reg.plugins.map((p) => [p.name, p.version]), [['hello', '1.2.0']]);
    assert.equal(reg.routes.length, 2);
    assert.equal(reg.timers.length, 1);
    assert.equal(reg.tables[0].statements.length, 2);
    assert.deepEqual(reg.configKeys, [{ plugin: 'hello', key: 'hello' }]);
    const d = reg.describe();
    assert.equal(d.coreApi, CORE_API);
    assert.deepEqual(d.tabs, [{ plugin: 'hello', id: 'hello', label: 'Hello', script: '/plugins/hello/tab.js', style: null }]);
    assert.deepEqual(d.hooks['launch.busyCards'], ['hello']);
    assert.deepEqual(d.hooks['deviceProbe.hardBusy'], ['hello']);
    assert.deepEqual(Object.keys(d.hooks).sort(), Object.keys(HOOKS).sort());
});

test('a plugin for another API version, or one that breaks a rule while registering, is skipped whole', () => {
    const warns = [];
    const reg = loadPlugins({ dirs: [path.join(FIX, 'old-api'), path.join(FIX, 'throws'), path.join(FIX, 'hello'), path.join(FIX, 'missing')],
                              log: { log() {}, warn: (m) => warns.push(m) } });
    assert.deepEqual(reg.plugins.map((p) => p.name), ['hello']);
    // the throwing plugin's route (registered before its bad tables() call) did not survive
    assert.ok(!reg.routes.some((r) => r.plugin === 'throws'));
    assert.equal(warns.length, 3);
    assert.match(warns.join('\n'), /plugin API 0/);
    assert.match(warns.join('\n'), /CREATE TABLE\/INDEX IF NOT EXISTS/);
});

test('hooks answer synchronously and combine: concat, first non-null, notify', () => {
    const reg = load('hello');
    assert.deepEqual(reg.call('launch.busyCards', { cards: ['GPU0', 'GPU1'] }), [{ cardKey: 'GPU1', reason: 'hello holds it' }]);
    assert.deepEqual(reg.call('launch.busyCards', { cards: ['GPU0'] }), []);
    assert.equal(reg.call('deviceProbe.busy'), null);
    assert.equal(reg.call('deviceProbe.hardBusy'), 'hello is probing');
    assert.equal(reg.call('monitor.lanes', {}).length, 0);
    const seen = require(path.join(FIX, 'hello', 'index.js')).seen;
    seen.length = 0;
    assert.equal(reg.call('config.loaded', { a: 1 }), undefined);
    assert.deepEqual(seen, [{ a: 1 }]);
    assert.equal(reg.has('monitor.lanes'), false);
    assert.throws(() => reg.call('no.such.hook'), /no hook named/);
});

test('a failing hook, or one that answers with a promise, is logged and the other answers stand', () => {
    const warns = [];
    const reg = loadPlugins({ dirs: [path.join(FIX, 'hello')], log: { log() {}, warn: (m) => warns.push(m) }, services: { config: () => ({}) } });
    reg.hooks['launch.busyCards'].push({ plugin: 'broken', fn: () => { throw new Error('boom'); } });
    reg.hooks['launch.busyCards'].push({ plugin: 'slow', fn: async () => [{ cardKey: 'GPU1', reason: 'late' }] });
    assert.deepEqual(reg.call('launch.busyCards', { cards: ['GPU1'] }), [{ cardKey: 'GPU1', reason: 'hello holds it' }]);
    reg.call('launch.busyCards', { cards: ['GPU1'] });
    assert.match(warns[0], /\[broken\] hook launch.busyCards failed: boom/);
    assert.equal(warns.filter((w) => /\[slow\].*synchronously/.test(w)).length, 1, 'told once');
});

test('ctx.lib gives the listed core modules, and nothing else', () => {
    assert.equal(require(path.join(FIX, 'hello', 'index.js')).topologyHasBuild, true);
    assert.equal(coreLib('topology'), require('../lib/topology'));
    assert.equal(coreLib('modelname'), require('../ui/shared/modelname.js'));
    assert.throws(() => coreLib('../server4'), /no core module/);
    assert.throws(() => coreLib('codebench'), /no core module/);
    for (const f of Object.values(CORE_LIBS)) assert.ok(require('fs').existsSync(path.join(__dirname, '..', f)), f);
});

test('shutdown runs each plugin\'s onShutdown, once (a signal, then the exit)', () => {
    const reg = load('hello');
    const seen = require(path.join(FIX, 'hello', 'index.js')).seen;
    seen.length = 0;
    reg.runShutdown();
    reg.runShutdown();
    assert.deepEqual(seen, ['shutdown']);
});

test('routes: exact path with method, then prefix; anything else falls through to the core', async () => {
    const reg = load('hello');
    let res = fakeRes();
    assert.equal(await reg.route({ method: 'GET', url: '/api/hello?x=1' }, res), true);
    assert.deepEqual(JSON.parse(res.body), { hi: 'hello' });
    res = fakeRes();
    assert.equal(await reg.route({ method: 'POST', url: '/api/hello/sub' }, res), true);
    assert.equal(res.statusCode, 201);
    assert.equal(await reg.route({ method: 'POST', url: '/api/hello' }, fakeRes()), false);   // GET only
    assert.equal(await reg.route({ method: 'GET', url: '/api/status' }, fakeRes()), false);
});

test("a plugin's files are served from its own folder only", () => {
    const reg = load('hello');
    assert.equal(reg.staticFile('/plugins/hello/tab.js?v=2'), path.join(FIX, 'hello', 'tab.js'));
    assert.equal(reg.staticFile('/plugins/hello/..%2F..%2Fplugins.test.js'), null);
    assert.equal(reg.staticFile('/plugins/hello/../throws/index.js'), null);
    assert.equal(reg.staticFile('/plugins/nobody/x.js'), null);
    assert.equal(reg.staticFile('/api/status'), null);
});

test('when the server listens each onStart runs, then the timers start (unref-ed); they stop', () => {
    const reg = load('hello');
    const seen = require(path.join(FIX, 'hello', 'index.js')).seen;
    seen.length = 0;
    reg.startTimers();
    assert.deepEqual(seen, ['start']);
    assert.equal(reg.running.length, 1);
    reg.stopTimers();
    assert.equal(reg.running.length, 0);
});
