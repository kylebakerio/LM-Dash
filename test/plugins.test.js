// lib/plugins.js (2026-11-25): the plugin contract -- discovery, manifest checks, what a plugin can register, how the
// core asks hooks, routes requests and serves a plugin's files. Fixture plugins: test/fixtures/plugins/*.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { CORE_API, HOOKS, CORE_LIBS, coreLib, pluginDirs, loadPlugins, cliOf, cliCommands } = require('../lib/plugins');

const FIX = path.join(__dirname, 'fixtures', 'plugins');
const quiet = { log() {}, warn() {} };
const load = (...names) => loadPlugins({ dirs: names.map((n) => path.join(FIX, n)), log: quiet, services: { config: () => ({ helloBusy: true }) } });

function fakeRes() {
    const r = { statusCode: 0, body: '' };
    r.end = (b) => { r.body = String(b || ''); };
    return r;
}

test('discovery: config `plugins` (relative to the dashboard folder, ~ expanded) then LMDASH_PLUGINS, then the older LLDASH_PLUGINS, each once', () => {
    assert.deepEqual(pluginDirs({ config: {}, env: { LMDASH_PLUGINS: '/opt/a', LLDASH_PLUGINS: '/opt/b:/opt/a' }, baseDir: '/d' }), ['/opt/a', '/opt/b']);
    const dirs = pluginDirs({ config: { plugins: ['plugins/bench', '~/lmdash-plugins/x'] }, env: { LLDASH_PLUGINS: '/opt/p:plugins/bench' }, baseDir: '/d' });
    assert.deepEqual(dirs, ['/d/plugins/bench', path.join(require('os').homedir(), 'lmdash-plugins/x'), '/opt/p']);
    assert.deepEqual(pluginDirs({ config: {}, env: {}, baseDir: '/d' }), []);
});

