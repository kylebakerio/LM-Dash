// lib/plugins.js (2026-11-25): the plugin contract -- discovery, manifest checks, what a plugin can register, how the
// core asks hooks, routes requests and serves a plugin's files. Fixture plugins: test/fixtures/plugins/*.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { CORE_API, HOOKS, pluginDirs, loadPlugins } = require('../lib/plugins');

const FIX = path.join(__dirname, 'fixtures', 'plugins');
const quiet = { log() {}, warn() {} };
const load = (...names) => loadPlugins({ dirs: names.map((n) => path.join(FIX, n)), log: quiet });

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

test('hooks combine: concat for busy cards, any for the probe lock, null when nobody answers', async () => {
    const reg = load('hello');
    assert.deepEqual(await reg.call('launch.busyCards', ['GPU0', 'GPU1']), [{ card: 'GPU1', reason: 'hello holds it' }]);
    assert.deepEqual(await reg.call('launch.busyCards', ['GPU0']), []);
    assert.equal(await reg.call('deviceProbe.locked'), false);
    assert.equal(await reg.call('slots.liveState', {}), null);
    assert.equal(reg.has('monitor.lanes'), false);
    await assert.rejects(() => reg.call('no.such.hook'));
});

test('a failing hook is logged and the other answers stand', async () => {
    const warns = [];
    const reg = loadPlugins({ dirs: [path.join(FIX, 'hello')], log: { log() {}, warn: (m) => warns.push(m) } });
    reg.hooks['launch.busyCards'].push({ plugin: 'broken', fn: () => { throw new Error('boom'); } });
    assert.deepEqual(await reg.call('launch.busyCards', ['GPU1']), [{ card: 'GPU1', reason: 'hello holds it' }]);
    assert.match(warns[0], /\[broken\] hook launch.busyCards failed: boom/);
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

test('timers start unref-ed and stop', () => {
    const reg = load('hello');
    reg.startTimers();
    assert.equal(reg.running.length, 1);
    reg.stopTimers();
    assert.equal(reg.running.length, 0);
});
