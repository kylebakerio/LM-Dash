'use strict';
// Plugins: optional modules that plug into the dashboard (docs/plugins.md, 2026-11-25).
//
// A plugin is a folder holding `plugin.json` (its manifest) and the module the manifest names. The core finds plugins
// in dashboard.config.json `plugins` (a list of folders) and the LLDASH_PLUGINS environment variable (folders joined
// with ':'), loads each, checks that it was written for this core's plugin API, and calls its `register(ctx)`. A plugin
// that fails any of that is skipped with a log line; the dashboard runs on without it.
//
// The core never imports a plugin's files, and a plugin never imports the core's internal paths: everything passes
// through the context handed to `register`. What a plugin can add:
//   routes  - HTTP handlers, tried before the core's own routes (ctx.route)
//   timers  - periodic work, started after the server listens and stopped on shutdown (ctx.timer)
//   hooks   - answers to the questions the core asks at fixed points (ctx.hook; HOOKS below)
//   tabs    - page tabs: a label and a script the page loads (ctx.tab); its files are served under /plugins/<name>/
//   cli     - views and commands for dash-cli (ctx.cli)
//   tables  - CREATE TABLE / INDEX IF NOT EXISTS statements for the shared database (ctx.tables): never a change to
//             tables or rows that exist
//   config  - the dashboard.config.json keys it reads, for the docs and the config check (ctx.configKeys)
const fs = require('fs');
const path = require('path');
const os = require('os');

const CORE_API = 1;

// The fixed points where the core asks plugins. Each hook has a combine rule: how several plugins' answers make one.
const HOOKS = {
    // telemetry tick: work running outside the dashboard (queue lanes), for the Monitor: [{lane, ...}]
    'monitor.lanes': 'concat',
    // the /slots poll of a server the dashboard did not launch: live state a plugin knows about it ({...} or null)
    'slots.liveState': 'first',
    // before a launch: cards another workload holds, [{card, reason}]; a non-empty answer refuses the launch (409)
    'launch.busyCards': 'concat',
    // may a --list-devices probe run now? A plugin holding the cards answers true (= wait)
    'deviceProbe.locked': 'any',
    // a request row's machine/build fingerprint ({machine, build} or null)
    'requests.fingerprint': 'first',
};

function expandHome(p) {
    return p === '~' ? os.homedir() : p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p;
}

