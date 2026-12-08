'use strict';
// Plugins: optional modules that plug into the dashboard (docs/plugins.md, 2026-11-25).
//
// A plugin is a folder holding `plugin.json` (its manifest) and the module the manifest names. The core finds plugins
// in dashboard.config.json `plugins` (a list of folders) and the LMDASH_PLUGINS environment variable (or the older LLDASH_PLUGINS; folders joined
// with ':'), loads each, checks that it was written for this core's plugin API, and calls its `register(ctx)`. A plugin
// that fails any of that is skipped with a log line; the dashboard runs on without it.
//
// The core never imports a plugin's files, and a plugin never imports the core's internal paths: everything passes
// through the context handed to `register`. What a plugin can add:
//   routes  - HTTP handlers, tried before the core's own routes (ctx.route)
//   timers  - periodic work, started after the server listens and stopped on shutdown (ctx.timer)
//   hooks   - answers to the questions the core asks at fixed points (ctx.hook; HOOKS below)
//   tabs    - page tabs: a nav button, the view's markup and the scripts the page loads for it (ctx.tab)
//   page    - scripts and styles the page loads without a tab of their own (ctx.page)
//             a plugin's files are served under /plugins/<name>/; its ui/<dir>/*.js|css under a content hash
//   cli     - dash-cli commands, declared in plugin.json `cli` (dash-cli reads the manifests itself: cliCommands)
//   tables  - CREATE TABLE / INDEX IF NOT EXISTS statements for the shared database (ctx.tables): never a change to
//             tables or rows that exist
//   config  - the dashboard.config.json keys it reads, for the docs and the config check (ctx.configKeys)
//   start   - what to start once the server listens (ctx.onStart)
//   stop    - what to stop when the dashboard shuts down (ctx.onShutdown)
// And it can use the core modules listed in CORE_LIBS (ctx.lib).
const fs = require('fs');
const path = require('path');
const os = require('os');

const CORE_API = 1;

// The fixed points where the core asks plugins. Each hook has a combine rule: how several plugins' answers make one.
// Hooks answer SYNCHRONOUSLY, from what the plugin already holds: the core asks them on hot paths (every telemetry tick,
// before every device probe and launch). A plugin keeps slow work (reading its database, polling a port) in a timer.
//   concat  every answer, flattened into one list
//   first   the first answer that is not null
//   notify  told to every plugin; answers are ignored
const HOOKS = {
    // (stats) each telemetry tick, with its readings: work running outside the dashboard (queue lanes) for the Monitor
    // and the sidebar, as lane records [{lane, label, gpu, engine, phase, gen, prefill, ...}]
    'monitor.lanes': 'concat',
    // ({finished}) a request finished on a server the dashboard did not launch (its /slots poll saw it)
    'slots.finished': 'notify',
    // ({stats, lanes, now}) each telemetry tick, after the lanes were read: the one place to append to a series kept per
    // tick (monitor.lanes is asked more often -- the lanes tick, edges, GET /api/lanes/live -- and must store nothing)
    'telemetry.tick': 'notify',
    // (topology) cards another workload holds now: [{cardKey, ...what to tell the user}]. A launch that needs one is
    // refused (409 CARD_BUSY) unless forced.
    'launch.busyCards': 'concat',
    // (topology) local card availability hints ({takenOverKeys, pausedKeys, activeKeys}) so single-card launches on
    // identical GPUs pick an idle/taken-over card instead of a busy lane's card (2026-12-06).
    'launch.cardHints': 'first',
    // () engines other work is running that the user could take over for the Chat tab (2026-11-27): one record per
    // engine, [{id, card, engine, build, model, ctx, kv, devices, item, task, state, since, actions: [...]}] -- the
    // actions are links the core follows without knowing what they do (docs/plugins.md "Lane actions")
    'launch.lanes': 'concat',
    // ([{name, command, config}]) the Simple launcher's menu (GET /api/launch/simple, 2026-12-02): how many scored runs
    // each profile's catalog row has at its context, [{name, runs, row}]; the core marks 10 or more "tested"
    'launch.testedProfiles': 'concat',
    // ({devices, port, engine, command}) the dashboard's own engine started: the physical ids of the cards it runs on
    // (ROCm<n> / CUDA<n>), so work that schedules cards (the queue's runners) keeps off them (2026-11-27)
    'launch.started': 'notify',
    // () the dashboard's own engine has exited
    'launch.stopped': 'notify',
    // () why a --list-devices probe should wait (a reason, or null); an explicit refresh probes anyway
    'deviceProbe.busy': 'first',
    // () why no probe may run at all, an explicit refresh included (a reason, or null)
    'deviceProbe.hardBusy': 'first',
    // (binary) the machine and build a request row ran on: {machine, build} (each {fingerprint, ...} or null), or null
    'requests.identity': 'first',
    // (config) dashboard.config.json was read (at start, and again after an edit)
    'config.loaded': 'notify',
};