test('a plugin loads and registers routes, hooks, tabs, tables, timers and config keys', () => {
    const reg = load('hello');
    assert.deepEqual(reg.plugins.map((p) => [p.name, p.version]), [['hello', '1.2.0']]);
    assert.equal(reg.routes.length, 3);
    assert.equal(reg.timers.length, 1);
    assert.equal(reg.tables[0].statements.length, 2);
    assert.deepEqual(reg.configKeys, [{ plugin: 'hello', key: 'hello' }]);
    const d = reg.describe();
    assert.equal(d.coreApi, CORE_API);
    assert.deepEqual(d.tabs, [{ plugin: 'hello', id: 'hello', label: 'Hello', order: 5 }]);
    assert.deepEqual(d.pages, [{ plugin: 'hello' }]);
    assert.deepEqual(d.cli, [{ plugin: 'hello', name: 'hi', description: 'say hi to the server' }], 'plugin.json `cli`');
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
    assert.equal(reg.staticFile('/plugins/hello/ui/hello/tab.js?v=2'), path.join(FIX, 'hello', 'ui', 'hello', 'tab.js'));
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

test('a tab: its nav button, view and page parts; its page files under a content hash, the rest plain', () => {
    const reg = load('hello');
    const parts = reg.pageParts();
    assert.deepEqual(parts.nav.map((t) => [t.id, t.label, /<svg/.test(t.icon)]), [['hello', 'Hello', true]]);
    assert.deepEqual(parts.views, [{ plugin: 'hello', id: 'hello', file: path.join(FIX, 'hello', 'ui', 'hello', 'view.html') }]);
    const hashed = /^\/plugins\/hello\/v\/[0-9a-f]{12}\/ui\/hello\//;
    for (const k of ['styles', 'early', 'scripts', 'modules']) assert.ok(parts[k].length && parts[k].every((u) => hashed.test(u)), `${k}: ${parts[k]}`);
    // the tab's scripts first, then a page part's
    assert.deepEqual(parts.scripts.map((u) => u.replace(hashed, '')), ['tab.js', 'page.js']);
    assert.deepEqual(parts.early.map((u) => u.replace(hashed, '')), ['routes.js']);
    // a module's relative import is under the same prefix: served from the bytes that were hashed, cacheable
    const dep = parts.modules[0].replace('mod.js', 'dep.js');
    const v = reg.versionedFile(dep);
    assert.match(String(v.entry.body), /hi from a module/);
    assert.equal(v.entry.type, 'application/javascript');
    // under an old hash: the plain file
    assert.deepEqual(reg.versionedFile('/plugins/hello/v/0123456789ab/ui/hello/dep.js'), { plain: '/plugins/hello/ui/hello/dep.js' });
    assert.equal(reg.versionedFile('/plugins/nobody/v/0123456789ab/x.js'), null);
    assert.equal(reg.url('hello', 'index.js'), '/plugins/hello/index.js', 'outside ui/<dir>/: plain');
});

test('a tab is refused for a bad id, a core id, a file outside the plugin or missing; two plugins never share a tab id', () => {
    const reg = loadPlugins({ dirs: [], log: quiet });
    const ctx = reg.contextFor({ name: 'p', dir: path.join(FIX, 'hello') });
    assert.throws(() => ctx.tab({ id: 'Bad Id', label: 'x' }), /lowercase slug/);
    assert.throws(() => ctx.tab({ id: 'monitor', label: 'x' }), /page's own/);
    assert.throws(() => ctx.tab({ id: 'a', label: 'x', html: '../throws/index.js' }), /not a path inside/);
    assert.throws(() => ctx.tab({ id: 'b', label: 'x', scripts: ['ui/hello/nope.js'] }), /does not exist/);
    assert.throws(() => ctx.page({ modules: '/etc/passwd' }), /does not exist|not a path inside/);
    ctx.tab({ id: 'c', label: 'x' });
    assert.throws(() => ctx.tab({ id: 'c', label: 'y' }), /already registered/);
});

// dash-cli commands are declared in plugin.json `cli` (2026-11-26): dash-cli reads the manifests (cliCommands) with the
// folders the server loads, and never runs register(); the server checks the same entries when it loads the plugin.
test('cli: plugin.json declares the dash-cli commands; cliCommands lists them without loading the plugin', () => {
    const fs = require('fs'), os = require('os');
    const cmds = cliCommands({ dirs: [path.join(FIX, 'hello'), path.join(FIX, 'old-api'), path.join(FIX, 'missing')], log: quiet });
    assert.deepEqual(cmds, [{ plugin: 'hello', name: 'hi', description: 'say hi to the server', module: path.join(FIX, 'hello', 'cli', 'hi.mjs') }]);
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-cli-'));
    // listing a plugin's commands runs none of its code
    fs.writeFileSync(path.join(d, 'index.js'), 'globalThis.__cliPluginLoaded = true; exports.register = () => {};');
    fs.writeFileSync(path.join(d, 'plugin.json'), JSON.stringify({ name: 'quiet', coreApi: CORE_API, main: 'index.js', cli: { q: { module: 'index.js' } } }));
    assert.deepEqual(cliCommands({ dirs: [d], log: quiet }).map((c) => c.name), ['q']);
    assert.equal(globalThis.__cliPluginLoaded, undefined, 'the plugin module was not loaded');
    const bad = (cli) => { fs.writeFileSync(path.join(d, 'plugin.json'), JSON.stringify({ name: 'bad', coreApi: CORE_API, main: 'index.js', cli })); return d; };
    fs.writeFileSync(path.join(d, 'index.js'), 'exports.register = () => {};');
    assert.throws(() => cliOf({ name: 'bad', cli: { x: { module: '../hello/cli/hi.mjs' } } }, bad()), /not a path inside the plugin/);
    assert.throws(() => cliOf({ name: 'bad', cli: { x: { module: 'cli/none.mjs' } } }, bad()), /does not exist/);
    assert.throws(() => cliOf({ name: 'bad', cli: { 'Two words': { module: 'index.js' } } }, bad()), /not a lowercase word/);
    assert.throws(() => cliOf({ name: 'bad', cli: ['x'] }, bad()), /must be an object/);
    // a plugin whose `cli` the server cannot use is skipped whole, as a bad registration is
    const warns = [];
    const reg = loadPlugins({ dirs: [bad({ x: { module: 'nope.mjs' } }), path.join(FIX, 'hello')], log: { log() {}, warn: (m) => warns.push(m) } });
    assert.deepEqual(reg.plugins.map((p) => p.name), ['hello']);
    assert.match(warns.join('\n'), /CLI command x: nope\.mjs does not exist/);
    // two plugins with one command: the first keeps it
    const twin = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-cli-twin-'));
    fs.mkdirSync(path.join(twin, 'cli')); fs.writeFileSync(path.join(twin, 'cli', 'hi.mjs'), 'export function run() {}');
    fs.writeFileSync(path.join(twin, 'plugin.json'), JSON.stringify({ name: 'twin', coreApi: CORE_API, main: 'index.js', cli: { hi: { module: 'cli/hi.mjs' } } }));
    const w2 = [];
    assert.deepEqual(cliCommands({ dirs: [path.join(FIX, 'hello'), twin], log: { warn: (m) => w2.push(m) } }).map((c) => c.plugin), ['hello']);
    assert.match(w2.join('\n'), /twin: CLI command hi is another plugin's/);
    fs.rmSync(d, { recursive: true }); fs.rmSync(twin, { recursive: true });
});