// The plugin folders to load: config `plugins` (relative to the dashboard folder) and LLDASH_PLUGINS, in that order,
// each once.
function pluginDirs({ config = {}, env = process.env, baseDir = __dirname } = {}) {
    const listed = [...(Array.isArray(config.plugins) ? config.plugins : []),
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

const SAFE_SQL = /^\s*CREATE\s+(UNIQUE\s+)?(TABLE|INDEX)\s+IF\s+NOT\s+EXISTS\b/i;

function createRegistry({ log = console } = {}) {
    const reg = { plugins: [], routes: [], timers: [], hooks: {}, tabs: [], cli: [], tables: [], configKeys: [], running: [] };
    for (const h of Object.keys(HOOKS)) reg.hooks[h] = [];

    // ctx for one plugin: every registration records which plugin made it
    reg.contextFor = (plugin, services = {}) => ({
        name: plugin.name,
        dir: plugin.dir,
        version: plugin.version,
        coreApi: CORE_API,
        log: { info: (...a) => log.log(`[${plugin.name}]`, ...a), warn: (...a) => log.warn(`[${plugin.name}]`, ...a) },
        ...services,                                  // config, db(), dataDir, telemetry, launchState ... (core decides)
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
        tab(spec) {
            if (!spec || !spec.id || !spec.label || !spec.script) throw new Error(`${plugin.name}: a tab needs id, label and script`);
            reg.tabs.push({ plugin: plugin.name, id: String(spec.id), label: String(spec.label), order: Number(spec.order) || 100,
                            script: `/plugins/${plugin.name}/${spec.script.replace(/^\/+/, '')}`,
                            style: spec.style ? `/plugins/${plugin.name}/${spec.style.replace(/^\/+/, '')}` : null });
        },
        cli(spec) {
            if (!spec || !spec.name || !spec.module) throw new Error(`${plugin.name}: a CLI view needs name and module`);
            reg.cli.push({ plugin: plugin.name, name: String(spec.name), module: path.resolve(plugin.dir, spec.module) });
        },
        tables(sql) {
            const stmts = String(sql).split(';').map((s) => s.trim()).filter(Boolean);
            for (const s of stmts) if (!SAFE_SQL.test(s)) throw new Error(`${plugin.name}: tables() takes only CREATE TABLE/INDEX IF NOT EXISTS, got: ${s.slice(0, 60)}`);
            reg.tables.push({ plugin: plugin.name, statements: stmts });
        },
        configKeys(keys) { for (const k of keys || []) reg.configKeys.push({ plugin: plugin.name, key: String(k) }); },
    });

    // Ask the plugins a hook's question. Errors in one plugin are logged and leave the others' answers.
    reg.call = async (name, ...args) => {
        const rule = HOOKS[name];
        if (!rule) throw new Error(`no hook named ${name}`);
        const answers = [];
        for (const h of reg.hooks[name]) {
            try { answers.push(await h.fn(...args)); }
            catch (err) { log.warn(`[${h.plugin}] hook ${name} failed: ${err.message}`); }
        }
        if (rule === 'concat') return answers.flatMap((a) => (Array.isArray(a) ? a : a == null ? [] : [a]));
        if (rule === 'any') return answers.some(Boolean);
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

    // The file a /plugins/<name>/<path> URL names, inside that plugin's folder (null for anything else or outside it).
    reg.staticFile = (urlPath) => {
        const m = /^\/plugins\/([a-z0-9][a-z0-9-]*)\/(.+)$/.exec(String(urlPath).split('?')[0]);
        if (!m) return null;
        const p = reg.plugins.find((x) => x.name === m[1]);
        if (!p) return null;
        const file = path.resolve(p.dir, decodeURIComponent(m[2]));
        return file.startsWith(p.dir + path.sep) ? file : null;
    };

    reg.startTimers = () => {
        for (const t of reg.timers) {
            const run = async () => { try { await t.fn(); } catch (err) { log.warn(`[${t.plugin}] timer ${t.name} failed: ${err.message}`); } };
            const h = setInterval(run, t.everyMs);
            if (h.unref) h.unref();
            reg.running.push(h);
        }
    };
    reg.stopTimers = () => { for (const h of reg.running.splice(0)) clearInterval(h); };

    // What the page and dash-cli are told (GET /api/plugins)
    reg.describe = () => ({
        coreApi: CORE_API,
        plugins: reg.plugins.map((p) => ({ name: p.name, version: p.version, description: p.description || '' })),
        tabs: [...reg.tabs].sort((a, b) => a.order - b.order).map(({ plugin, id, label, script, style }) => ({ plugin, id, label, script, style })),
        cli: reg.cli.map(({ plugin, name }) => ({ plugin, name })),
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
            reg.routes.push(...scratch.routes); reg.timers.push(...scratch.timers); reg.tabs.push(...scratch.tabs);
            reg.cli.push(...scratch.cli); reg.tables.push(...scratch.tables); reg.configKeys.push(...scratch.configKeys);
            for (const h of Object.keys(HOOKS)) reg.hooks[h].push(...scratch.hooks[h]);
            reg.plugins.push(plugin);
            log.log(`plugin ${plugin.name} ${plugin.version} loaded from ${plugin.dir}`);
        } catch (err) {
            log.warn(`plugin in ${dir} skipped: ${err.message}`);
        }
    }
    return reg;
}

module.exports = { CORE_API, HOOKS, pluginDirs, readManifest, createRegistry, loadPlugins };