// The core modules a plugin may use, through ctx.lib(name). A plugin never requires the core's files by path (it may
// live in any folder); this list is part of the plugin API, and grows with it.
const CORE_LIBS = {
    db: 'lib/db.js', paths: 'lib/paths.js', topology: 'lib/topology.js', devices: 'lib/devices.js', strata: 'lib/strata.js',
    maya: 'lib/maya.js', recipes: 'lib/recipes.js', gguf: 'lib/gguf.js', slots: 'lib/slots.js', tps: 'lib/tps.js',
    stratalog: 'lib/stratalog.js', weightsid: 'lib/weightsid.js', modelscan: 'lib/modelscan.js', launchguard: 'lib/launchguard.js',
    deviceprobe: 'lib/deviceprobe.js', telemetry: 'lib/telemetry.js', procs: 'lib/laneprocs.js', lanetps: 'lib/lanetps.js',
    enginesampler: 'lib/enginesampler.js', reqsamples: 'lib/reqsamples.js', cmdline: 'lib/cmdline.js',
    modelname: 'ui/shared/modelname.js', ctxlabel: 'ui/shared/ctxlabel.js',
};
const CORE_ROOT = path.resolve(__dirname, '..');
function coreLib(name) {
    if (!Object.prototype.hasOwnProperty.call(CORE_LIBS, name)) throw new Error(`no core module named ${name} (known: ${Object.keys(CORE_LIBS).join(', ')})`);
    return require(path.join(CORE_ROOT, CORE_LIBS[name]));
}

function expandHome(p) {
    return p === '~' ? os.homedir() : p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p;
}

// The plugin folders to load: config `plugins` (relative to the dashboard folder) and LMDASH_PLUGINS (then the older
// LLDASH_PLUGINS), in that order, each once.
function pluginDirs({ config = {}, env = process.env, baseDir = __dirname } = {}) {
    const listed = [...(Array.isArray(config.plugins) ? config.plugins : []),
                    ...String(env.LMDASH_PLUGINS || '').split(':').filter(Boolean),
                    ...String(env.LLDASH_PLUGINS || '').split(':').filter(Boolean)];
    const out = [];
    for (const p of listed) {
        const dir = path.resolve(baseDir, expandHome(String(p)));
        if (!out.includes(dir)) out.push(dir);
    }
    return out;
}

function readManifest(dir) {
    const file = path.join(dir, 'plugin.json');
    const m = JSON.parse(fs.readFileSync(file, 'utf-8'));
    if (!m || typeof m.name !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(m.name)) throw new Error(`${file}: "name" must be a lowercase slug`);
    if (m.coreApi !== CORE_API) throw new Error(`${m.name}: written for plugin API ${m.coreApi}, this dashboard has ${CORE_API}`);
    if (typeof m.main !== 'string' || !m.main) throw new Error(`${m.name}: "main" (the module to load) is missing`);
    return m;
}

// A plugin's dash-cli commands, from its manifest: `"cli": {"<command>": {"module": "cli/x.mjs", "description": "..."}}`.
// The manifest, not register(), so that dash-cli can list them without loading the plugin's server code (and offline):
// it calls cliCommands with the same folders the server loads. Each module is an ES module exporting
// run({server, token, out, err, fetch, chalk}) -- it imports nothing of dash-cli's: what it needs is passed in.
// -> [{plugin, name, description, module}] (module: the file's absolute path). Throws on an entry it cannot use.
const CLI_NAME = /^[a-z][a-z0-9-]*$/;
function cliOf(manifest, dir) {
    const cli = manifest.cli == null ? {} : manifest.cli;
    if (typeof cli !== 'object' || Array.isArray(cli)) throw new Error(`${manifest.name}: "cli" must be an object of commands`);
    const root = path.resolve(dir);
    return Object.entries(cli).map(([name, spec]) => {
        if (!CLI_NAME.test(name)) throw new Error(`${manifest.name}: CLI command ${JSON.stringify(name)} is not a lowercase word`);
        const rel = String((spec && spec.module) || '').replace(/^\.?\/+/, '');
        const file = path.resolve(root, rel);
        if (!rel || rel.split(/[\\/]/).includes('..') || !file.startsWith(root + path.sep)) throw new Error(`${manifest.name}: CLI command ${name}: ${spec && spec.module} is not a path inside the plugin`);
        if (!fs.existsSync(file)) throw new Error(`${manifest.name}: CLI command ${name}: ${rel} does not exist`);
        return { plugin: manifest.name, name, description: String((spec && spec.description) || ''), module: file };
    });
}

/** Every dash-cli command the plugins in `dirs` declare, for dash-cli. A plugin whose manifest cannot be read, or a
 *  command another plugin already took, is left out with a warning; nothing is loaded. */
function cliCommands({ dirs = [], log = console } = {}) {
    const out = [];
    for (const dir of dirs) {
        try {
            for (const c of cliOf(readManifest(dir), dir)) {
                if (out.some((x) => x.name === c.name)) { log.warn(`plugin ${c.plugin}: CLI command ${c.name} is another plugin's`); continue; }
                out.push(c);
            }
        } catch (err) { log.warn(`plugin in ${dir}: no CLI commands (${err.message})`); }
    }
    return out;
}

const SAFE_SQL = /^\s*CREATE\s+(UNIQUE\s+)?(TABLE|INDEX)\s+IF\s+NOT\s+EXISTS\b/i;
const SLUG = /^[a-z][a-z0-9-]*$/;
// The page's own tabs: a plugin tab never takes one of these ids (they are also the words of the URL: #monitor ...)
const CORE_TABS = ['interactive', 'monitor', 'history'];
// The parts of the page a plugin adds, in the order the page loads them:
//   styles   <link rel=stylesheet> in the head
//   early    classic scripts before script.js, after the core's shared ones (Route, Poll, ...): a tab's route words
//   scripts  classic scripts after script.js (its globals exist)
//   modules  ES modules, after the core's
const PAGE_PARTS = ['styles', 'early', 'scripts', 'modules'];

function createRegistry({ log = console } = {}) {
    const reg = { plugins: [], routes: [], timers: [], hooks: {}, tabs: [], pages: [], cli: [], tables: [], configKeys: [], start: [], shutdown: [], running: [] };
    for (const h of Object.keys(HOOKS)) reg.hooks[h] = [];

    // A file a plugin names for the page: a relative path inside its folder that exists
    const pluginFile = (plugin, rel, what) => {
        const r = String(rel || '').replace(/^\.?\/+/, '');
        const file = path.resolve(plugin.dir, r);
        if (!r || r.split(/[\\/]/).includes('..') || !file.startsWith(plugin.dir + path.sep)) throw new Error(`${plugin.name}: ${what} ${rel} is not a path inside the plugin`);
        if (!fs.existsSync(file)) throw new Error(`${plugin.name}: ${what} ${rel} does not exist`);
        return r;
    };
    const partsOf = (plugin, spec) => Object.fromEntries(PAGE_PARTS.map((k) => {
        const v = spec[k] == null ? [] : Array.isArray(spec[k]) ? spec[k] : [spec[k]];
        return [k, v.map((rel) => pluginFile(plugin, rel, k))];
    }));

    // ctx for one plugin: every registration records which plugin made it
    reg.contextFor = (plugin, services = {}) => ({
        name: plugin.name,
        dir: plugin.dir,
        version: plugin.version,
        coreApi: CORE_API,
        log: { info: (...a) => log.log(`[${plugin.name}]`, ...a), warn: (...a) => log.warn(`[${plugin.name}]`, ...a) },
        lib: coreLib,                                 // a core module by name (CORE_LIBS)
        coreDir: CORE_ROOT,                           // the dashboard's folder
        ...services,                                  // config, db(), logsDir, port, ... (the core decides: docs/plugins.md)
        route(spec) {
            if (!spec || typeof spec.handle !== 'function' || (!spec.path && !spec.prefix)) throw new Error(`${plugin.name}: a route needs path or prefix, and handle`);
            reg.routes.push({ plugin: plugin.name, method: spec.method ? String(spec.method).toUpperCase() : null,
                              path: spec.path || null, prefix: spec.prefix || null, handle: spec.handle });
        },
        timer(name, everyMs, fn) {
            if (!(everyMs >= 1000) || typeof fn !== 'function') throw new Error(`${plugin.name}: timer ${name} needs an interval of 1 s or more, and a function`);
            reg.timers.push({ plugin: plugin.name, name, everyMs, fn });
        },
        hook(name, fn) {
            if (!HOOKS[name]) throw new Error(`${plugin.name}: no hook named ${name} (known: ${Object.keys(HOOKS).join(', ')})`);
            reg.hooks[name].push({ plugin: plugin.name, fn });
        },
        // {id, label, icon?, order?, html?, styles?, early?, scripts?, modules?}: a nav button (`icon`: inline SVG markup),
        // the view (`html`: a file holding its markup, whose root is <div id="<id>-view" class="hidden ...">; the core
        // shows and hides it), and the parts the page loads for it (PAGE_PARTS: a file or a list of files)
        tab(spec) {
            const s = spec || {};
            if (!SLUG.test(String(s.id || '')) || !s.label) throw new Error(`${plugin.name}: a tab needs an id (a lowercase slug) and a label`);
            if (CORE_TABS.includes(s.id)) throw new Error(`${plugin.name}: tab id ${s.id} is the page's own`);
            if (reg.tabs.some((t) => t.id === s.id)) throw new Error(`${plugin.name}: a tab ${s.id} is already registered`);
            reg.tabs.push({ plugin: plugin.name, id: String(s.id), label: String(s.label), icon: s.icon ? String(s.icon) : null,
                            order: Number.isFinite(Number(s.order)) && s.order != null ? Number(s.order) : 100,
                            html: s.html ? pluginFile(plugin, s.html, 'html') : null, ...partsOf(plugin, s) });
        },
        // {styles?, early?, scripts?, modules?}: what the page loads without a tab (a launcher enhancement, say)
        page(spec) { reg.pages.push({ plugin: plugin.name, ...partsOf(plugin, spec || {}) }); },
        tables(sql) {
            const stmts = String(sql).split(';').map((s) => s.trim()).filter(Boolean);
            for (const s of stmts) if (!SAFE_SQL.test(s)) throw new Error(`${plugin.name}: tables() takes only CREATE TABLE/INDEX IF NOT EXISTS, got: ${s.slice(0, 60)}`);
            reg.tables.push({ plugin: plugin.name, statements: stmts });
        },
        configKeys(keys) { for (const k of keys || []) reg.configKeys.push({ plugin: plugin.name, key: String(k) }); },
        onStart(fn) {
            if (typeof fn !== 'function') throw new Error(`${plugin.name}: onStart needs a function`);
            reg.start.push({ plugin: plugin.name, fn });
        },
        onShutdown(fn) {
            if (typeof fn !== 'function') throw new Error(`${plugin.name}: onShutdown needs a function`);
            reg.shutdown.push({ plugin: plugin.name, fn });
        },
    });

    // Ask the plugins a hook's question, synchronously. Errors in one plugin are logged and leave the others' answers; a
    // plugin that answers with a promise is told once and counted as no answer.
    const warnedAsync = new Set();
    reg.call = (name, ...args) => {
        const rule = HOOKS[name];
        if (!rule) throw new Error(`no hook named ${name}`);
        const answers = [];
        for (const h of reg.hooks[name]) {
            let a;
            try { a = h.fn(...args); }
            catch (err) { log.warn(`[${h.plugin}] hook ${name} failed: ${err.message}`); continue; }
            if (a && typeof a.then === 'function') {
                a.catch(() => {});
                if (!warnedAsync.has(`${h.plugin}:${name}`)) { warnedAsync.add(`${h.plugin}:${name}`); log.warn(`[${h.plugin}] hook ${name} answered with a promise; hooks answer synchronously`); }
                continue;
            }
            answers.push(a);
        }
        if (rule === 'notify') return undefined;
        if (rule === 'concat') return answers.flatMap((a) => (Array.isArray(a) ? a : a == null ? [] : [a]));
        return answers.find((a) => a != null) ?? null;   // 'first'
    };
    reg.has = (name) => (reg.hooks[name] || []).length > 0;

    // Route a request to a plugin; true when one answered. `pathname` = the URL without its query.
    reg.route = async (req, res) => {
        const pathname = String(req.url || '').split('?')[0];
        for (const r of reg.routes) {
            if (r.method && r.method !== req.method) continue;
            if (r.path ? pathname !== r.path : !pathname.startsWith(r.prefix)) continue;
            await r.handle(req, res);
            return true;
        }
        return false;
    };

    // A plugin's page files under a content hash, as the core's own are (lib/assets.js): /plugins/<name>/v/<hash>/ui/x/y.js
    // is cacheable for good while <hash> is current. The set is the plugin's ui/<dir>/*.js|css (ES-module imports are
    // relative, so one prefix covers what a module pulls in); anything else is served plainly, uncached.
    const assetsOf = (p) => (p.assets || (p.assets = require('./assets').createAssets(p.dir)));
    reg.url = (pluginName, rel) => {
        const p = reg.plugins.find((x) => x.name === pluginName);
        if (!p) return null;
        const snap = assetsOf(p).snapshot();
        return snap.has('/' + rel) ? `/plugins/${p.name}/v/${snap.hash}/${rel}` : `/plugins/${p.name}/${rel}`;
    };
    /** GET /plugins/<name>/v/<hash>/<path>: {entry, assets} while <hash> is current; {plain: '/plugins/<name>/<path>'} under an old one; null otherwise. */
    reg.versionedFile = (urlPath) => {
        const m = /^\/plugins\/([a-z0-9][a-z0-9-]*)\/v\/([0-9a-f]{6,40})(\/[^?#]*)/.exec(String(urlPath));
        if (!m) return null;
        const p = reg.plugins.find((x) => x.name === m[1]);
        if (!p) return null;
        const entry = assetsOf(p).versioned(m[2], m[3]);
        return entry ? { entry, assets: assetsOf(p) } : { plain: `/plugins/${p.name}${m[3]}` };
    };
    /** What the page is built with (lib/pluginpage.js): nav buttons, views, and the URLs of each part, tabs by order. */
    reg.pageParts = () => {
        const tabs = [...reg.tabs].sort((a, b) => a.order - b.order);
        const out = { nav: [], views: [], styles: [], early: [], scripts: [], modules: [] };
        for (const t of tabs) {
            out.nav.push({ plugin: t.plugin, id: t.id, label: t.label, icon: t.icon });
            if (t.html) out.views.push({ plugin: t.plugin, id: t.id, file: path.join(reg.plugins.find((x) => x.name === t.plugin).dir, t.html) });
        }
        for (const part of [...tabs, ...reg.pages]) for (const k of PAGE_PARTS) for (const rel of part[k]) out[k].push(reg.url(part.plugin, rel));
        return out;
    };

    // The file a /plugins/<name>/<path> URL names, inside that plugin's folder (null for anything else or outside it).
    reg.staticFile = (urlPath) => {
        const m = /^\/plugins\/([a-z0-9][a-z0-9-]*)\/(.+)$/.exec(String(urlPath).split('?')[0]);
        if (!m) return null;
        const p = reg.plugins.find((x) => x.name === m[1]);
        if (!p) return null;
        const file = path.resolve(p.dir, decodeURIComponent(m[2]));
        return file.startsWith(p.dir + path.sep) ? file : null;
    };

    // When the server listens: each plugin's onStart, then its timers
    reg.startTimers = () => {
        for (const s of reg.start) { try { s.fn(); } catch (err) { log.warn(`[${s.plugin}] start failed: ${err.message}`); } }
        for (const t of reg.timers) {
            const run = async () => { try { await t.fn(); } catch (err) { log.warn(`[${t.plugin}] timer ${t.name} failed: ${err.message}`); } };
            const h = setInterval(run, t.everyMs);
            if (h.unref) h.unref();
            reg.running.push(h);
        }
    };
    reg.stopTimers = () => { for (const h of reg.running.splice(0)) clearInterval(h); };
    // On the dashboard's shutdown (a signal, or the process exiting any other way): each plugin's onShutdown, once,
    // errors logged (a plugin stops what it started). On an exit only synchronous work still happens.
    let shutDown = false;
    reg.runShutdown = () => {
        if (shutDown) return;
        shutDown = true;
        for (const s of reg.shutdown) { try { s.fn(); } catch (err) { log.warn(`[${s.plugin}] shutdown failed: ${err.message}`); } }
    };

    // What the page and dash-cli are told (GET /api/plugins)
    reg.describe = () => ({
        coreApi: CORE_API,
        plugins: reg.plugins.map((p) => ({ name: p.name, version: p.version, description: p.description || '' })),
        tabs: [...reg.tabs].sort((a, b) => a.order - b.order).map(({ plugin, id, label, order }) => ({ plugin, id, label, order })),
        pages: reg.pages.map(({ plugin }) => ({ plugin })),
        cli: reg.cli.map(({ plugin, name, description }) => ({ plugin, name, description })),
        hooks: Object.fromEntries(Object.keys(HOOKS).map((h) => [h, reg.hooks[h].map((x) => x.plugin)])),
    });
    return reg;
}

// Load every plugin folder into a new registry. `services` = what the core shares with plugins (config, db, ...).
// `requireFn` is for tests. A plugin that throws while registering leaves nothing registered.
function loadPlugins({ dirs = [], services = {}, log = console, requireFn = require } = {}) {
    const reg = createRegistry({ log });
    for (const dir of dirs) {
        let manifest;
        try {
            manifest = readManifest(dir);
            if (reg.plugins.some((p) => p.name === manifest.name)) throw new Error(`a plugin named ${manifest.name} is already loaded`);
            const mod = requireFn(path.resolve(dir, manifest.main));
            if (!mod || typeof mod.register !== 'function') throw new Error(`${manifest.name}: ${manifest.main} exports no register(ctx)`);
            const plugin = { name: manifest.name, version: String(manifest.version || '0'), description: manifest.description, dir: path.resolve(dir) };
            // register into a scratch registry first, so a plugin that throws halfway leaves nothing behind
            const scratch = createRegistry({ log });
            mod.register(scratch.contextFor(plugin, services));
            for (const t of scratch.tabs) if (reg.tabs.some((x) => x.id === t.id)) throw new Error(`${manifest.name}: tab ${t.id} is another plugin's`);
            reg.routes.push(...scratch.routes); reg.timers.push(...scratch.timers); reg.tabs.push(...scratch.tabs); reg.pages.push(...scratch.pages);
            const cli = cliOf(manifest, dir);   // plugin.json `cli`: checked here too, so a bad entry skips the plugin as dash-cli would
            for (const c of cli) if (reg.cli.some((x) => x.name === c.name)) throw new Error(`${manifest.name}: CLI command ${c.name} is another plugin's`);
            reg.cli.push(...cli); reg.tables.push(...scratch.tables); reg.configKeys.push(...scratch.configKeys);
            reg.start.push(...scratch.start); reg.shutdown.push(...scratch.shutdown);
            for (const h of Object.keys(HOOKS)) reg.hooks[h].push(...scratch.hooks[h]);
            reg.plugins.push(plugin);
            log.log(`plugin ${plugin.name} ${plugin.version} loaded from ${plugin.dir}`);
        } catch (err) {
            log.warn(`plugin in ${dir} skipped: ${err.message}`);
        }
    }
    return reg;
}

module.exports = { CORE_API, HOOKS, CORE_LIBS, CORE_TABS, PAGE_PARTS, coreLib, pluginDirs, readManifest, cliOf, cliCommands, createRegistry, loadPlugins };
